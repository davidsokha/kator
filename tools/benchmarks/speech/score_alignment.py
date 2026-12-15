"""Reproducible strict 1-to-1 subtitle alignment matching and timing scorer (stdlib only).

Matches ground-truth speech turns to predicted cues via greedy maximum-overlap 1-to-1 matching
(minimum 200 ms overlap) and computes exact median and p95 start/end boundary errors, cue
coverage, missed turns, duplicate cues, merged turns, and same-speaker overlap violations.
"""

from __future__ import annotations

import statistics


def percentile(sorted_vals: list[float], pct: float) -> float:
    if not sorted_vals:
        return 0.0
    idx = (len(sorted_vals) - 1) * (pct / 100.0)
    lo = int(idx)
    hi = min(lo + 1, len(sorted_vals) - 1)
    frac = idx - lo
    return round(sorted_vals[lo] * (1.0 - frac) + sorted_vals[hi] * frac, 1)


def score_alignment_1to1(
    gt_turns: list[dict],
    pred_cues: list[dict],
    min_overlap_ms: int = 200,
) -> dict:
    """Evaluate predicted millisecond cues against ground-truth turns (strict 1-to-1)."""
    pairs: list[tuple[int, int, int]] = []
    for gi, g in enumerate(gt_turns):
        gs, ge = round(g["start_s"] * 1000), round(g["end_s"] * 1000)
        for pi, p in enumerate(pred_cues):
            ov = max(0, min(ge, p["end_ms"]) - max(gs, p["start_ms"]))
            if ov >= min_overlap_ms:
                pairs.append((ov, gi, pi))
    pairs.sort(key=lambda x: (-x[0], x[1], x[2]))

    matched_gt: dict[int, int] = {}
    used_pred: set[int] = set()
    for _, gi, pi in pairs:
        if gi not in matched_gt and pi not in used_pred:
            matched_gt[gi] = pi
            used_pred.add(pi)

    pred_to_gts: dict[int, list[int]] = {}
    for gi, g in enumerate(gt_turns):
        gs, ge = round(g["start_s"] * 1000), round(g["end_s"] * 1000)
        for pi, p in enumerate(pred_cues):
            if min(ge, p["end_ms"]) - max(gs, p["start_ms"]) >= min_overlap_ms:
                pred_to_gts.setdefault(pi, []).append(gi)

    merged_turns = sum(len(v) - 1 for v in pred_to_gts.values() if len(v) > 1)
    duplicates = sum(1 for pi in range(len(pred_cues)) if pi not in used_pred and pi in pred_to_gts)

    start_errs: list[float] = []
    end_errs: list[float] = []
    for gi, g in enumerate(gt_turns):
        if gi in matched_gt:
            gs, ge = round(g["start_s"] * 1000), round(g["end_s"] * 1000)
            p = pred_cues[matched_gt[gi]]
            start_errs.append(float(abs(p["start_ms"] - gs)))
            end_errs.append(float(abs(p["end_ms"] - ge)))

    same_spk_overlaps = 0
    by_spk: dict[str, list[tuple[int, int]]] = {}
    for p in pred_cues:
        if p.get("speaker"):
            by_spk.setdefault(p["speaker"], []).append((p["start_ms"], p["end_ms"]))
    for segs in by_spk.values():
        segs.sort()
        for a, b in zip(segs, segs[1:]):
            if b[0] < a[1]:
                same_spk_overlaps += 1

    all_errs = sorted(start_errs + end_errs)
    med = round(statistics.median(all_errs), 1) if all_errs else 9999.0
    p95 = percentile(all_errs, 95.0) if all_errs else 9999.0
    matched_n = len(matched_gt)
    gt_n = len(gt_turns)
    return {
        "gt_turns": gt_n,
        "emitted_cues": len(pred_cues),
        "matched_1to1": matched_n,
        "coverage_pct": round(100.0 * matched_n / max(1, gt_n), 1),
        "missed_turns": gt_n - matched_n,
        "duplicate_cues": duplicates,
        "merged_turns": merged_turns,
        "median_err_ms": med,
        "p95_err_ms": p95,
        "same_speaker_overlaps": same_spk_overlaps,
        "passes_150ms_med_300ms_p95": (med <= 150.0 and p95 <= 300.0),
        "passes_full_coverage": (matched_n == gt_n and duplicates == 0 and merged_turns == 0),
    }
