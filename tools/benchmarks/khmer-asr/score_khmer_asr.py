#!/usr/bin/env python3
"""Offline Khmer ASR & subtitle quality evaluator (Python 3 stdlib only, no network).

Computes space-normalized CER (primary Khmer metric), raw CER, broken Khmer grapheme count,
silence hallucinations, greedy 1-to-1 subtitle boundary error (median & p95 ms), missing-speech
rate, RTF, and manual correction effort against Kator's proposed P0 Khmer ASR targets.

Unavailable inputs are reported as None / "unavailable", never fabricated as zero.
"""

from __future__ import annotations

import argparse
import json
import math
import statistics
import unicodedata
from pathlib import Path
from typing import Any

KHMER_COENG = 0x17D2
TARGETS = {
    "clean_cer_pct_max": 10.0,
    "difficult_cer_pct_max": 20.0,
    "median_boundary_error_ms_max": 200.0,
    "gpu_rtf_max": 0.25,
    "cpu_rtf_max": 1.0,
    "correction_min_per_min_max": 2.0,
    "broken_graphemes_max": 0,
    "silence_hallucinations_max": 0,
}


def _is_khmer_consonant(cp: int) -> bool:
    return 0x1780 <= cp <= 0x17A2


def _is_khmer_dependent_mark(cp: int) -> bool:
    return (0x17B6 <= cp <= 0x17D1) or cp in (0x17D3, 0x17DD, KHMER_COENG)


def normalize_khmer_for_cer(text: str, strip_spaces: bool = True) -> str:
    """NFC-normalizes Khmer text and optionally strips spaces/ZWSP for space-normalized CER."""
    normalized = unicodedata.normalize("NFC", text).replace("\r\n", "\n").replace("\r", "\n")
    if strip_spaces:
        out = []
        for ch in normalized:
            cp = ord(ch)
            if ch.isspace() or cp in (0x200B, 0x200C, 0x200D, 0xFEFF):
                continue
            out.append(ch)
        return "".join(out)
    return " ".join(normalized.split())


def levenshtein_distance(a: str, b: str) -> int:
    if a == b:
        return 0
    if not a:
        return len(b)
    if not b:
        return len(a)
    prev = list(range(len(b) + 1))
    for i, ca in enumerate(a, start=1):
        curr = [i] + [0] * len(b)
        for j, cb in enumerate(b, start=1):
            cost = 0 if ca == cb else 1
            curr[j] = min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost)
        prev = curr
    return prev[-1]


def compute_cer(reference: str, hypothesis: str, strip_spaces: bool = True) -> dict[str, Any]:
    ref = normalize_khmer_for_cer(reference, strip_spaces=strip_spaces)
    hyp = normalize_khmer_for_cer(hypothesis, strip_spaces=strip_spaces)
    edits = levenshtein_distance(ref, hyp)
    denom = len(ref)
    return {
        "edits": edits,
        "ref_chars": denom,
        "cer_pct": round((edits / denom) * 100.0, 2) if denom > 0 else None,
    }


def count_broken_khmer_graphemes(text: str) -> int:
    """Counts dangling/split Khmer coeng (U+17D2) sequences or orphaned dependent marks."""
    broken = 0
    for line in text.replace("\r\n", "\n").replace("\r", "\n").split("\n"):
        for i, ch in enumerate(line):
            cp = ord(ch)
            if cp == KHMER_COENG:
                prev_ok = i > 0 and line[i - 1] not in (" ", "\u200b")
                next_ok = i + 1 < len(line) and _is_khmer_consonant(ord(line[i + 1]))
                if not (prev_ok and next_ok):
                    broken += 1
            elif _is_khmer_dependent_mark(cp):
                if i == 0 or line[i - 1] in (" ", "\u200b"):
                    broken += 1
    return broken


def _overlap_ms(a: dict[str, Any], b: dict[str, Any]) -> float:
    return max(0.0, min(float(a["end_ms"]), float(b["end_ms"])) - max(float(a["start_ms"]), float(b["start_ms"])))


def _percentile(values: list[float], pct: float) -> float | None:
    if not values:
        return None
    ordered = sorted(values)
    if len(ordered) == 1:
        return round(ordered[0], 2)
    rank = (pct / 100.0) * (len(ordered) - 1)
    lo = math.floor(rank)
    hi = math.ceil(rank)
    if lo == hi:
        return round(ordered[lo], 2)
    return round(ordered[lo] + (ordered[hi] - ordered[lo]) * (rank - lo), 2)


def score_boundaries(
    ref_cues: list[dict[str, Any]],
    hyp_cues: list[dict[str, Any]],
    min_overlap_ms: float = 200.0,
) -> dict[str, Any]:
    """Greedy 1-to-1 maximum-overlap matching between reference and predicted cues."""
    candidates: list[tuple[float, int, int]] = []
    for ri, rc in enumerate(ref_cues):
        for hi, hc in enumerate(hyp_cues):
            ov = _overlap_ms(rc, hc)
            if ov >= min_overlap_ms:
                candidates.append((ov, ri, hi))
    candidates.sort(key=lambda item: (-item[0], item[1], item[2]))

    used_ref: set[int] = set()
    used_hyp: set[int] = set()
    errors_ms: list[float] = []
    for _ov, ri, hi in candidates:
        if ri in used_ref or hi in used_hyp:
            continue
        used_ref.add(ri)
        used_hyp.add(hi)
        errors_ms.append(abs(float(hyp_cues[hi]["start_ms"]) - float(ref_cues[ri]["start_ms"])))
        errors_ms.append(abs(float(hyp_cues[hi]["end_ms"]) - float(ref_cues[ri]["end_ms"])))

    missing = len(ref_cues) - len(used_ref)
    return {
        "matched_cues": len(used_ref),
        "ref_cues": len(ref_cues),
        "hyp_cues": len(hyp_cues),
        "missing_cues": missing,
        "missing_speech_rate_pct": round((missing / len(ref_cues)) * 100.0, 2) if ref_cues else None,
        "median_boundary_error_ms": round(statistics.median(errors_ms), 2) if errors_ms else None,
        "p95_boundary_error_ms": _percentile(errors_ms, 95.0),
    }


def count_silence_hallucinations(
    hyp_cues: list[dict[str, Any]],
    silence_intervals: list[dict[str, Any]],
) -> int:
    count = 0
    for hc in hyp_cues:
        mid = (float(hc["start_ms"]) + float(hc["end_ms"])) / 2.0
        if any(float(s["start_ms"]) <= mid <= float(s["end_ms"]) for s in silence_intervals):
            count += 1
    return count


def _check_max(value: float | int | None, limit: float | int) -> str:
    if value is None:
        return "unavailable"
    return "passed" if value <= limit else "failed"


def evaluate_sample(sample: dict[str, Any]) -> dict[str, Any]:
    ref_cues = sample.get("reference_cues", [])
    hyp_cues = sample.get("hypothesis_cues", [])
    silences = sample.get("silence_intervals", [])
    category = sample.get("category", "unknown")
    is_clean = category == "clean_narration"

    ref_text = " ".join(c.get("text", "") for c in ref_cues)
    hyp_text = " ".join(c.get("text", "") for c in hyp_cues)
    cer_space_norm = compute_cer(ref_text, hyp_text, strip_spaces=True)
    cer_raw = compute_cer(ref_text, hyp_text, strip_spaces=False)
    broken = sum(count_broken_khmer_graphemes(c.get("text", "")) for c in hyp_cues)
    hallucinations = count_silence_hallucinations(hyp_cues, silences)
    boundaries = score_boundaries(ref_cues, hyp_cues)

    audio_s = sample.get("audio_duration_seconds")
    proc_s = sample.get("processing_seconds")
    device = sample.get("device")
    rtf = (
        round(float(proc_s) / float(audio_s), 4)
        if audio_s and proc_s is not None and float(audio_s) > 0
        else None
    )

    corr_s = sample.get("manual_correction_seconds")
    corr_min_per_min = (
        round((float(corr_s) / 60.0) / (float(audio_s) / 60.0), 3)
        if audio_s and corr_s is not None and float(audio_s) > 0
        else None
    )

    cer_limit = TARGETS["clean_cer_pct_max"] if is_clean else TARGETS["difficult_cer_pct_max"]
    rtf_limit = (
        TARGETS["gpu_rtf_max"]
        if device == "gpu"
        else TARGETS["cpu_rtf_max"]
        if device == "cpu"
        else None
    )

    checks = {
        "cer": _check_max(cer_space_norm["cer_pct"], cer_limit),
        "median_boundary_error": _check_max(
            boundaries["median_boundary_error_ms"], TARGETS["median_boundary_error_ms_max"]
        ),
        "rtf": _check_max(rtf, rtf_limit) if rtf_limit is not None else "unavailable",
        "correction_effort": _check_max(corr_min_per_min, TARGETS["correction_min_per_min_max"]),
        "broken_graphemes": _check_max(broken, TARGETS["broken_graphemes_max"]),
        "silence_hallucinations": _check_max(hallucinations, TARGETS["silence_hallucinations_max"]),
    }

    return {
        "id": sample.get("id", "unnamed"),
        "category": category,
        "cer_space_normalized": cer_space_norm,
        "cer_raw": cer_raw,
        "boundaries": boundaries,
        "broken_graphemes": broken,
        "silence_hallucinations": hallucinations,
        "rtf": rtf,
        "device": device,
        "manual_correction_min_per_min": corr_min_per_min,
        "target_checks": checks,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Score Khmer ASR subtitle JSON fixtures offline.")
    parser.add_argument("input", type=Path, help="JSON file containing a 'samples' array.")
    parser.add_argument("--output", type=Path, default=None, help="Optional JSON output path.")
    args = parser.parse_args(argv)

    payload = json.loads(args.input.read_text(encoding="utf-8"))
    samples = payload.get("samples", [])
    results = [evaluate_sample(sample) for sample in samples]
    report = {
        "targets": TARGETS,
        "sample_count": len(results),
        "results": results,
    }
    text = json.dumps(report, ensure_ascii=False, indent=2) + "\n"
    if args.output:
        args.output.write_text(text, encoding="utf-8")
    else:
        print(text, end="")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
