"""Inference-only networks: the RVC v1/v2 generator and the RMVPE pitch extractor.

Module names mirror the original projects, because they are the keys of the published checkpoints.
Training-only parts (posterior encoder, discriminators) are left out.
"""

import math

import librosa
import numpy as np
import torch
from torch import nn
from torch.nn import functional as F
from torch.nn.utils import remove_weight_norm, weight_norm

LRELU_SLOPE = 0.1


class LayerNorm(nn.Module):
    def __init__(self, channels, eps=1e-5):
        super().__init__()
        self.eps = eps
        self.gamma = nn.Parameter(torch.ones(channels))
        self.beta = nn.Parameter(torch.zeros(channels))

    def forward(self, x):
        x = F.layer_norm(x.transpose(1, -1), self.gamma.shape, self.gamma, self.beta, self.eps)
        return x.transpose(1, -1)


class MultiHeadAttention(nn.Module):
    """Self-attention with learned relative positions inside a window."""

    def __init__(self, channels, n_heads, window_size=10):
        super().__init__()
        self.n_heads = n_heads
        self.window_size = window_size
        self.k_channels = channels // n_heads
        self.emb_rel_k = nn.Parameter(torch.zeros(1, 2 * window_size + 1, self.k_channels))
        self.emb_rel_v = nn.Parameter(torch.zeros(1, 2 * window_size + 1, self.k_channels))
        self.conv_q = nn.Conv1d(channels, channels, 1)
        self.conv_k = nn.Conv1d(channels, channels, 1)
        self.conv_v = nn.Conv1d(channels, channels, 1)
        self.conv_o = nn.Conv1d(channels, channels, 1)

    def forward(self, x, attn_mask):
        batch, channels, length = x.shape

        def heads(projected):
            return projected.view(batch, self.n_heads, self.k_channels, length).transpose(2, 3)

        query, key, value = heads(self.conv_q(x)), heads(self.conv_k(x)), heads(self.conv_v(x))
        query = query / math.sqrt(self.k_channels)
        scores = query @ key.transpose(-2, -1)
        relative = query @ self._window(self.emb_rel_k, length).unsqueeze(0).transpose(-2, -1)
        scores = scores + self._relative_to_absolute(relative)
        weights = F.softmax(scores.masked_fill(attn_mask == 0, -1e4), dim=-1)
        output = weights @ value
        relative = self._absolute_to_relative(weights)
        output = output + relative @ self._window(self.emb_rel_v, length).unsqueeze(0)
        return self.conv_o(output.transpose(2, 3).reshape(batch, channels, length))

    def _window(self, embeddings, length):
        pad = max(length - (self.window_size + 1), 0)
        start = max(self.window_size + 1 - length, 0)
        return F.pad(embeddings, (0, 0, pad, pad))[:, start : start + 2 * length - 1]

    @staticmethod
    def _relative_to_absolute(x):
        batch, heads, length, _ = x.shape
        x = F.pad(x, (0, 1)).view(batch, heads, length * 2 * length)
        x = F.pad(x, (0, length - 1)).view(batch, heads, length + 1, 2 * length - 1)
        return x[:, :, :length, length - 1 :]

    @staticmethod
    def _absolute_to_relative(x):
        batch, heads, length, _ = x.shape
        x = F.pad(x, (0, length - 1)).view(batch, heads, length * (2 * length - 1))
        return F.pad(x, (length, 0)).view(batch, heads, length, 2 * length)[:, :, :, 1:]


class FFN(nn.Module):
    def __init__(self, channels, filter_channels, kernel_size):
        super().__init__()
        self.padding = ((kernel_size - 1) // 2, kernel_size // 2)
        self.conv_1 = nn.Conv1d(channels, filter_channels, kernel_size)
        self.conv_2 = nn.Conv1d(filter_channels, channels, kernel_size)

    def forward(self, x, x_mask):
        x = torch.relu(self.conv_1(F.pad(x * x_mask, self.padding)))
        return self.conv_2(F.pad(x * x_mask, self.padding)) * x_mask


class Encoder(nn.Module):
    def __init__(self, hidden_channels, filter_channels, n_heads, n_layers, kernel_size):
        super().__init__()
        layers = range(n_layers)
        self.attn_layers = nn.ModuleList(MultiHeadAttention(hidden_channels, n_heads) for _ in layers)
        self.norm_layers_1 = nn.ModuleList(LayerNorm(hidden_channels) for _ in layers)
        self.ffn_layers = nn.ModuleList(FFN(hidden_channels, filter_channels, kernel_size) for _ in layers)
        self.norm_layers_2 = nn.ModuleList(LayerNorm(hidden_channels) for _ in layers)

    def forward(self, x, x_mask):
        attn_mask = x_mask.unsqueeze(2) * x_mask.unsqueeze(-1)
        x = x * x_mask
        for attn, norm_1, ffn, norm_2 in zip(
            self.attn_layers, self.norm_layers_1, self.ffn_layers, self.norm_layers_2
        ):
            x = norm_1(x + attn(x, attn_mask))
            x = norm_2(x + ffn(x, x_mask))
        return x * x_mask


class TextEncoder(nn.Module):
    def __init__(self, phone_dim, out_channels, hidden_channels, filter_channels, n_heads, n_layers, kernel_size, f0):
        super().__init__()
        self.hidden_channels = hidden_channels
        self.emb_phone = nn.Linear(phone_dim, hidden_channels)
        if f0:
            self.emb_pitch = nn.Embedding(256, hidden_channels)
        self.encoder = Encoder(hidden_channels, filter_channels, n_heads, n_layers, kernel_size)
        self.proj = nn.Conv1d(hidden_channels, out_channels * 2, 1)

    def forward(self, phone, pitch, x_mask):
        x = self.emb_phone(phone)
        if pitch is not None:
            x = x + self.emb_pitch(pitch)
        x = F.leaky_relu(x * math.sqrt(self.hidden_channels), LRELU_SLOPE)
        return (self.proj(self.encoder(x.transpose(1, 2), x_mask)) * x_mask).chunk(2, dim=1)


class WN(nn.Module):
    def __init__(self, hidden_channels, kernel_size, n_layers, gin_channels):
        super().__init__()
        self.hidden_channels = hidden_channels
        self.n_layers = n_layers
        self.cond_layer = weight_norm(nn.Conv1d(gin_channels, 2 * hidden_channels * n_layers, 1))
        self.in_layers = nn.ModuleList(
            weight_norm(nn.Conv1d(hidden_channels, 2 * hidden_channels, kernel_size, padding=kernel_size // 2))
            for _ in range(n_layers)
        )
        self.res_skip_layers = nn.ModuleList(
            weight_norm(nn.Conv1d(hidden_channels, hidden_channels * (2 if i < n_layers - 1 else 1), 1))
            for i in range(n_layers)
        )

    def forward(self, x, x_mask, g):
        output = torch.zeros_like(x)
        conditions = self.cond_layer(g).chunk(self.n_layers, dim=1)
        for i, (in_layer, res_skip_layer, condition) in enumerate(
            zip(self.in_layers, self.res_skip_layers, conditions)
        ):
            tanh_part, sigmoid_part = (in_layer(x) + condition).chunk(2, dim=1)
            res_skip = res_skip_layer(torch.tanh(tanh_part) * torch.sigmoid(sigmoid_part))
            if i < self.n_layers - 1:
                residual, skip = res_skip.chunk(2, dim=1)
                x = (x + residual) * x_mask
                output = output + skip
            else:
                output = output + res_skip
        return output * x_mask


class ResidualCouplingLayer(nn.Module):
    def __init__(self, channels, hidden_channels, kernel_size, n_layers, gin_channels):
        super().__init__()
        self.pre = nn.Conv1d(channels // 2, hidden_channels, 1)
        self.enc = WN(hidden_channels, kernel_size, n_layers, gin_channels)
        self.post = nn.Conv1d(hidden_channels, channels // 2, 1)

    def reverse(self, x, x_mask, g):
        x0, x1 = x.chunk(2, dim=1)
        mean = self.post(self.enc(self.pre(x0) * x_mask, x_mask, g)) * x_mask
        return torch.cat([x0, (x1 - mean) * x_mask], dim=1)


class Flip(nn.Module):
    def reverse(self, x, _x_mask, _g):
        return torch.flip(x, [1])


class ResidualCouplingBlock(nn.Module):
    def __init__(self, channels, hidden_channels, gin_channels, n_flows=4):
        super().__init__()
        self.flows = nn.ModuleList()
        for _ in range(n_flows):
            self.flows.append(ResidualCouplingLayer(channels, hidden_channels, 5, 3, gin_channels))
            self.flows.append(Flip())

    def reverse(self, x, x_mask, g):
        for flow in reversed(self.flows):
            x = flow.reverse(x, x_mask, g)
        return x


def _dilated(channels, kernel_size, dilation):
    padding = dilation * (kernel_size - 1) // 2
    return weight_norm(nn.Conv1d(channels, channels, kernel_size, dilation=dilation, padding=padding))


class ResBlock1(nn.Module):
    def __init__(self, channels, kernel_size, dilations):
        super().__init__()
        self.convs1 = nn.ModuleList(_dilated(channels, kernel_size, d) for d in dilations)
        self.convs2 = nn.ModuleList(_dilated(channels, kernel_size, 1) for _ in dilations)

    def forward(self, x):
        for conv1, conv2 in zip(self.convs1, self.convs2):
            x = x + conv2(F.leaky_relu(conv1(F.leaky_relu(x, LRELU_SLOPE)), LRELU_SLOPE))
        return x


class ResBlock2(nn.Module):
    def __init__(self, channels, kernel_size, dilations):
        super().__init__()
        self.convs = nn.ModuleList(_dilated(channels, kernel_size, d) for d in dilations)

    def forward(self, x):
        for conv in self.convs:
            x = x + conv(F.leaky_relu(x, LRELU_SLOPE))
        return x


class SourceModule(nn.Module):
    """A sine at the pitch where speech is voiced, and noise elsewhere."""

    SINE_AMP = 0.1
    NOISE_STD = 0.003

    def __init__(self, sampling_rate):
        super().__init__()
        self.sampling_rate = sampling_rate
        self.l_linear = nn.Linear(1, 1)

    def forward(self, f0, upsampling):
        f0 = f0.repeat_interleave(upsampling, dim=1)
        # MPS has no float64, and a float32 running phase drifts audibly within seconds.
        phase = torch.cumsum(f0.cpu().double() / self.sampling_rate, dim=1) % 1
        sine = torch.sin(2 * math.pi * phase).to(f0) * self.SINE_AMP
        voiced = (f0 > 0).to(f0)
        noise = torch.randn_like(sine) * (voiced * self.NOISE_STD + (1 - voiced) * self.SINE_AMP / 3)
        return self.l_linear((sine * voiced + noise).unsqueeze(-1)).transpose(1, 2)


class Generator(nn.Module):
    """HiFi-GAN decoder. With `f0`, the harmonic source is added after each upsampling step (NSF)."""

    def __init__(
        self, channels, resblock, resblock_kernel_sizes, resblock_dilation_sizes, upsample_rates,
        upsample_initial_channel, upsample_kernel_sizes, gin_channels, sampling_rate, f0,
    ):
        super().__init__()
        self.upsampling = math.prod(upsample_rates)
        self.n_kernels = len(resblock_kernel_sizes)
        self.conv_pre = nn.Conv1d(channels, upsample_initial_channel, 7, padding=3)
        block = ResBlock1 if str(resblock) == "1" else ResBlock2
        self.ups = nn.ModuleList()
        self.resblocks = nn.ModuleList()
        if f0:
            self.m_source = SourceModule(sampling_rate)
            self.noise_convs = nn.ModuleList()
        width = upsample_initial_channel
        for i, (rate, kernel) in enumerate(zip(upsample_rates, upsample_kernel_sizes)):
            self.ups.append(
                weight_norm(nn.ConvTranspose1d(width, width // 2, kernel, rate, padding=(kernel - rate) // 2))
            )
            width //= 2
            for size, dilations in zip(resblock_kernel_sizes, resblock_dilation_sizes):
                self.resblocks.append(block(width, size, dilations))
            if f0:
                stride = math.prod(upsample_rates[i + 1 :])
                self.noise_convs.append(
                    nn.Conv1d(1, width, stride * 2, stride, padding=stride // 2)
                    if i < len(upsample_rates) - 1
                    else nn.Conv1d(1, width, 1)
                )
        self.conv_post = nn.Conv1d(width, 1, 7, padding=3, bias=False)
        self.cond = nn.Conv1d(gin_channels, upsample_initial_channel, 1)

    def forward(self, x, f0, g):
        source = None if f0 is None else self.m_source(f0, self.upsampling)
        x = self.conv_pre(x) + self.cond(g)
        for i, up in enumerate(self.ups):
            x = up(F.leaky_relu(x, LRELU_SLOPE))
            if source is not None:
                x = x + self.noise_convs[i](source)
            blocks = self.resblocks[i * self.n_kernels : (i + 1) * self.n_kernels]
            x = sum(block(x) for block in blocks) / self.n_kernels
        return torch.tanh(self.conv_post(F.leaky_relu(x)))


class SynthesizerTrnMsNSFsid(nn.Module):
    """The arguments are the positional `config` list stored in RVC checkpoints."""

    phone_dim = 768
    f0 = True

    def __init__(
        self, _spec_channels, _segment_size, inter_channels, hidden_channels, filter_channels, n_heads, n_layers,
        kernel_size, _p_dropout, resblock, resblock_kernel_sizes, resblock_dilation_sizes, upsample_rates,
        upsample_initial_channel, upsample_kernel_sizes, spk_embed_dim, gin_channels, sampling_rate,
    ):
        super().__init__()
        self.enc_p = TextEncoder(
            self.phone_dim, inter_channels, hidden_channels, filter_channels, n_heads, n_layers, kernel_size, self.f0
        )
        self.dec = Generator(
            inter_channels, resblock, resblock_kernel_sizes, resblock_dilation_sizes, upsample_rates,
            upsample_initial_channel, upsample_kernel_sizes, gin_channels, sampling_rate, self.f0,
        )
        self.flow = ResidualCouplingBlock(inter_channels, hidden_channels, gin_channels)
        self.emb_g = nn.Embedding(spk_embed_dim, gin_channels)

    def remove_weight_norm(self):
        for module in self.modules():
            if hasattr(module, "weight_g"):
                remove_weight_norm(module)

    def infer(self, phone, sid, pitch=None, f0=None):
        """`phone` is (1, frames, dim), `pitch` the coarse 1-255 pitch and `f0` the pitch in Hz."""
        g = self.emb_g(sid).unsqueeze(-1)
        x_mask = phone.new_ones(phone.shape[0], 1, phone.shape[1])
        mean, log_scale = self.enc_p(phone, pitch, x_mask)
        z = mean + torch.exp(log_scale) * torch.randn_like(mean) * 0.66666
        return self.dec(self.flow.reverse(z, x_mask, g), f0, g)


class SynthesizerTrnMs768NSFsid(SynthesizerTrnMsNSFsid):
    pass


class SynthesizerTrnMs256NSFsid(SynthesizerTrnMsNSFsid):
    phone_dim = 256


class SynthesizerTrnMs768NSFsid_nono(SynthesizerTrnMsNSFsid):
    f0 = False


class SynthesizerTrnMs256NSFsid_nono(SynthesizerTrnMsNSFsid):
    phone_dim = 256
    f0 = False


SYNTHESIZERS = {
    ("v2", True): SynthesizerTrnMs768NSFsid,
    ("v2", False): SynthesizerTrnMs768NSFsid_nono,
    ("v1", True): SynthesizerTrnMs256NSFsid,
    ("v1", False): SynthesizerTrnMs256NSFsid_nono,
}


def load_synthesizer(checkpoint):
    """Builds the network of an RVC checkpoint. Raises ValueError unless every weight matches."""
    try:
        weights, config = checkpoint["weight"], list(checkpoint["config"])
        network = SYNTHESIZERS[checkpoint.get("version", "v1"), bool(checkpoint.get("f0", 1))]
        # Merged models keep the wrong speaker count in their config.
        config[-3] = weights["emb_g.weight"].shape[0]
        model = network(*config)
        report = model.load_state_dict(weights, strict=False)
    except (KeyError, TypeError, IndexError, AttributeError, RuntimeError) as error:
        raise ValueError(f"not a supported RVC checkpoint: {error}") from error
    unexpected = [key for key in report.unexpected_keys if not key.startswith("enc_q.")]
    if report.missing_keys or unexpected:
        raise ValueError(f"RVC checkpoint does not match: missing {report.missing_keys}, unexpected {unexpected}")
    model.remove_weight_norm()
    return model.float().eval()


class ConvBlockRes(nn.Module):
    def __init__(self, in_channels, out_channels):
        super().__init__()
        self.conv = nn.Sequential(
            nn.Conv2d(in_channels, out_channels, 3, padding=1, bias=False),
            nn.BatchNorm2d(out_channels),
            nn.ReLU(),
            nn.Conv2d(out_channels, out_channels, 3, padding=1, bias=False),
            nn.BatchNorm2d(out_channels),
            nn.ReLU(),
        )
        if in_channels != out_channels:
            self.shortcut = nn.Conv2d(in_channels, out_channels, 1)

    def forward(self, x):
        return self.conv(x) + (self.shortcut(x) if hasattr(self, "shortcut") else x)


def _conv_blocks(in_channels, out_channels, n_blocks):
    return nn.ModuleList(
        ConvBlockRes(in_channels if i == 0 else out_channels, out_channels) for i in range(n_blocks)
    )


class ResEncoderBlock(nn.Module):
    def __init__(self, in_channels, out_channels, n_blocks):
        super().__init__()
        self.conv = _conv_blocks(in_channels, out_channels, n_blocks)

    def forward(self, x):
        for block in self.conv:
            x = block(x)
        return x


class UnetEncoder(nn.Module):
    def __init__(self, widths, n_blocks):
        super().__init__()
        self.bn = nn.BatchNorm2d(widths[0])
        self.layers = nn.ModuleList(ResEncoderBlock(a, b, n_blocks) for a, b in zip(widths, widths[1:]))

    def forward(self, x):
        skips = []
        x = self.bn(x)
        for layer in self.layers:
            skips.append(layer(x))
            x = F.avg_pool2d(skips[-1], 2)
        return x, skips


class UnetIntermediate(nn.Module):
    def __init__(self, in_channels, out_channels, n_layers, n_blocks):
        super().__init__()
        self.layers = nn.ModuleList(
            ResEncoderBlock(in_channels if i == 0 else out_channels, out_channels, n_blocks) for i in range(n_layers)
        )

    def forward(self, x):
        for layer in self.layers:
            x = layer(x)
        return x


class ResDecoderBlock(nn.Module):
    def __init__(self, in_channels, out_channels, n_blocks):
        super().__init__()
        self.conv1 = nn.Sequential(
            nn.ConvTranspose2d(in_channels, out_channels, 3, stride=2, padding=1, output_padding=1, bias=False),
            nn.BatchNorm2d(out_channels),
            nn.ReLU(),
        )
        self.conv2 = _conv_blocks(out_channels * 2, out_channels, n_blocks)

    def forward(self, x, skip):
        x = torch.cat((self.conv1(x), skip), dim=1)
        for block in self.conv2:
            x = block(x)
        return x


class UnetDecoder(nn.Module):
    def __init__(self, in_channels, n_layers, n_blocks):
        super().__init__()
        self.layers = nn.ModuleList(
            ResDecoderBlock(in_channels >> i, in_channels >> (i + 1), n_blocks) for i in range(n_layers)
        )

    def forward(self, x, skips):
        for layer, skip in zip(self.layers, reversed(skips)):
            x = layer(x, skip)
        return x


class DeepUnet(nn.Module):
    def __init__(self, n_blocks):
        super().__init__()
        self.encoder = UnetEncoder([1, 16, 32, 64, 128, 256], n_blocks)
        self.intermediate = UnetIntermediate(256, 512, 4, n_blocks)
        self.decoder = UnetDecoder(512, 5, n_blocks)

    def forward(self, x):
        x, skips = self.encoder(x)
        return self.decoder(self.intermediate(x), skips)


class BiGRU(nn.Module):
    def __init__(self, in_features, hidden_features):
        super().__init__()
        self.gru = nn.GRU(in_features, hidden_features, batch_first=True, bidirectional=True)

    def forward(self, x):
        return self.gru(x)[0]


class E2E(nn.Module):
    """Log-mel spectrogram (1, 128, frames) to pitch salience (1, frames, 360)."""

    def __init__(self, n_mels=128, n_bins=360):
        super().__init__()
        self.unet = DeepUnet(n_blocks=4)
        self.cnn = nn.Conv2d(16, 3, 3, padding=1)
        self.fc = nn.Sequential(BiGRU(3 * n_mels, 256), nn.Linear(512, n_bins), nn.Dropout(0.25), nn.Sigmoid())

    def forward(self, mel):
        x = self.cnn(self.unet(mel.transpose(-1, -2).unsqueeze(1)))
        return self.fc(x.transpose(1, 2).flatten(-2))


class RMVPE:
    SAMPLE_RATE = 16_000
    HOP = 160
    N_FFT = 1024
    THRESHOLD = 0.03

    def __init__(self, weights_path, device):
        self.device = device
        self.model = E2E()
        self.model.load_state_dict(torch.load(weights_path, map_location="cpu", weights_only=True))
        self.model = self.model.float().eval().to(device)
        self.window = torch.hann_window(self.N_FFT, device=device)
        mel = librosa.filters.mel(sr=self.SAMPLE_RATE, n_fft=self.N_FFT, n_mels=128, fmin=30, fmax=8000, htk=True)
        self.mel_basis = torch.from_numpy(mel).float().to(device)
        self.cents = np.pad(20 * np.arange(360) + 1997.3794084376191, 4)

    @torch.inference_mode()
    def infer(self, audio):
        """Pitch in Hz every 10 ms of 16 kHz mono audio, with 0 where it is unvoiced."""
        samples = torch.from_numpy(audio).float().to(self.device).unsqueeze(0)
        spectrum = torch.stft(samples, self.N_FFT, self.HOP, window=self.window, return_complex=True).abs()
        mel = torch.log(torch.clamp(self.mel_basis @ spectrum, min=1e-5))
        frames = mel.shape[-1]
        salience = self.model(F.pad(mel, (0, -frames % 32)))[0, :frames].cpu().numpy()
        return self._decode(salience)

    def _decode(self, salience):
        """Averages the cents of the 9 bins around each peak."""
        window = np.argmax(salience, axis=1)[:, None] + np.arange(9)
        weights = np.take_along_axis(np.pad(salience, ((0, 0), (4, 4))), window, axis=1)
        cents = (weights * self.cents[window]).sum(axis=1) / weights.sum(axis=1).clip(min=1e-9)
        return np.where(salience.max(axis=1) > self.THRESHOLD, 10 * 2 ** (cents / 1200), 0.0)
