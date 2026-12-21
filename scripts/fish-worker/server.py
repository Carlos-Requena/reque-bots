"""Persistent Fish Audio S2 Pro worker for Requena_Bots: speaks in the voice of a reference clip over loopback HTTP."""

import argparse
import asyncio
import io
import ipaddress
import logging
import os
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
from functools import lru_cache
from math import gcd
from pathlib import Path

import mlx.core as mx
import numpy as np
import soundfile
import uvicorn
from fastapi import FastAPI, HTTPException, Response
from huggingface_hub import snapshot_download
from huggingface_hub.errors import LocalEntryNotFoundError
from mlx_audio.tts.utils import load_model
from mlx_audio.utils import DEFAULT_ALLOW_PATTERNS, load_audio
from pydantic import BaseModel, Field
from scipy.signal import resample_poly

log = logging.getLogger("fish-worker")

DEFAULT_MODEL = "mlx-community/fish-audio-s2-pro-8bit"
OUTPUT_RATE = 24_000


def model_folder(model_id: str) -> Path:
    """Uses the cached model without asking the network, and downloads it only when it is missing."""
    if Path(model_id).is_dir():
        return Path(model_id)
    try:
        return Path(snapshot_download(model_id, allow_patterns=DEFAULT_ALLOW_PATTERNS, local_files_only=True))
    except LocalEntryNotFoundError:
        log.warning("Downloading %s", model_id)
        return Path(snapshot_download(model_id, allow_patterns=DEFAULT_ALLOW_PATTERNS))


class Engine:
    """Every method runs on the single generation thread, because MLX streams belong to a thread."""

    def __init__(self, model_id: str):
        self.model = load_model(model_folder(model_id))
        self.reference = lru_cache(maxsize=8)(self._encode_reference)

    def _encode_reference(self, path: str, _mtime_ns: int, _size: int, prompt_text: str):
        try:
            audio = load_audio(path, sample_rate=self.model.sample_rate)
        except Exception as error:
            raise ValueError(f"Invalid reference audio file: {error}") from error
        prompt = self.model.prepare_reference_prompt(audio, prompt_text)
        mx.eval(prompt[1])
        return prompt

    def speak(self, text: str, ref_audio_path: str, prompt_text: str) -> bytes:
        try:
            reference = None
            if ref_audio_path:
                stat = os.stat(ref_audio_path)
                reference = self.reference(ref_audio_path, stat.st_mtime_ns, stat.st_size, prompt_text)
            segments = [np.array(r.audio) for r in self.model.generate(text=text, reference_prompt=reference)]
        finally:
            mx.clear_cache()
        samples = np.concatenate(segments) if segments else np.empty(0, np.float32)
        if samples.size == 0:
            raise ValueError("The model produced no audio")
        if not np.isfinite(samples).all():
            raise ValueError("The model produced invalid audio")
        rate = self.model.sample_rate
        if rate != OUTPUT_RATE:
            divisor = gcd(rate, OUTPUT_RATE)
            samples = resample_poly(samples, OUTPUT_RATE // divisor, rate // divisor)
        samples = samples / max(1.0, np.abs(samples).max() / 0.99)
        output = io.BytesIO()
        soundfile.write(output, samples, OUTPUT_RATE, format="WAV", subtype="PCM_16")
        return output.getvalue()


class SpeakRequest(BaseModel):
    text: str = Field(min_length=1, max_length=2000)
    text_lang: str = "ja"
    ref_audio_path: str = ""
    prompt_text: str = Field("", max_length=1000)
    prompt_lang: str = "ja"


def create_app(model_id: str) -> FastAPI:
    generation = ThreadPoolExecutor(max_workers=1, thread_name_prefix="fish")
    engine: Engine

    def run(work, *args):
        return asyncio.get_running_loop().run_in_executor(generation, work, *args)

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        nonlocal engine
        engine = await run(Engine, model_id)
        yield
        generation.shutdown()

    app = FastAPI(lifespan=lifespan)

    @app.get("/health")
    async def health():
        return {"ok": True, "model": model_id, "sample_rate": OUTPUT_RATE}

    @app.post("/tts")
    async def tts(request: SpeakRequest):
        if not request.text.strip():
            raise HTTPException(400, "Text must not be empty")
        if request.ref_audio_path and not Path(request.ref_audio_path).is_file():
            raise HTTPException(400, f"Reference audio not found: {request.ref_audio_path}")
        try:
            wav = await run(engine.speak, request.text, request.ref_audio_path, request.prompt_text)
        except (FileNotFoundError, ValueError) as error:
            raise HTTPException(400, str(error)) from error
        return Response(wav, media_type="audio/wav")

    return app


def is_loopback(host: str) -> bool:
    try:
        return host == "localhost" or ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=9880)
    parser.add_argument("--allow-remote", action="store_true", help="allow a host that is not loopback")
    parser.add_argument("--model", default=os.environ.get("REQUENA_FISH_MODEL") or DEFAULT_MODEL)
    args = parser.parse_args()
    if not is_loopback(args.host) and not args.allow_remote:
        parser.error(f"{args.host} is not loopback. Pass --allow-remote to expose this server.")
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
    uvicorn.run(create_app(args.model), host=args.host, port=args.port, log_level="warning")


if __name__ == "__main__":
    main()
