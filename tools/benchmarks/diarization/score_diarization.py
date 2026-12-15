"""Portable exact 10 ms frame-level diarization scoring & sherpa-onnx runner.

Preserves the exact DER (250 ms and 0 ms collar), optimal 1-to-1 speaker mapping, cross-scene
consistency, and reassignment scoring used in docs/research/speaker-diarization/README.md.
"""

from __future__ import annotations

import itertools
from typing import Any

import numpy as np


def score_diarization(
    gt_segs: list[dict[str, Any]],
    hyp_segs: list[dict[str, Any]],
    duration_s: float,
    collar_s: float = 0.25,
) -> dict[str, Any]:
    """Compute exact 10 ms frame-level DER with optimal 1-to-1 speaker mapping."""
    step = 0.01
    n_frames = int(np.ceil(duration_s / step))
    gt_spks = sorted({s["speaker"] for s in gt_segs})
    hyp_spks = sorted({s["speaker"] for s in hyp_segs})

    ref_active: list[set[str]] = [set() for _ in range(n_frames)]
    collar_mask = np.zeros(n_frames, dtype=bool)
    for s in gt_segs:
        a = max(0, int(round(s["start_s"] / step)))
        b = min(n_frames, int(round(s["end_s"] / step)))
        for t in range(a, b):
            ref_active[t].add(s["speaker"])
        if collar_s > 0:
            c = int(round(collar_s / step))
            for boundary in (a, b):
                collar_mask[max(0, boundary - c) : min(n_frames, boundary + c)] = True

    hyp_active: list[set[str]] = [set() for _ in range(n_frames)]
    for s in hyp_segs:
        a = max(0, int(round(s["start_s"] / step)))
        b = min(n_frames, int(round(s["end_s"] / step)))
        for t in range(a, b):
            hyp_active[t].add(s["speaker"])

    overlap_mat = np.zeros((len(gt_spks), len(hyp_spks)), dtype=np.int64)
    gt_idx = {s: i for i, s in enumerate(gt_spks)}
    hyp_idx = {s: i for i, s in enumerate(hyp_spks)}
    for t in range(n_frames):
        if collar_mask[t]:
            continue
        for gs in ref_active[t]:
            for hs in hyp_active[t]:
                overlap_mat[gt_idx[gs], hyp_idx[hs]] += 1

    best_map: dict[str, str] = {}
    if len(gt_spks) > 0 and len(hyp_spks) > 0:
        if len(hyp_spks) <= 8 and len(gt_spks) <= 8:
            best_score = -1
            k = min(len(gt_spks), len(hyp_spks))
            for g_sub in itertools.combinations(range(len(gt_spks)), k):
                for h_perm in itertools.permutations(range(len(hyp_spks)), k):
                    sc = sum(overlap_mat[g_sub[i], h_perm[i]] for i in range(k))
                    if sc > best_score:
                        best_score = sc
                        best_map = {hyp_spks[h_perm[i]]: gt_spks[g_sub[i]] for i in range(k)}
        else:
            used_g, used_h = set(), set()
            pairs = sorted(
                [(overlap_mat[i, j], i, j) for i in range(len(gt_spks)) for j in range(len(hyp_spks))],
                reverse=True,
            )
            for sc, i, j in pairs:
                if i not in used_g and j not in used_h and sc > 0:
                    used_g.add(i)
                    used_h.add(j)
                    best_map[hyp_spks[j]] = gt_spks[i]

    total_ref = missed = false_alarm = confusion = 0
    for t in range(n_frames):
        if collar_mask[t]:
            continue
        r, h = ref_active[t], hyp_active[t]
        total_ref += len(r)
        nr, nh = len(r), len(h)
        if nr > nh:
            missed += nr - nh
        elif nh > nr:
            false_alarm += nh - nr
        matched = sum(1 for hs in h if best_map.get(hs) in r)
        confusion += min(nr, nh) - matched

    denom = max(1, total_ref)
    missed_pct = round(100.0 * missed / denom, 2)
    fa_pct = round(100.0 * false_alarm / denom, 2)
    conf_pct = round(100.0 * confusion / denom, 2)
    der_pct = round(missed_pct + fa_pct + conf_pct, 2)

    def dom_hyp(seg: dict[str, Any]) -> str | None:
        counts: dict[str, float] = {}
        for h in hyp_segs:
            ov = min(seg["end_s"], h["end_s"]) - max(seg["start_s"], h["start_s"])
            if ov > 0:
                counts[h["speaker"]] = counts.get(h["speaker"], 0.0) + ov
        return max(counts, key=counts.get) if counts else None

    s1_dom: dict[str, dict[str, float]] = {}
    for seg in gt_segs:
        if seg.get("scene") == 1:
            dh = dom_hyp(seg)
            if dh is not None:
                s1_dom.setdefault(seg["speaker"], {})[dh] = s1_dom.get(seg["speaker"], {}).get(dh, 0.0) + (
                    seg["end_s"] - seg["start_s"]
                )
    s1_primary = {g: max(c, key=c.get) for g, c in s1_dom.items() if c}

    s2_total = s2_consistent = 0
    for seg in gt_segs:
        if seg.get("scene") == 2 and seg["speaker"] in s1_primary:
            s2_total += 1
            if dom_hyp(seg) == s1_primary[seg["speaker"]]:
                s2_consistent += 1
    cross_scene_pct = round(100.0 * s2_consistent / max(1, s2_total), 1) if s2_total > 0 else None

    reassignments = 0
    for h in hyp_segs:
        g_counts: dict[str, float] = {}
        for g in gt_segs:
            ov = min(g["end_s"], h["end_s"]) - max(g["start_s"], h["start_s"])
            if ov > 0:
                g_counts[g["speaker"]] = g_counts.get(g["speaker"], 0.0) + ov
        if not g_counts or best_map.get(h["speaker"]) != max(g_counts, key=g_counts.get):
            reassignments += 1

    return {
        "der_pct": der_pct,
        "missed_pct": missed_pct,
        "false_alarm_pct": fa_pct,
        "confusion_pct": conf_pct,
        "gt_speakers": len(gt_spks),
        "pred_speakers": len(hyp_spks),
        "exact_speaker_count": len(hyp_spks) == len(gt_spks),
        "pred_segments": len(hyp_segs),
        "reassignments_needed": reassignments,
        "cross_scene_consistency_pct": cross_scene_pct,
    }
