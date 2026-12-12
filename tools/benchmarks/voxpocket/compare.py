import csv
import random
from pathlib import Path

import numpy as np
import soundfile as sf

out = Path("listening")
out.mkdir()
rng = random.Random(121226)


def pairs(label, a, b, ids):
    order = [0, 1] * (len(ids) // 2)
    rng.shuffle(order)
    timeline = []
    with (out / (label + ".csv")).open("w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["cue", "start_s", "A", "B"])
        for i, flip in zip(ids, order):
            takes = [a, b]
            if flip:
                takes.reverse()
            w.writerow([i, round(sum(map(len, timeline)) / 44100, 2), *takes])
            for j, d in enumerate(takes):
                x, sr = sf.read(Path(d) / (i + ".wav"))
                assert sr == 44100
                timeline.extend([x, np.zeros(int(sr * (1.5 if j else 0.55)))])
    sf.write(out / (label + ".wav"), np.concatenate(timeline), 44100, subtype="PCM_16")


for b in ["cuda", "cpu"]:
    for q in ["Q4_K", "Q8_0"]:
        a = f"runs/{q}-10-{b}"
        c = f"runs/{q}-5-{b}"

        pairs(f"{q}-{b}-steps", a, c, ["04", "05", "06", "07", "08", "09"])
        pairs(
            f"{q}-{b}-baseline",
            "f16",
            c,
            ["04", "05", "06", "07", "08", "09", "10", "11"],
        )
