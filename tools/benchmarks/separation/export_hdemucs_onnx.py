"""Portable fixed-shape FP32 ONNX exporter for torchaudio HDEMUCS_HIGH_MUSDB_PLUS (MIT).

Preserves 100% of original model weights and semantics:
  - Externalizes standard Hann STFT/iSTFT outside the ONNX graph (real-valued CaC tensors).
  - Replaces dynamic torch.eye in LocalState attention with a constant tensor during fixed-shape
    tracing so ONNX Runtime CUDA does not fail on an unassigned EyeLike node.

Usage:
  python tools/benchmarks/separation/export_hdemucs_onnx.py --output hdemucs_high_fp32.onnx
"""

from __future__ import annotations

import argparse
import hashlib
import time
from pathlib import Path

import numpy as np
import torch
import torchaudio

SR = 44100
SEG_LEN = 10 * SR  # 441,000 samples (10.0 s stereo @ 44.1 kHz)


class HDemucsCoreONNX(torch.nn.Module):
    """Exact neural core of torchaudio.models.HDemucs without complex STFT/iSTFT ops."""

    def __init__(self, inner: torch.nn.Module):
        super().__init__()
        self.inner = inner

    def forward(self, xt_in: torch.Tensor, mag_in: torch.Tensor) -> tuple[torch.Tensor, torch.Tensor]:
        m = self.inner
        x = mag_in
        B, C, Fq, T = x.shape
        mean = x.mean(dim=(1, 2, 3), keepdim=True)
        std = x.std(dim=(1, 2, 3), keepdim=True)
        x = (x - mean) / (1e-5 + std)

        xt = xt_in
        length = xt.shape[-1]
        meant = xt.mean(dim=(1, 2), keepdim=True)
        stdt = xt.std(dim=(1, 2), keepdim=True)
        xt = (xt - meant) / (1e-5 + stdt)

        saved = []
        saved_t = []
        lengths = []
        lengths_t = []

        for idx, encode in enumerate(m.freq_encoder):
            lengths.append(x.shape[-1])
            inject = None
            if idx < len(m.time_encoder):
                lengths_t.append(xt.shape[-1])
                tenc = m.time_encoder[idx]
                xt = tenc(xt)
                if not tenc.empty:
                    saved_t.append(xt)
                else:
                    inject = xt
            x = encode(x, inject)
            if idx == 0 and m.freq_emb is not None:
                frs = torch.arange(x.shape[-2], device=x.device)
                emb = m.freq_emb(frs).t()[None, :, :, None].expand_as(x)
                x = x + m.freq_emb_scale * emb
            saved.append(x)

        x = torch.zeros_like(x)
        xt = torch.zeros_like(x)

        for idx, decode in enumerate(m.freq_decoder):
            skip = saved.pop(-1)
            x, pre = decode(x, skip, lengths.pop(-1))
            offset = m.depth - len(m.time_decoder)
            if idx >= offset:
                tdec = m.time_decoder[idx - offset]
                length_t = lengths_t.pop(-1)
                if tdec.empty:
                    pre = pre[:, :, 0]
                    xt, _ = tdec(pre, None, length_t)
                else:
                    skip = saved_t.pop(-1)
                    xt, _ = tdec(xt, skip, length_t)

        S = len(m.sources)
        x = x.view(B, S, -1, Fq, T)
        x = x * std[:, None] + mean[:, None]
        xt = xt.view(B, S, -1, length)
        xt = xt * stdt[:, None] + meant[:, None]
        return x, xt


def export_hdemucs(output_path: Path, opset: int = 17) -> None:
    model = torchaudio.pipelines.HDEMUCS_HIGH_MUSDB_PLUS.get_model().cpu().eval()
    core = HDemucsCoreONNX(model).eval()

    dummy_wav = torch.randn(1, 2, SEG_LEN, dtype=torch.float32)
    with torch.no_grad():
        dummy_mag = model._magnitude(model._spec(dummy_wav))

    orig_eye = torch.eye

    def _const_eye(n, m=None, *, out=None, dtype=None, layout=torch.strided, device=None, requires_grad=False):
        mat = np.eye(int(n), int(n if m is None else m), dtype=np.float32)
        t = torch.from_numpy(mat)
        if dtype is not None:
            t = t.to(dtype)
        if device is not None:
            t = t.to(device)
        return t

    output_path.parent.mkdir(parents=True, exist_ok=True)
    t0 = time.perf_counter()
    torch.eye = _const_eye
    try:
        with torch.no_grad():
            torch.onnx.export(
                core,
                (dummy_wav, dummy_mag),
                str(output_path),
                input_names=["xt_in", "mag_in"],
                output_names=["x_freq", "xt_out"],
                opset_version=opset,
                dynamo=False,
            )
    finally:
        torch.eye = orig_eye

    elapsed = round(time.perf_counter() - t0, 2)
    size_bytes = output_path.stat().st_size
    sha256 = hashlib.sha256(output_path.read_bytes()).hexdigest()
    print(f"Exported {output_path} ({size_bytes} bytes, {size_bytes / 1048576:.2f} MiB) in {elapsed}s sha256={sha256}")


def main() -> int:
    parser = argparse.ArgumentParser(description="Export HTDemucs (HDEMUCS_HIGH_MUSDB_PLUS) to fixed-shape FP32 ONNX.")
    parser.add_argument("--output", type=Path, required=True, help="Output ONNX file path.")
    parser.add_argument("--opset", type=int, default=17, help="ONNX opset version (default: 17).")
    args = parser.parse_args()
    export_hdemucs(args.output, opset=args.opset)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
