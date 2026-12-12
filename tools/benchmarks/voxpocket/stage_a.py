import csv
import json
import os
import random
import sys
import time
from pathlib import Path

from inputs import check, fixtures

os.environ.update(
    HF_HUB_OFFLINE="1",
    HF_HUB_DISABLE_TELEMETRY="1",
    TRANSFORMERS_OFFLINE="1",
    GRADIO_ANALYTICS_ENABLED="False",
)
cues = fixtures()
check("checkpoint")
if "--check" in sys.argv:
    print("Fixtures OK", [len(c[-1]) for c in cues])
    sys.exit()
import numpy as np
import psutil
import soundfile as sf
import torch
from voxcpm.core import VoxCPM

dtype = sys.argv[1]
assert dtype in ("float16", "bfloat16", "float32")
for ref in ("man-1", "woman-1"):
    info = sf.info(ref + ".wav")
    assert 5 <= info.duration <= 8 and info.channels == 1
model = Path("model")
cfg = json.loads((model / "config.json").read_text())
assert cfg["dtype"] == "bfloat16"
if dtype != cfg["dtype"]:
    model = Path("model-" + dtype)
    model.mkdir()
    for f in Path("model").iterdir():
        if f.is_file() and f.name != "config.json":
            (model / f.name).hardlink_to(f)
    cfg["dtype"] = dtype
    (model / "config.json").write_text(json.dumps(cfg))
out = Path(sys.argv[2])
out.mkdir()
proc = psutil.Process()
start = time.perf_counter()
m = VoxCPM.from_pretrained(
    hf_model_id=str(model), load_denoiser=False, optimize=False, device="cuda"
)
torch.cuda.synchronize()
load = time.perf_counter() - start
sr = m.tts_model.sample_rate
assert sr == 44100
lm = next(m.tts_model.base_lm.parameters()).dtype
vae = next(m.tts_model.audio_vae.parameters()).dtype
assert str(lm) == "torch." + dtype and vae == torch.float32
meta = {
    "load_s": load,
    "torch": torch.__version__,
    "gpu": torch.cuda.get_device_name(),
    "lm": str(lm),
    "vae": str(vae),
    "sample_rate": sr,
}
print(meta, flush=True)
(out / "model.json").write_text(json.dumps(meta, indent=2))
with (out / "results.csv").open("w", newline="") as f:
    wr = csv.writer(f)
    wr.writerow(
        [
            "cue",
            "voice",
            "seed",
            "wall_s",
            "audio_s",
            "rtf",
            "peak_ws_bytes",
            "peak_gpu_allocated_bytes",
            "peak_amplitude",
            "clipped_samples",
        ]
    )
    for idx, voice, kind, text in cues:
        seed = 4100 + int(idx[:2])
        torch.manual_seed(seed)
        random.seed(seed)
        np.random.seed(seed)
        torch.cuda.reset_peak_memory_stats()
        torch.cuda.synchronize()
        t = time.perf_counter()
        wav = m.generate(
            text=text,
            prompt_wav_path=voice + ".wav",
            prompt_text=Path(voice + ".txt").read_text("utf8").strip(),
            cfg_value=2.0,
            inference_timesteps=10,
            normalize=False,
        )
        torch.cuda.synchronize()
        wall = time.perf_counter() - t
        assert (
            wav.ndim == 1
            and len(wav) > 0
            and np.isfinite(wav).all()
            and abs(wav).max() > 0.001
        ), idx
        dur = len(wav) / sr
        sf.write(out / (idx + ".wav"), wav, sr, subtype="PCM_16")
        row = [
            idx,
            voice,
            seed,
            wall,
            dur,
            wall / dur,
            proc.memory_info().peak_wset,
            torch.cuda.max_memory_allocated(),
            float(abs(wav).max()),
            int((abs(wav) >= 1).sum()),
        ]
        wr.writerow(row)
        f.flush()
        print(row, flush=True)
review = np.concatenate(
    [np.r_[sf.read(out / (idx + ".wav"))[0], np.zeros(sr)] for idx, *_ in cues[3:9]]
)
sf.write(out / "listen-04-09.wav", review, sr)
