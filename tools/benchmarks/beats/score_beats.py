"""Score beat detection against hand-annotated beats. Needs mir_eval, and librosa for --librosa.

python score_beats.py --split split.txt --data DIR --set tune [--opts JSON]... [--librosa] [--genres]
split.txt lines: "<set> <genre> <number>"; DIR holds audio/<genre>.<number>.wav and beats/*.beats.
"""

import argparse
import json
import subprocess
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import mir_eval
import numpy as np

HERE = Path(__file__).parent
METRICS = ("F", "CMLt", "AMLt", "half/double/offbeat F")


def reference(data, clip):
    lines = (data / "beats" / f"{clip}.beats").read_text().split("\n")
    return np.array([float(line.split()[0]) for line in lines if line.strip()])


def score(ref, est):
    est = np.unique(np.asarray(est, float))
    f = lambda beats: mir_eval.beat.f_measure(ref, beats) if len(beats) else 0.0
    if len(est) < 2:
        return dict(zip(METRICS, (0.0,) * 4)), []
    _, cmlt, _, amlt = mir_eval.beat.continuity(ref, est)
    middle = (est[1:] + est[:-1]) / 2
    best = max(f(b) for b in (est, est[::2], est[1::2], middle, np.sort(np.r_[est, middle])))
    errors = [est[np.argmin(abs(est - r))] - r for r in ref]
    return dict(zip(METRICS, (f(est), cmlt, amlt, best))), [e for e in errors if abs(e) <= 0.07]


def librosa_beats(path):
    import librosa

    samples, rate = librosa.load(path, sr=22050)
    return librosa.beat.beat_track(y=samples, sr=rate, units="time")[1].tolist()


def kator_beats(paths, opts, workers=10):
    flags = [part for text in opts for part in ("--opts", text)]

    def run(chunk):
        command = ["node", str(HERE / "run-detect.ts"), *flags, *map(str, chunk)]
        return json.loads(subprocess.run(command, check=True, capture_output=True).stdout)

    merged = {}
    with ThreadPoolExecutor(workers) as pool:
        for part in pool.map(run, [paths[i::workers] for i in range(workers) if paths[i::workers]]):
            merged.update(part)
    return [[merged[p.name][i]["beats"] for p in paths] for i in range(len(opts))]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--split", type=Path, required=True)
    parser.add_argument("--data", type=Path, required=True)
    parser.add_argument("--set", required=True)
    parser.add_argument("--opts", action="append", default=[])
    parser.add_argument("--librosa", action="store_true")
    parser.add_argument("--genres", action="store_true")
    parser.add_argument("--out", type=Path)
    args = parser.parse_args()
    rows = [line.split() for line in args.split.read_text().splitlines()]
    clips = [f"{genre}.{number}" for name, genre, number in rows if name == args.set]
    paths = [args.data / "audio" / f"{clip}.wav" for clip in clips]
    refs = [reference(args.data, clip) for clip in clips]
    report = {}
    opts = args.opts or ["{}"]
    if args.librosa:
        # One process: librosa compiles its code once per process, then takes about 0.15 s a clip.
        runs = [("librosa", [librosa_beats(path) for path in paths])]
    else:
        runs = [("kator " + o, b) for o, b in zip(opts, kator_beats(paths, opts))]
    print(f"{len(clips)} clips  {'  '.join(METRICS)}  median error ms")
    for label, beats in runs:
        scored = [score(r, b) for r, b in zip(refs, beats)]
        mean = lambda items: {m: float(np.mean([i[0][m] for i in items])) for m in METRICS}
        errors = [e for _, clip_errors in scored for e in clip_errors]
        summary = mean(scored)
        offset = float(np.median(errors) * 1000)
        print("  ".join(f"{summary[m]:.3f}" for m in METRICS), f"{offset:+.0f}", label, flush=True)
        report[label] = {"mean": summary, "medianErrorMs": offset, "clips": {
            clip: s[0] for clip, s in zip(clips, scored)}}
        if args.genres:
            for genre in dict.fromkeys(c.split(".")[0] for c in clips):
                part = mean([s for c, s in zip(clips, scored) if c.startswith(genre + ".")])
                print("   ", "  ".join(f"{part[m]:.3f}" for m in METRICS), genre)
    if args.out:
        args.out.write_text(json.dumps(report, indent=1))


if __name__ == "__main__":
    main()
