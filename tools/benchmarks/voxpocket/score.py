import json
import os
import sys
from pathlib import Path

os.environ.update(
    HF_HUB_OFFLINE="1",
    HF_HUB_DISABLE_TELEMETRY="1",
    TRANSFORMERS_OFFLINE="1",
    GRADIO_ANALYTICS_ENABLED="False",
)
import torch
from evidence import normalize as norm
from evidence import reference_text
from inputs import check
from qwen_asr import Qwen3ASRModel
from rapidfuzz.distance import Levenshtein

cues = reference_text()
check("asr")
if "--check" in sys.argv:
    print("ASR imports ok")
    sys.exit()
m = Qwen3ASRModel.from_pretrained(
    "asr",
    dtype=torch.bfloat16,
    device_map="cuda:0",
    max_inference_batch_size=4,
    max_new_tokens=768,
)
for name in sys.argv[1:]:
    p = Path(name)
    if (p / "asr.json").exists():
        raise FileExistsError(p / "asr.json")
    rows = []
    for ids in (
        ["01", "02", "03", "04"],
        ["05", "06", "07", "08"],
        ["09", "10", "10b", "11"],
        ["12"],
    ):
        results = m.transcribe(audio=[str(p / (i + ".wav")) for i in ids])
        assert len(results) == len(ids)
        for i, r in zip(ids, results):
            ref = norm(cues[i])
            hyp = norm(r.text)
            rows.append(
                {
                    "id": i,
                    "text": r.text,
                    "language": r.language,
                    "edits": Levenshtein.distance(ref, hyp),
                    "chars": len(ref),
                }
            )
    (p / "asr.json").write_text(json.dumps(rows, ensure_ascii=False, indent=2), "utf8")
    base = [r for r in rows if r["id"] != "10b"]
    print(
        name, sum(r["edits"] for r in base), sum(r["chars"] for r in base), flush=True
    )
