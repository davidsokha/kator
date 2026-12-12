"""Reconcile the archived Stage B metrics without models, audio or network access."""

import argparse
import csv
import hashlib
import json
import math
import re
import unicodedata
from pathlib import Path

HERE = Path(__file__).resolve().parent
EVIDENCE = HERE / "../../../docs/research/voxpocket-khmer"
IDS = [f"{i:02}" for i in range(1, 13)]
TAKES = IDS + ["10b"]
LABELS = sorted(
    f"{q}-{steps}-{device}"
    for q in ["Q8_0", "Q4_K"]
    for steps in [10, 5]
    for device in ["cpu", "cuda"]
)
FIELDS = [
    "ready",
    "cli_ws",
    "server_ws",
    "cli_exited",
    "server_exited",
    "list_status",
    "man-1",
    "woman-1",
    "rtf",
]
AUDIO = ["wall", "audio", "rtf", "peak", "rails"]


def require(condition, detail):
    if not condition:
        raise ValueError(detail)


def read(path):
    return json.loads(path.read_text(encoding="utf8"))


def normalize(text):
    return "".join(
        c
        for c in unicodedata.normalize("NFC", text.casefold())
        if unicodedata.category(c)[0] in "LMN"
    )


def reference_text():
    lines = (HERE / "cues.txt").read_text(encoding="utf8").splitlines()
    cues = {
        line.split("|")[0]: re.sub(r"^\([^)]*\)", "", line.split("|")[-1])
        for line in lines
    }
    require(list(cues) == IDS and len(lines) == 12, "cue order")
    cues["10b"] = cues["10"].replace("ភ្លាមៗ", "ភ្លាមភ្លាម")
    return cues


def selected(row, fields):
    return {k: row[k] for k in fields}


def collect(root):
    """Export only fixed numeric fields. Never copy ASR text, paths or server logs."""
    data = {"asr": {}, "cells": {}}
    for label in ["f16", "fp32", *LABELS]:
        directory = root / label if label in ("f16", "fp32") else root / "runs" / label
        raw = read(directory / "asr.json")
        require(len(raw) == len(TAKES), label)
        data["asr"][label] = {r["id"]: selected(r, ["edits", "chars"]) for r in raw}
        if label in LABELS:
            m = read(directory / "metrics.json")
            require(m["label"] == label and set(m["rows"]) == set(TAKES), label)
            data["cells"][label] = {
                **selected(m, FIELDS),
                "cold": selected(m["cold"], AUDIO),
                "rows": {i: selected(m["rows"][i], AUDIO) for i in TAKES},
            }
    return data


def compute(data):
    lengths = {i: len(normalize(text)) for i, text in reference_text().items()}
    require(sum(lengths[i] for i in IDS) == 900, "reference corpus")
    require(
        set(data) == {"cells", "asr"} and set(data["cells"]) == set(LABELS), "matrix"
    )
    require(set(data["asr"]) == {"f16", "fp32", *LABELS}, "ASR cells")
    for label, scores in data["asr"].items():
        require(set(scores) == set(TAKES), label)
        for i, s in scores.items():
            require(
                set(s) == {"edits", "chars"}
                and s["chars"] == lengths[i]
                and type(s["edits"]) is int
                and s["edits"] >= 0,
                (label, i),
            )

    def cer(label, ids):
        return (
            100
            * sum(data["asr"][label][i]["edits"] for i in ids)
            / sum(lengths[i] for i in ids)
        )

    rows = []
    for label in LABELS:
        m = data["cells"][label]
        require(
            set(m) == set(FIELDS + ["cold", "rows"]) and set(m["rows"]) == set(TAKES),
            label,
        )
        require(
            m["cli_exited"] is True
            and m["server_exited"] is True
            and m["list_status"] == 404,
            label,
        )
        for k in ["ready", "cli_ws", "server_ws", "man-1", "woman-1"]:
            require(math.isfinite(m[k]) and m[k] > 0, (label, k))
        for r in [m["cold"], *m["rows"].values()]:
            require(
                set(r) == set(AUDIO) and all(math.isfinite(x) for x in r.values()),
                label,
            )
            require(
                r["audio"] > 0
                and r["wall"] > 0
                and math.isclose(r["rtf"], r["wall"] / r["audio"]),
                label,
            )
            require(0 < r["peak"] <= 1 and r["rails"] == 0, label)

        def ratio(ids, m=m):
            return sum(m["rows"][i]["wall"] for i in ids) / sum(
                m["rows"][i]["audio"] for i in ids
            )

        cached = ratio(IDS[1:])
        require(math.isclose(cached, m["rtf"]), label)
        values = {
            "ready_s": m["ready"],
            "cold_s": m["cold"]["wall"],
            "cold_rtf": m["cold"]["rtf"],
            "rtf": cached,
            "cli_GB": m["cli_ws"] / 1e9,
            "server_GB": m["server_ws"] / 1e9,
            "short_rtf": ratio(IDS[1:9]),
            "stress_s": m["rows"]["12"]["audio"],
            "rails": sum(r["rails"] for r in m["rows"].values()),
            "cer": cer(label, IDS),
            "delta_pp": cer(label, IDS) - cer("f16", IDS),
            "drama_cer": cer(label, IDS[:9]),
            "khmer_cer": cer(label, IDS[:7]),
        }
        rows.append(
            {"label": label, **{k: str(round(v, 4)) for k, v in values.items()}}
        )
    return rows


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--export",
        type=Path,
        help="Fresh run root. Write sanitized files there using exclusive creation.",
    )
    root = parser.parse_args().export
    if root:
        data = collect(root)
        rows = compute(data)
        with (root / "metrics.json").open("x", encoding="utf8") as file:
            json.dump(data, file, indent=2)
            file.write("\n")
        with (root / "summary.csv").open("x", newline="") as file:
            writer = csv.DictWriter(file, fieldnames=rows[0])
            writer.writeheader()
            writer.writerows(rows)
    else:
        manifest = read(EVIDENCE / "model-manifest.json")
        for filename, pin in [
            ("cues.txt", manifest["experiment"]["cues"]),
            ("windows.patch", manifest["runtime"]["patch"]),
        ]:
            require(
                hashlib.sha256((HERE / filename).read_bytes()).hexdigest()
                == pin["sha256"],
                filename,
            )
        rows = compute(read(EVIDENCE / "metrics.json"))
        with (EVIDENCE / "results.csv").open(newline="") as file:
            require(rows == list(csv.DictReader(file)), "CSV mismatch")
        print("Verified eight cells, timings, working sets, CER and pinned inputs.")
