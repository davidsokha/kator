"""Portable Chinese subtitle OCR extraction, change detection, and 1-to-1 scoring script.

Reproduces the benchmark in docs/research/subtitle-ocr/README.md given a corpus directory
(from generate_corpus.py) and a directory containing the 8 official PaddlePaddle ONNX models.
"""

from __future__ import annotations

import argparse
import gc
import json
import re
import subprocess
import time
import unicodedata
from pathlib import Path

import cv2
import numpy as np
import psutil
import yaml
from rapidocr_onnxruntime import RapidOCR

MODEL_SPECS = [
    ("ppocrv6_tiny", "v6_tiny_det", "v6_tiny_rec"),
    ("ppocrv6_small", "v6_small_det", "v6_small_rec"),
    ("ppocrv6_medium", "v6_medium_det", "v6_medium_rec"),
    ("ppocrv5_mobile", "v5_mobile_det", "v5_mobile_rec"),
]


def ensure_dict_txt(rec_dir: Path) -> Path:
    dt = rec_dir / "dict.txt"
    if dt.exists():
        return dt
    cfg = yaml.safe_load((rec_dir / "inference.yml").read_text("utf-8"))
    chars = cfg["PostProcess"]["character_dict"]
    dt.write_text("\n".join(str(c) for c in chars) + "\n", encoding="utf-8")
    return dt


def norm_zh(s: str) -> str:
    return re.sub(r"\s+", "", unicodedata.normalize("NFC", s).strip())


def levenshtein(a: str, b: str) -> int:
    if len(a) < len(b):
        a, b = b, a
    prev = list(range(len(b) + 1))
    for ca in a:
        curr = [prev[0] + 1]
        for j, cb in enumerate(b, 1):
            curr.append(min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + (ca != cb)))
        prev = curr
    return prev[-1]


def extract_roi_frames(
    mp4_path: Path, w: int, h: int, fps: int, y_min: float = 0.72, y_max: float = 0.96
) -> tuple[list[tuple[int, np.ndarray]], float]:
    y0 = int(h * y_min) & ~1
    ch = int(h * (y_max - y_min)) & ~1
    t0 = time.perf_counter()
    cmd = [
        "ffmpeg", "-hide_banner", "-loglevel", "error",
        "-i", str(mp4_path),
        "-vf", f"fps={fps},crop={w}:{ch}:0:{y0}",
        "-f", "rawvideo", "-pix_fmt", "bgr24", "-",
    ]
    raw = subprocess.check_output(cmd)
    decode_s = time.perf_counter() - t0
    frame_bytes = w * ch * 3
    n = len(raw) // frame_bytes
    step_ms = int(round(1000.0 / fps))
    frames = [
        (i * step_ms, np.frombuffer(raw, dtype=np.uint8, count=frame_bytes, offset=i * frame_bytes).reshape((ch, w, 3)))
        for i in range(n)
    ]
    return frames, decode_s


def ocr_frame(engine: RapidOCR, bgr: np.ndarray) -> str:
    res, _ = engine(bgr, use_det=True, use_cls=False, use_rec=True)
    if not res:
        return ""
    return "".join(r[1].strip() for r in res if r[2] >= 0.65 and r[1].strip())


def subtitle_signature(bgr: np.ndarray) -> np.ndarray:
    gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
    bright = (gray > 195).astype(np.uint8) * 255
    edges = cv2.Canny(gray, 100, 220)
    mask = cv2.bitwise_and(bright, cv2.dilate(edges, np.ones((3, 3), np.uint8)))
    return cv2.resize(mask, (160, 32), interpolation=cv2.INTER_AREA)


def collapse_cues(frame_texts: list[tuple[int, str]], step_ms: int) -> list[dict]:
    cues: list[dict] = []
    cur: dict | None = None
    for t_ms, txt in frame_texts:
        nt = norm_zh(txt)
        if not nt:
            if cur is not None:
                cur["end_ms"] = t_ms
                cues.append(cur)
                cur = None
            continue
        if cur is None:
            cur = {"start_ms": t_ms, "end_ms": t_ms + step_ms, "texts": [txt]}
        else:
            prev_nt = norm_zh(cur["texts"][-1])
            sim = 1.0 - levenshtein(prev_nt, nt) / max(1, len(prev_nt), len(nt))
            if sim >= 0.78:
                cur["end_ms"] = t_ms + step_ms
                cur["texts"].append(txt)
            else:
                cur["end_ms"] = t_ms
                cues.append(cur)
                cur = {"start_ms": t_ms, "end_ms": t_ms + step_ms, "texts": [txt]}
    if cur is not None:
        cues.append(cur)

    cleaned = []
    for c in cues:
        if c["end_ms"] - c["start_ms"] < 200:
            continue
        counts: dict[str, int] = {}
        for t in c["texts"]:
            counts[t] = counts.get(t, 0) + 1
        best_txt = max(counts.items(), key=lambda kv: (kv[1], len(kv[0])))[0]
        cleaned.append({"start_ms": c["start_ms"], "end_ms": c["end_ms"], "text": best_txt})
    return cleaned


def run_strategy(
    engine: RapidOCR, mp4_path: Path, vid: dict, strategy: str, diff_threshold: float = 2.0
) -> tuple[list[dict], dict]:
    if strategy == "fixed_5fps":
        fps, step_ms = 5, 200
        frames, decode_s = extract_roi_frames(mp4_path, vid["width"], vid["height"], fps)
        t0 = time.perf_counter()
        ft = [(t_ms, ocr_frame(engine, bgr)) for t_ms, bgr in frames]
        ocr_s = time.perf_counter() - t0
        ocr_calls = len(frames)
    elif strategy.startswith("change_10fps"):
        fps, step_ms = 10, 100
        frames, decode_s = extract_roi_frames(mp4_path, vid["width"], vid["height"], fps)
        t0 = time.perf_counter()
        sigs = [subtitle_signature(bgr) for _, bgr in frames]
        ft = []
        last_sig = None
        last_txt = ""
        ocr_calls = 0
        for (t_ms, bgr), sig in zip(frames, sigs):
            if int(np.count_nonzero(sig > 25)) < 18:
                last_sig = None
                last_txt = ""
                ft.append((t_ms, ""))
                continue
            changed = (
                last_sig is None
                or float(np.mean(np.abs(sig.astype(np.float32) - last_sig.astype(np.float32)))) > diff_threshold
            )
            if changed:
                last_txt = ocr_frame(engine, bgr)
                ocr_calls += 1
                last_sig = sig
            ft.append((t_ms, last_txt))
        ocr_s = time.perf_counter() - t0
    else:
        raise ValueError(f"Unknown strategy: {strategy}")

    cues = collapse_cues(ft, step_ms)
    return cues, {
        "decode_s": round(decode_s, 3),
        "ocr_s": round(ocr_s, 3),
        "total_s": round(decode_s + ocr_s, 3),
        "frames_decoded": len(frames),
        "ocr_calls": ocr_calls,
        "emitted_cues": len(cues),
    }


def evaluate_cues_one_to_one(gt_cues: list[dict], pred_cues: list[dict], min_overlap_ms: int = 200) -> dict:
    """Strict one-to-one greedy maximum-overlap matching between ground-truth and emitted cues."""
    pairs = []
    for gi, gc in enumerate(gt_cues):
        for pi, pc in enumerate(pred_cues):
            ov = max(0, min(gc["end_ms"], pc["end_ms"]) - max(gc["start_ms"], pc["start_ms"]))
            if ov >= min_overlap_ms:
                pairs.append((ov, gi, pi))
    # Sort descending by overlap so each GT and each predicted cue is matched at most once
    pairs.sort(key=lambda x: (-x[0], x[1], x[2]))

    matched_gt: dict[int, int] = {}
    used_pred: set[int] = set()
    for ov, gi, pi in pairs:
        if gi not in matched_gt and pi not in used_pred:
            matched_gt[gi] = pi
            used_pred.add(pi)

    # Unmatched predicted cues that still overlap an already-matched GT cue count as duplicates
    duplicates = 0
    for pi, pc in enumerate(pred_cues):
        if pi in used_pred:
            continue
        if any(
            max(0, min(gc["end_ms"], pc["end_ms"]) - max(gc["start_ms"], pc["start_ms"])) >= min_overlap_ms
            for gc in gt_cues
        ):
            duplicates += 1

    edits = chars = exact = 0
    start_errs: list[int] = []
    end_errs: list[int] = []
    for gi, gc in enumerate(gt_cues):
        ref_n = norm_zh(gc["text"])
        chars += len(ref_n)
        if gi in matched_gt:
            pc = pred_cues[matched_gt[gi]]
            hyp_n = norm_zh(pc["text"])
            e = levenshtein(ref_n, hyp_n)
            edits += e
            if e == 0:
                exact += 1
            start_errs.append(abs(pc["start_ms"] - gc["start_ms"]))
            end_errs.append(abs(pc["end_ms"] - gc["end_ms"]))
        else:
            edits += len(ref_n)

    tp = len(matched_gt)
    missed = len(gt_cues) - tp
    false_pos = len(pred_cues) - tp
    return {
        "gt_cues": len(gt_cues),
        "emitted_cues": len(pred_cues),
        "tp": tp,
        "missed_cues": missed,
        "false_pos": false_pos,
        "duplicate_cues": duplicates,
        "edits": edits,
        "chars": chars,
        "exact_lines": exact,
        "start_errs_ms": start_errs,
        "end_errs_ms": end_errs,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Run Chinese subtitle OCR benchmark with 1-to-1 scoring.")
    parser.add_argument("--models-dir", type=Path, required=True)
    parser.add_argument("--corpus-dir", type=Path, required=True)
    parser.add_argument("--out-json", type=Path, required=True)
    parser.add_argument("--strategies", nargs="+", default=["change_10fps_t6_5", "change_10fps_t2_0"])
    args = parser.parse_args()

    corpus = json.loads((args.corpus_dir / "corpus-gt.json").read_text("utf-8"))
    total_video_s = sum(v["duration_s"] for v in corpus)
    proc = psutil.Process()
    results = {}

    for name, det_k, rec_k in MODEL_SPECS:
        det_p = args.models_dir / det_k / "inference.onnx"
        rec_p = args.models_dir / rec_k / "inference.onnx"
        dict_p = ensure_dict_txt(args.models_dir / rec_k)
        fp_mb = round((det_p.stat().st_size + rec_p.stat().st_size) / 1048576, 2)
        engine = RapidOCR(
            det_model_path=str(det_p),
            rec_model_path=str(rec_p),
            rec_keys_path=str(dict_p),
            use_cls=False,
            intra_op_num_threads=8,
        )
        mres = {"footprint_mb": fp_mb, "strategies": {}}
        for strat in args.strategies:
            thr = 6.5 if strat.endswith("t6_5") else 2.0
            tot_e = tot_c = tot_ex = tot_tp = tot_gt = tot_em = tot_miss = tot_dup = 0
            tot_t = tot_calls = tot_frames = 0
            all_se: list[int] = []
            all_ee: list[int] = []
            for vid in corpus:
                mp4_p = args.corpus_dir / Path(vid["mp4"]).name
                cues, timing = run_strategy(engine, mp4_p, vid, strat, diff_threshold=thr)
                ev = evaluate_cues_one_to_one(vid["cues"], cues)
                tot_e += ev["edits"]; tot_c += ev["chars"]; tot_ex += ev["exact_lines"]
                tot_tp += ev["tp"]; tot_gt += ev["gt_cues"]; tot_em += ev["emitted_cues"]
                tot_miss += ev["missed_cues"]; tot_dup += ev["duplicate_cues"]
                tot_t += timing["total_s"]; tot_calls += timing["ocr_calls"]; tot_frames += timing["frames_decoded"]
                all_se.extend(ev["start_errs_ms"]); all_ee.extend(ev["end_errs_ms"])

            cer = round(100.0 * tot_e / max(1, tot_c), 2)
            prec = round(100.0 * tot_tp / max(1, tot_em), 1)
            rec = round(100.0 * tot_tp / max(1, tot_gt), 1)
            spm = round(tot_t / (total_video_s / 60.0), 2)
            ms_s = round(float(np.mean(all_se)), 1) if all_se else None
            ms_e = round(float(np.mean(all_ee)), 1) if all_ee else None
            p95 = round(float(np.percentile(all_se + all_ee, 95)), 1) if (all_se or all_ee) else None
            mres["strategies"][strat] = {
                "cer_pct": cer, "edits": tot_e, "chars": tot_c,
                "exact_lines": tot_ex, "gt_cues": tot_gt,
                "emitted_cues": tot_em, "tp": tot_tp,
                "precision_pct": prec, "recall_pct": rec,
                "missed_cues": tot_miss, "duplicate_cues": tot_dup,
                "mean_start_err_ms": ms_s, "mean_end_err_ms": ms_e, "p95_ts_err_ms": p95,
                "frames_decoded": tot_frames, "ocr_calls": tot_calls,
                "sec_per_min_video": spm,
            }
            print(
                f"[{name:14s} | {strat:17s}] CER={cer:5.2f}% ({tot_e:2d}/{tot_c}) "
                f"Exact={tot_ex:2d}/{tot_gt} TP={tot_tp} Emitted={tot_em} "
                f"P/R={prec:5.1f}/{rec:5.1f}% Miss={tot_miss} Dup={tot_dup} "
                f"TS={ms_s}/{ms_e}ms(p95={p95}) Calls={tot_calls}/{tot_frames} Speed={spm:5.2f}s/min"
            )
        mres["peak_ws_gb"] = round(proc.memory_info().peak_wset / 1e9, 3)
        results[name] = mres
        del engine
        gc.collect()

    args.out_json.write_text(json.dumps(results, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
