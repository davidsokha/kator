"""Offline integrity checks for a separate, user-supplied research directory."""

import csv
import hashlib
import sys
from pathlib import Path

from evidence import HERE, read, reference_text, require


def digest(path):
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


def check(group):
    manifest = read(HERE / "model-manifest.json")
    if group in ("checkpoint", "asr"):
        directory = Path("model" if group == "checkpoint" else "asr")
        for name, pin in manifest[group]["files"].items():
            require(digest(directory / name) == pin["sha256"], name)
    elif group in manifest["artifacts"]:
        require(digest(Path(group)) == manifest["artifacts"][group]["sha256"], group)
    elif group == "fixtures":
        with (HERE / "inputs.csv").open(encoding="utf-8-sig") as file:
            for row in csv.DictReader(file):
                require(digest(Path(row["file"])) == row["Hash"].lower(), row["file"])
    else:
        raise ValueError(group)


def fixtures():
    check("fixtures")
    reference_text()
    cues = [line.split("|") for line in Path("cues.txt").read_text("utf8").splitlines()]
    cues.append(["10b", *cues[9][1:3], cues[9][-1].replace("ភ្លាមៗ", "ភ្លាមភ្លាម")])
    return cues


if __name__ == "__main__":
    for group in sys.argv[1:]:
        check(group)
        print(group, "verified")
