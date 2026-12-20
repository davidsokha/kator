"""Khmer ASR character error rate for each backend's TTS outputs (cues 01-12).

Same method as tools/benchmarks/voxpocket/score.py: the pinned Qwen3-ASR Khmer evaluator from
the VoxPocket research archive, evidence.normalize() and Levenshtein edits over reference chars.
Offline only. Writes build/gpu-bench/results/tts/<variant>/asr-cer.json.

    python -I tools/benchmarks/gpu-backends/score_tts.py cpu cuda vulkan vulkan-amd

A folder under build/gpu-bench/results/ may be given instead of a variant (for example
persist/pass-prompt-cuda). A folder with manifest.json ({"file.wav": "cue id"}, written by
persist.py sequence) scores every listed file against its cue.
"""

import json
import os
import sys
from pathlib import Path

os.environ.update(HF_HUB_OFFLINE="1", HF_HUB_DISABLE_TELEMETRY="1", TRANSFORMERS_OFFLINE="1")

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[2]
sys.path.insert(0, str(REPO / "tools" / "benchmarks" / "voxpocket"))

import torch  # noqa: E402
from evidence import normalize, reference_text  # noqa: E402
from qwen_asr import Qwen3ASRModel  # noqa: E402
from rapidfuzz.distance import Levenshtein  # noqa: E402

EVALUATOR = Path(r"E:\Kator\models\voxpocket-khmer\benchmark-v1\asr")
RESULTS = REPO / "build" / "gpu-bench" / "results" / "tts"
IDS = ["01", "02", "03", "04", "05", "06", "07", "08", "09", "10", "11", "12"]

cues = reference_text()
model = Qwen3ASRModel.from_pretrained(
    str(EVALUATOR), dtype=torch.bfloat16, device_map="cuda:0", max_inference_batch_size=4, max_new_tokens=768
)
for variant in sys.argv[1:]:
    folder = RESULTS / variant if (RESULTS / variant).is_dir() else RESULTS.parent / variant
    manifest = folder / "manifest.json"
    items = (list(json.loads(manifest.read_text("utf8")).items()) if manifest.exists()
             else [(f"{i}.wav", i) for i in IDS])
    rows = []
    for start in range(0, len(items), 4):
        batch = items[start:start + 4]
        results = model.transcribe(audio=[str(folder / name) for name, _ in batch])
        for (name, i), r in zip(batch, results):
            ref, hyp = normalize(cues[i]), normalize(r.text)
            rows.append({"id": i, "file": name, "edits": Levenshtein.distance(ref, hyp), "chars": len(ref)})
    edits, chars = sum(r["edits"] for r in rows), sum(r["chars"] for r in rows)
    out = {"variant": variant, "cer_pct": round(100 * edits / chars, 2), "edits": edits, "chars": chars, "rows": rows}
    (folder / "asr-cer.json").write_text(json.dumps(out, indent=2), "utf8")
    print(f"[cer] {variant}: {out['cer_pct']}% ({edits}/{chars})", flush=True)
