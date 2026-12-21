"""Persistent RVC v2 worker for Requena_Bots: loads one voice model and converts WAV speech over loopback HTTP."""

import argparse
import asyncio
import gc
import io
import ipaddress
import logging
import os
import warnings
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Annotated, Literal

# These must be set before the imports below. torch and faiss each bundle an OpenMP runtime, and the
# process segfaults on macOS when both start a thread pool, so each one gets a single CPU thread.
os.environ["OMP_NUM_THREADS"] = "1"
os.environ.setdefault("KMP_DUPLICATE_LIB_OK", "TRUE")
os.environ.setdefault("PYTORCH_ENABLE_MPS_FALLBACK", "1")

import faiss
import librosa
import numpy as np
import soundfile
import torch
import torchfcpe
import uvicorn
from fastapi import FastAPI, HTTPException, Query, Request, Response
from huggingface_hub import hf_hub_download, snapshot_download
from pydantic import BaseModel
from scipy import signal
from torch.nn import functional as F
from transformers import HubertConfig, HubertModel

from rvc_models import RMVPE, load_synthesizer

log = logging.getLogger("rvc-worker")

MODELS_DIR = Path.home() / ".requena-bots" / "voice" / "models" / "rvc"
HUBERT_DIR = Path(os.environ.get("REQUENA_RVC_HUBERT_DIR") or MODELS_DIR / "hubert_base")
RMVPE_PATH = MODELS_DIR / "rmvpe.pt"

INPUT_RATE = 16_000
FRAME = 160
PADDING = INPUT_RATE
F0_MIN, F0_MAX = 50.0, 1100.0
MAX_WAV_BYTES = 32 * 1024 * 1024
HIGH_PASS = signal.butter(5, 48, btype="high", fs=INPUT_RATE)


def ensure_hubert() -> Path:
    if not (HUBERT_DIR / "config.json").is_file() or not (HUBERT_DIR / "pytorch_model.bin").is_file():
        log.warning("Downloading ContentVec to %s", HUBERT_DIR)
        snapshot_download(
            "lengyue233/content-vec-best", local_dir=HUBERT_DIR, allow_patterns=["config.json", "pytorch_model.bin"]
        )
    return HUBERT_DIR


def ensure_rmvpe() -> Path:
    if not RMVPE_PATH.is_file():
        log.warning("Downloading RMVPE to %s", RMVPE_PATH)
        hf_hub_download("lj1995/VoiceConversionWebUI", "rmvpe.pt", local_dir=RMVPE_PATH.parent)
    return RMVPE_PATH


class ContentVec(HubertModel):
    """RVC v2 reads the last layer; v1 reads layer 9 through the final projection."""

    def __init__(self, config: HubertConfig):
        super().__init__(config)
        self.final_proj = torch.nn.Linear(config.hidden_size, config.classifier_proj_size)

    def features(self, samples: torch.Tensor, version: str) -> torch.Tensor:
        if version == "v2":
            return self(samples).last_hidden_state
        return self.final_proj(self(samples, output_hidden_states=True).hidden_states[9])


class SearchIndex:
    """Nearest training features of a voice, from its FAISS index."""

    NEIGHBOURS = 8

    def __init__(self, path: str):
        self.index = faiss.read_index(path)
        self.vectors = self.index.reconstruct_n(0, self.index.ntotal)

    def blend(self, features: np.ndarray, rate: float) -> np.ndarray:
        distances, ids = self.index.search(features, self.NEIGHBOURS)
        weights = np.square(1 / np.maximum(distances, 1e-6)) * (ids >= 0)
        totals = weights.sum(axis=1, keepdims=True)
        matched = np.einsum("fk,fkd->fd", weights / np.maximum(totals, 1e-12), self.vectors[ids])
        return np.where(totals > 0, matched * rate + features * (1 - rate), features).astype(np.float32)


class Voice:
    def __init__(self, character_id: str, pth_path: str, index_path: str, device: torch.device):
        # weights_only keeps a downloaded checkpoint from running code when it is unpickled.
        checkpoint = torch.load(pth_path, map_location="cpu", weights_only=True)
        if not isinstance(checkpoint, dict):
            raise ValueError("not an RVC checkpoint")
        self.character_id = character_id
        self.model = load_synthesizer(checkpoint).to(device)
        self.version = checkpoint.get("version", "v1")
        self.uses_f0 = bool(checkpoint.get("f0", 1))
        self.sample_rate = int(checkpoint["config"][-1])
        self.index = SearchIndex(index_path) if index_path else None
        if self.index and self.index.index.d != self.model.phone_dim:
            raise ValueError(f"the index has {self.index.index.d} dimensions, not {self.model.phone_dim}")


class ConvertSettings(BaseModel):
    f0_method: Literal["rmvpe", "fcpe", "pm", "harvest", "crepe"] = "rmvpe"
    f0_up_key: int = Query(0, ge=-24, le=24)
    index_rate: float = Query(0.65, ge=0, le=1)
    protect: float = Query(0.33, ge=0, le=0.5)
    filter_radius: int = Query(3, ge=0, le=7)
    rms_mix_rate: float = Query(0.25, ge=0, le=1)
    output_sr: int = Query(24_000, ge=8_000, le=48_000)


class NoModelLoaded(Exception):
    pass


def read_speech(wav: bytes) -> np.ndarray:
    try:
        samples, rate = soundfile.read(io.BytesIO(wav), dtype="float32", always_2d=True)
    except soundfile.LibsndfileError as error:
        raise ValueError(f"unreadable audio: {error}") from error
    if samples.shape[0] < 2:
        raise ValueError("the audio is empty")
    mono = samples.mean(axis=1)
    return mono if rate == INPUT_RATE else librosa.resample(mono, orig_sr=rate, target_sr=INPUT_RATE)


def match_envelope(speech: np.ndarray, converted: np.ndarray, rate: int, mix: float) -> np.ndarray:
    """Moves the loudness of the converted voice toward the base speech; a mix of 1 leaves it alone."""

    def envelope(samples: np.ndarray, sr: int) -> np.ndarray:
        rms = librosa.feature.rms(y=samples, frame_length=sr // 2 * 2, hop_length=sr // 2)[0]
        return np.interp(np.linspace(0, len(rms) - 1, len(converted)), np.arange(len(rms)), rms)

    base = envelope(speech, INPUT_RATE)
    own = np.maximum(envelope(converted, rate), 1e-6)
    return converted * np.power(base, 1 - mix) * np.power(own, mix - 1)


class Engine:
    """Every method runs on the single inference thread."""

    def __init__(self):
        self.device = torch.device("mps" if torch.backends.mps.is_available() else "cpu")
        self.content = ContentVec.from_pretrained(ensure_hubert(), use_safetensors=False).eval().to(self.device)
        self.rmvpe: RMVPE | None = None
        self.fcpe = None
        self.voice: Voice | None = None

    def load(self, character_id: str, pth_path: str, index_path: str) -> None:
        self.unload()
        self.voice = Voice(character_id, pth_path, index_path, self.device)

    def unload(self) -> None:
        self.voice = None
        gc.collect()
        if self.device.type == "mps":
            torch.mps.empty_cache()

    def extract_f0(self, audio: np.ndarray, frames: int, settings: ConvertSettings) -> np.ndarray:
        method = settings.f0_method
        if method == "rmvpe":
            self.rmvpe = self.rmvpe or RMVPE(ensure_rmvpe(), self.device)
            f0 = self.rmvpe.infer(audio)
        else:
            if method != "fcpe":
                log.warning("Pitch method %s is not available; using fcpe.", method)
            self.fcpe = self.fcpe or torchfcpe.spawn_bundled_infer_model(device=str(self.device))
            samples = torch.from_numpy(audio).float().to(self.device)[None, :, None]
            f0 = self.fcpe.infer(samples, sr=INPUT_RATE, decoder_mode="local_argmax", threshold=0.006)
            f0 = f0[0, :, 0].cpu().numpy()
        f0 = np.pad(f0[:frames], (0, max(0, frames - len(f0))))
        if settings.filter_radius > 2:
            f0 = signal.medfilt(f0, settings.filter_radius - (settings.filter_radius + 1) % 2)
        return f0 * 2 ** (settings.f0_up_key / 12)

    @torch.inference_mode()
    def convert(self, wav: bytes, settings: ConvertSettings) -> bytes:
        voice = self.voice
        if voice is None:
            raise NoModelLoaded
        speech = signal.filtfilt(*HIGH_PASS, read_speech(wav), padtype=None).astype(np.float32)
        audio = np.pad(speech, PADDING, mode="reflect")
        frames = len(audio) // FRAME

        samples = torch.from_numpy(audio).to(self.device).unsqueeze(0)
        original = self.content.features(samples, voice.version)
        features = original
        if voice.index and settings.index_rate > 0:
            blended = voice.index.blend(original[0].cpu().numpy(), settings.index_rate)
            features = torch.from_numpy(blended).to(self.device).unsqueeze(0)

        def stretch(x: torch.Tensor) -> torch.Tensor:
            return F.interpolate(x.transpose(1, 2), scale_factor=2).transpose(1, 2)

        features = stretch(features)
        frames = min(frames, features.shape[1])
        features = features[:, :frames]
        speaker = torch.zeros(1, dtype=torch.long, device=self.device)
        if voice.uses_f0:
            f0 = self.extract_f0(audio, frames, settings)
            pitch = torch.from_numpy(coarse_pitch(f0)).to(self.device).unsqueeze(0)
            f0 = torch.from_numpy(f0.astype(np.float32)).to(self.device).unsqueeze(0)
            if settings.protect < 0.5:
                keep = torch.where(f0 > 0, 1.0, settings.protect).unsqueeze(-1)
                features = features * keep + stretch(original)[:, :frames] * (1 - keep)
            output = voice.model.infer(features, speaker, pitch, f0)
        else:
            output = voice.model.infer(features, speaker)

        trim = PADDING * voice.sample_rate // INPUT_RATE
        length = round(len(speech) * voice.sample_rate / INPUT_RATE)
        converted = output[0, 0].float().cpu().numpy()[trim : trim + length]
        if settings.rms_mix_rate < 1:
            converted = match_envelope(speech, converted, voice.sample_rate, settings.rms_mix_rate)
        if voice.sample_rate != settings.output_sr:
            converted = librosa.resample(converted, orig_sr=voice.sample_rate, target_sr=settings.output_sr)
        converted = converted / max(1.0, np.abs(converted).max() / 0.99)
        if not np.isfinite(converted).all():
            raise RuntimeError("the model produced invalid audio")
        output_file = io.BytesIO()
        soundfile.write(output_file, converted, settings.output_sr, format="WAV", subtype="PCM_16")
        return output_file.getvalue()


def coarse_pitch(f0: np.ndarray) -> np.ndarray:
    def mel(hz):
        return 1127 * np.log(1 + hz / 700)

    low, high = mel(F0_MIN), mel(F0_MAX)
    scaled = np.where(f0 > 0, (mel(f0) - low) * 254 / (high - low) + 1, 1)
    return np.rint(np.clip(scaled, 1, 255)).astype(np.int64)


class LoadRequest(BaseModel):
    character_id: str
    pth_path: str
    index_path: str = ""


def check_files(request: LoadRequest) -> None:
    for path in filter(None, (request.pth_path, request.index_path)):
        if not Path(path).is_file():
            raise HTTPException(400, f"File not found: {path}")
    if not request.pth_path:
        raise HTTPException(400, "pth_path is required")


async def read_body(request: Request) -> bytes:
    """Reads at most MAX_WAV_BYTES. A chunked body declares no length, so the bytes are counted too."""
    try:
        declared = int(request.headers.get("content-length") or 0)
    except ValueError:
        raise HTTPException(400, "Invalid Content-Length") from None
    if declared > MAX_WAV_BYTES:
        raise HTTPException(413, "The audio is too large")
    body = bytearray()
    async for chunk in request.stream():
        body += chunk
        if len(body) > MAX_WAV_BYTES:
            raise HTTPException(413, "The audio is too large")
    return bytes(body)


def create_app(preload: LoadRequest | None) -> FastAPI:
    # One thread owns the models, so requests queue and never share MPS state.
    inference = ThreadPoolExecutor(max_workers=1, thread_name_prefix="rvc")
    engine: Engine

    def run(work, *args):
        return asyncio.get_running_loop().run_in_executor(inference, work, *args)

    async def load_voice(request: LoadRequest) -> None:
        check_files(request)
        try:
            await run(engine.load, request.character_id, request.pth_path, request.index_path)
        except Exception as error:
            log.exception("Could not load %s", request.character_id)
            raise HTTPException(400, f"Could not load the model: {error}") from error

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        nonlocal engine
        engine = await run(Engine)
        if preload:
            await load_voice(preload)
        yield
        inference.shutdown()

    app = FastAPI(lifespan=lifespan)

    @app.get("/health")
    async def health():
        voice = engine.voice
        return {"ok": True, "active_character": voice and voice.character_id, "device": engine.device.type}

    @app.post("/load")
    async def load(request: LoadRequest):
        await load_voice(request)
        return {"ok": True, "active_character": request.character_id}

    @app.post("/convert")
    async def convert(request: Request, settings: Annotated[ConvertSettings, Query()]):
        body = await read_body(request)
        try:
            wav = await run(engine.convert, body, settings)
        except NoModelLoaded:
            raise HTTPException(409, "No model loaded") from None
        except ValueError as error:
            raise HTTPException(400, str(error)) from error
        return Response(wav, media_type="audio/wav")

    @app.post("/unload")
    async def unload():
        await run(engine.unload)
        return {"ok": True, "active_character": None}

    return app


def is_loopback(host: str) -> bool:
    try:
        return host == "localhost" or ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=9876)
    parser.add_argument("--allow-remote", action="store_true", help="allow a host that is not loopback")
    parser.add_argument("--preload-character", default="")
    parser.add_argument("--preload-pth", default="")
    parser.add_argument("--preload-index", default="")
    parser.add_argument("--download-only", action="store_true", help="fetch the shared models and exit")
    args = parser.parse_args()
    if not is_loopback(args.host) and not args.allow_remote:
        parser.error(f"{args.host} is not loopback. Pass --allow-remote to expose this server.")
    if args.preload_pth and not args.preload_character:
        parser.error("--preload-pth needs --preload-character.")

    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
    warnings.filterwarnings("ignore", message=".*weight_norm.*", category=FutureWarning)
    if args.download_only:
        ensure_hubert()
        ensure_rmvpe()
        return
    preload = args.preload_pth and LoadRequest(
        character_id=args.preload_character, pth_path=args.preload_pth, index_path=args.preload_index
    )
    uvicorn.run(create_app(preload or None), host=args.host, port=args.port, log_level="warning")


if __name__ == "__main__":
    main()
