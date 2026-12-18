"""CPU vs Vulkan vs CUDA feasibility benchmark for VoxPocket TTS and whisper.cpp ASR.

Isolated experiment. Every binary runs with a PATH of only the Windows system folders, so it
must work from its own staged folder the way it would on a user's machine. Results are written to
build/gpu-bench/results/ (outside Git); docs/research/gpu-backends/ records the reviewed summary.

Usage (Python 3.11 with numpy, soundfile, psutil):
    python -I tools/benchmarks/gpu-backends/bench.py sizes
    python -I tools/benchmarks/gpu-backends/bench.py tts <variant> [...]      # cpu cuda vulkan vulkan-amd
    python -I tools/benchmarks/gpu-backends/bench.py asr <variant> [...]      # cpu cuda vulkan vulkan-amd cuda124
    python -I tools/benchmarks/gpu-backends/bench.py cancel <tts|asr> <variant>
    python -I tools/benchmarks/gpu-backends/bench.py fallback
    python -I tools/benchmarks/gpu-backends/bench.py contention <variant>
    python -I tools/benchmarks/gpu-backends/bench.py sustained <variant> [runs]
    python -I tools/benchmarks/gpu-backends/bench.py quality <variant> [...]  # spectral distance vs CPU

Private inputs (reference voices, FLEURS clips, models) are read from their existing local
locations and are never copied into the repository. Raw logs stay under build/.
"""

from __future__ import annotations

import json
import os
import re
import statistics
import subprocess
import sys
import threading
import time
import unicodedata
from pathlib import Path

import numpy as np
import psutil
import soundfile as sf

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[2]
BUILD = REPO / "build"
OUT = BUILD / "gpu-bench" / "results"
SYSTEM_PATH = ";".join(
    [os.path.join(os.environ.get("SystemRoot", r"C:\Windows"), p) for p in ("System32", "")]
)

STATE = Path(os.environ.get("LOCALAPPDATA", "")) / "app.kator.desktop" / "models"
TTS_MODEL = STATE / "voxpocket-v6.3" / "voxpocket-v6.3-Q8_0.gguf"
ASR_MODEL_DIR = STATE / "whisper-large-v3-turbo"
VOICES = Path(r"E:\Kator\models\voxpocket-khmer\benchmark-v1\private")
ASR_DATASETS = Path(r"E:\Kator\research\multilingual-asr\datasets")
FFMPEG = BUILD / "runtime-deps" / "win32-x64" / "tools" / "ffmpeg"


def voxpocket_root() -> Path:
    """The shipped CPU build from scripts/build-voxpocket-runtime.mjs (newest)."""
    roots = sorted((p.parent.parent for p in
                    (BUILD / "runtime-deps" / "win32-x64" / "tools" / "voxpocket").glob("0.2.0-*/cpu/voxcpm_tts.exe")),
                   key=lambda p: p.stat().st_mtime)
    if not roots:
        raise SystemExit("Run scripts/build-voxpocket-runtime.mjs first.")
    return roots[-1]


def tts_variant(name: str) -> tuple[Path, str, dict[str, str]]:
    """(binary, --backend value, extra env) for a TTS variant."""
    if name == "cpu":
        return voxpocket_root() / "cpu" / "voxcpm_tts.exe", "cpu", {}
    if name == "cuda":
        return BUILD / "gpu-bench" / "dist" / "voxcpm-cuda" / "voxcpm_tts.exe", "cuda", {}
    vk = BUILD / "gpu-bench" / "dist" / "voxcpm-vulkan" / "voxcpm_tts.exe"
    if name == "vulkan":
        return vk, "vulkan", {"GGML_VK_VISIBLE_DEVICES": nvidia_vk_index()}
    if name == "vulkan-amd":
        return vk, "vulkan", {"GGML_VK_VISIBLE_DEVICES": amd_vk_index()}
    raise SystemExit(f"unknown TTS variant {name}")


def asr_variant(name: str) -> tuple[Path, list[str], dict[str, str]]:
    """(binary, extra args, extra env) for an ASR variant."""
    dist = BUILD / "gpu-bench" / "dist"
    if name == "cpu":
        return dist / "whisper-cpu" / "whisper-cli.exe", [], {}
    if name == "cuda":
        return dist / "whisper-cuda" / "whisper-cli.exe", [], {}
    if name == "cuda124":
        return dist / "whisper-cuda124-official" / "whisper-cli.exe", [], {}
    if name == "vulkan":
        return dist / "whisper-vulkan" / "whisper-cli.exe", [], {"GGML_VK_VISIBLE_DEVICES": nvidia_vk_index()}
    if name == "vulkan-amd":
        return dist / "whisper-vulkan" / "whisper-cli.exe", [], {"GGML_VK_VISIBLE_DEVICES": amd_vk_index()}
    raise SystemExit(f"unknown ASR variant {name}")


_VK_DEVICES: list[str] | None = None


def vk_devices() -> list[str]:
    """Device names in ggml-vulkan's enumeration order, read from the Vulkan TTS build's log."""
    global _VK_DEVICES
    if _VK_DEVICES is None:
        exe = BUILD / "gpu-bench" / "dist" / "voxcpm-vulkan" / "voxcpm_tts.exe"
        out = subprocess.run(
            [str(exe), "--help"], capture_output=True, text=True, encoding="utf-8", errors="replace",
            env=clean_env({}), timeout=60,
        )
        text = out.stdout + out.stderr
        _VK_DEVICES = [m.group(2) for m in re.finditer(r"ggml_vulkan: (\d+) = ([^|(\n]+)", text)]
        if not _VK_DEVICES:
            # --help may exit before backend init; probe with vulkaninfo order instead.
            info = subprocess.run(["vulkaninfo", "--summary"], capture_output=True, text=True)
            _VK_DEVICES = re.findall(r"deviceName\s*=\s*(.+)", info.stdout)
    return _VK_DEVICES


def nvidia_vk_index() -> str:
    return str(next(i for i, d in enumerate(vk_devices()) if "NVIDIA" in d))


def amd_vk_index() -> str:
    return str(next(i for i, d in enumerate(vk_devices()) if "AMD" in d or "Radeon" in d))


def clean_env(extra: dict[str, str]) -> dict[str, str]:
    env = {
        "SystemRoot": os.environ.get("SystemRoot", r"C:\Windows"),
        "PATH": SYSTEM_PATH,
        "TEMP": os.environ.get("TEMP", ""),
        "TMP": os.environ.get("TMP", ""),
    }
    env.update(extra)
    return env


def nvidia_mem_mb() -> int | None:
    try:
        out = subprocess.check_output(
            ["nvidia-smi", "--query-gpu=memory.used", "--format=csv,noheader,nounits"], text=True, timeout=3
        )
        return int(out.splitlines()[0].strip())
    except Exception:
        return None


def nvidia_state() -> dict[str, object]:
    try:
        out = subprocess.check_output(
            ["nvidia-smi", "--query-gpu=temperature.gpu,clocks.sm,power.draw,memory.used", "--format=csv,noheader,nounits"],
            text=True, timeout=3,
        )
        t, c, p, m = [x.strip() for x in out.splitlines()[0].split(",")]
        return {"temp_c": float(t), "sm_clock_mhz": float(c), "power_w": float(p), "mem_mb": float(m)}
    except Exception:
        return {}


class Monitor:
    """Samples a process's peak working set and the NVIDIA device's memory while it runs."""

    def __init__(self, proc: subprocess.Popen, interval: float = 0.1) -> None:
        self.proc = proc
        self.peak_ws = 0
        self.vram_base = nvidia_mem_mb()
        self.vram_peak = self.vram_base
        self._stop = False
        self._thread = threading.Thread(target=self._run, daemon=True)
        self._thread.start()

    def _run(self) -> None:
        try:
            p = psutil.Process(self.proc.pid)
        except psutil.NoSuchProcess:
            return
        while not self._stop and self.proc.poll() is None:
            try:
                self.peak_ws = max(self.peak_ws, p.memory_info().peak_wset)
            except psutil.Error:
                pass
            mem = nvidia_mem_mb()
            if mem is not None and self.vram_peak is not None:
                self.vram_peak = max(self.vram_peak, mem)
            time.sleep(0.1)

    def stop(self) -> dict[str, object]:
        self._stop = True
        self._thread.join(timeout=5)
        return {
            "peak_ws_mb": round(self.peak_ws / 1048576, 1),
            "nvidia_vram_delta_mb": (self.vram_peak - self.vram_base)
            if self.vram_peak is not None and self.vram_base is not None
            else None,
        }


def run_timed(args: list[str], env: dict[str, str], log_path: Path, markers: dict[str, str],
              kill_after: float | None = None, timeout: float = 1800) -> dict[str, object]:
    """Runs a binary, timestamping each output line with the harness's own clock.

    The binaries' internal phase timers are not trusted: on CPU, voxcpm_tts reported a phase total
    larger than the process's whole wall time. `markers` maps a name to a regex; the result records
    the harness time at which each first matched.
    """
    seen: dict[str, float] = {}
    t0 = time.perf_counter()
    proc = subprocess.Popen(args, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, env=env,
                            creationflags=subprocess.CREATE_NO_WINDOW)
    mon = Monitor(proc)
    compiled = {k: re.compile(v) for k, v in markers.items()}

    def pump() -> None:
        with log_path.open("w", encoding="utf-8") as log:
            for raw in proc.stdout:
                now = time.perf_counter() - t0
                line = raw.decode("utf-8", "replace")
                log.write(f"{now:9.3f} {line}")
                for key, rx in compiled.items():
                    if key not in seen and rx.search(line):
                        seen[key] = now

    reader = threading.Thread(target=pump, daemon=True)
    reader.start()
    killed = False
    try:
        proc.wait(timeout=kill_after if kill_after else timeout)
    except subprocess.TimeoutExpired:
        proc.kill()
        proc.wait()
        killed = True
    wall = time.perf_counter() - t0
    reader.join(timeout=10)
    stats = mon.stop()
    return {"exit": proc.returncode, "killed": killed, "wall_s": round(wall, 3), "marks": seen,
            "vram_base_mb": mon.vram_base, **stats}


def gpu_release(base: int | None, limit_s: float = 10.0) -> dict[str, object]:
    """Seconds until NVIDIA device memory returns to within 64 MB of the pre-run baseline."""
    if base is None:
        return {"released": None}
    start = time.perf_counter()
    while time.perf_counter() - start < limit_s:
        mem = nvidia_mem_mb()
        if mem is not None and mem <= base + 64:
            return {"released": True, "release_s": round(time.perf_counter() - start, 2)}
        time.sleep(0.2)
    return {"released": False, "residual_mb": (nvidia_mem_mb() or 0) - base}


# ---------------------------------------------------------------- TTS


def cues() -> list[tuple[str, str, str]]:
    rows = []
    for line in (REPO / "tools" / "benchmarks" / "voxpocket" / "cues.txt").read_text("utf8").splitlines():
        parts = line.split("|")
        rows.append((parts[0], parts[1], parts[-1]))
    return rows


def tts_once(variant: str, cue: tuple[str, str, str], out_wav: Path, env_extra: dict[str, str] | None = None,
             kill_after: float | None = None) -> dict[str, object]:
    exe, backend, env = tts_variant(variant)
    env = {**env, **(env_extra or {})}
    cue_id, voice, text = cue
    ref_text = (VOICES / f"{voice}.txt").read_text("utf8").strip()
    args = [
        str(exe), "--model-path", str(TTS_MODEL), "--backend", backend, "--threads", "8",
        "--inference-timesteps", "5", "--cfg-value", "2.0",
        "--prompt-audio", str(VOICES / f"{voice}.wav"), "--prompt-text", ref_text,
        "--text", text, "--output", str(out_wav),
    ]
    out_wav.unlink(missing_ok=True)
    log_path = out_wav.with_suffix(".log")
    run = run_timed(args, clean_env(env), log_path,
                    {"ready": r"Encoding prompt audio", "saved": r"Saved audio to"},
                    kill_after=kill_after, timeout=900)
    text_log = log_path.read_text("utf-8", errors="replace")
    audio = re.search(r"Saved audio to .*\(([\d.]+)s\)", text_log)
    used = re.search(r"Using backend: (.+)", text_log)
    marks = run.pop("marks")
    ready, saved = marks.get("ready"), marks.get("saved")
    return {
        "cue": cue_id,
        **run,
        # Process start to model loaded: backend init and GGUF load.
        "startup_s": round(ready, 3) if ready is not None else None,
        # Prompt encode, prefill, decode loop and waveform decode, timed by the harness.
        "gen_s": round(saved - ready, 3) if ready is not None and saved is not None else None,
        "audio_s": float(audio.group(1)) if audio else None,
        "backend_used": used.group(1).strip() if used else None,
    }


def bench_tts(variant: str) -> dict[str, object]:
    out_dir = OUT / "tts" / variant
    out_dir.mkdir(parents=True, exist_ok=True)
    rows = []
    for cue in cues():
        row = tts_once(variant, cue, out_dir / f"{cue[0]}.wav")
        rows.append(row)
        print(f"[tts {variant}] {row['cue']}: exit={row['exit']} wall={row['wall_s']}s gen={row['gen_s']}s "
              f"audio={row['audio_s']}s ws={row['peak_ws_mb']}MB vram+={row['nvidia_vram_delta_mb']}MB", flush=True)
        if row["exit"] != 0:
            raise SystemExit(f"{variant} failed on cue {row['cue']}; see {out_dir / (row['cue'] + '.log')}")
    warm = [r for r in rows if r["cue"] != "01"]
    result = {
        "variant": variant,
        "backend_used": rows[0]["backend_used"],
        "cold_startup_s": rows[0]["startup_s"],
        "cold_wall_s": rows[0]["wall_s"],
        "median_startup_s": statistics.median(r["startup_s"] for r in warm),
        "warm_rtf": round(sum(r["gen_s"] for r in warm) / sum(r["audio_s"] for r in warm), 4),
        "end_to_end_rtf": round(sum(r["wall_s"] for r in warm) / sum(r["audio_s"] for r in warm), 4),
        "peak_ws_mb": max(r["peak_ws_mb"] for r in rows),
        "peak_nvidia_vram_delta_mb": max((r["nvidia_vram_delta_mb"] or 0) for r in rows)
        if rows[0]["nvidia_vram_delta_mb"] is not None else None,
        "rows": rows,
    }
    result["gpu_release_after_exit"] = gpu_release(rows[-1]["vram_base_mb"])
    (out_dir / "metrics.json").write_text(json.dumps(result, indent=2), "utf8")
    print(f"[tts {variant}] warmRTF={result['warm_rtf']} e2eRTF={result['end_to_end_rtf']} "
          f"cold={result['cold_startup_s']}s peakWS={result['peak_ws_mb']}MB vram+={result['peak_nvidia_vram_delta_mb']}MB")
    return result


# ---------------------------------------------------------------- ASR (matched 25x3 corpus)
# Scoring functions follow the multilingual ASR research harness (bench_whisper_cuda.py).


def norm_cjk(s: str, strip_parens: bool = False) -> str:
    if strip_parens:
        s = re.sub(r"[（(][^）)]*[）)]", "", s)
    s = unicodedata.normalize("NFC", s).casefold()
    return "".join(ch for ch in s if unicodedata.category(ch)[0] in ("L", "M", "N"))


def norm_en_words(s: str) -> list[str]:
    s = unicodedata.normalize("NFC", s).casefold()
    s = re.sub(r"[^a-z0-9'\s]", " ", s)
    return [w for w in s.split() if w]


def levenshtein(a, b) -> int:
    if len(a) < len(b):
        a, b = b, a
    prev = list(range(len(b) + 1))
    for ca in a:
        curr = [prev[0] + 1]
        for j, cb in enumerate(b, 1):
            curr.append(min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + (ca != cb)))
        prev = curr
    return prev[-1]


def asr_model() -> Path:
    found = sorted(ASR_MODEL_DIR.glob("*.bin"))
    if not found:
        raise SystemExit(f"No whisper model in {ASR_MODEL_DIR}")
    return found[0]


def asr_run(variant: str, lang: str, kill_after: float | None = None, env_extra: dict[str, str] | None = None):
    exe, extra, env = asr_variant(variant)
    env = {**env, **(env_extra or {})}
    items = json.loads((ASR_DATASETS / lang / "manifest.json").read_text("utf-8"))
    out_dir = OUT / "asr" / variant / lang
    out_dir.mkdir(parents=True, exist_ok=True)
    # As in the research harness: one process per language, whisper-cli writes <input>.json
    # beside each input; bench_asr reads and deletes them.
    for it in items:
        Path(it["wav"] + ".json").unlink(missing_ok=True)
    args = [str(exe), "-m", str(asr_model()), "-l", lang, "-t", "8", "-oj", *extra, *[it["wav"] for it in items]]
    log_path = out_dir / "run.log"
    run = run_timed(args, clean_env(env), log_path, {"ready": r"main: processing"},
                    kill_after=kill_after, timeout=1800)
    stats = {"peak_ws_mb": run["peak_ws_mb"], "nvidia_vram_delta_mb": run["nvidia_vram_delta_mb"],
             "startup_s": run["marks"].get("ready")}
    return items, run["exit"], run["killed"], run["wall_s"], stats, run["vram_base_mb"], log_path


def bench_asr(variant: str) -> dict[str, object]:
    result: dict[str, object] = {"variant": variant, "model": asr_model().name, "languages": {}}
    peak_ws = 0.0
    peak_vram = None
    for lang in ("zh", "ko", "en"):
        items, code, _, wall, stats, base, log_path = asr_run(variant, lang)
        if code != 0:
            raise SystemExit(f"whisper {variant} {lang} failed ({code}); see {log_path}")
        log = log_path.read_text("utf-8", errors="replace")
        startup = stats["startup_s"]
        used = re.findall(r"(ggml_vulkan: \d+ = [^\n]+|Device \d+: [^\n]+|using \w+ backend|no GPU found)", log)
        edits = denom = ng_e = ng_d = 0
        for it in items:
            jp = Path(it["wav"] + ".json")
            segs = json.loads(jp.read_text("utf-8")).get("transcription", [])
            jp.unlink(missing_ok=True)
            hyp = " ".join(s.get("text", "").strip() for s in segs).strip()
            if lang == "en":
                r, h = norm_en_words(it["raw_text"]), norm_en_words(hyp)
            else:
                r, h = norm_cjk(it["raw_text"]), norm_cjk(hyp)
                if lang == "zh":
                    rn, hn = norm_cjk(it["raw_text"], True), norm_cjk(hyp, True)
                    ng_e += levenshtein(rn, hn)
                    ng_d += len(rn)
            edits += levenshtein(r, h)
            denom += len(r)
        audio = sum(it["duration_s"] for it in items)
        entry = {
            "clips": len(items),
            "audio_s": round(audio, 2),
            "wall_s": round(wall, 3),
            "rtf": round(wall / audio, 4),
            # Process start to first file processing: backend init and model load (harness clock).
            "startup_s": round(startup, 3) if startup is not None else None,
            "rtf_excluding_startup": round((wall - startup) / audio, 4) if startup is not None else None,
            ("wer_pct" if lang == "en" else "cer_pct"): round(100 * edits / max(1, denom), 2),
            "edits": edits,
            "denom": denom,
            "backend_lines": sorted(set(used))[:4],
        }
        if lang == "zh":
            entry["no_gloss_cer_pct"] = round(100 * ng_e / max(1, ng_d), 2)
        result["languages"][lang] = entry
        peak_ws = max(peak_ws, stats["peak_ws_mb"])
        if stats["nvidia_vram_delta_mb"] is not None:
            peak_vram = max(peak_vram or 0, stats["nvidia_vram_delta_mb"])
        result["gpu_release_after_exit"] = gpu_release(base)
        print(f"[asr {variant}] {lang}: wall={entry['wall_s']}s rtf={entry['rtf']} startup={entry['startup_s']}s "
              f"err={entry.get('cer_pct', entry.get('wer_pct'))}%", flush=True)
    result["peak_ws_mb"] = peak_ws
    result["peak_nvidia_vram_delta_mb"] = peak_vram
    out = OUT / "asr" / variant / "metrics.json"
    out.write_text(json.dumps(result, ensure_ascii=False, indent=2), "utf8")
    return result


# ---------------------------------------------------------------- sizes


def dir_size(path: Path) -> int:
    return sum(p.stat().st_size for p in path.rglob("*") if p.is_file())


def zip_size(path: Path, name: str) -> int:
    archive = OUT / "sizes" / f"{name}.zip"
    archive.parent.mkdir(parents=True, exist_ok=True)
    archive.unlink(missing_ok=True)
    subprocess.run(["tar", "-a", "-c", "-f", str(archive), "-C", str(path), "."], check=True)
    return archive.stat().st_size


def sizes() -> dict[str, object]:
    vox = voxpocket_root()
    dist = BUILD / "gpu-bench" / "dist"
    targets = {
        "tts-cpu": vox / "cpu",
        "tts-cuda": dist / "voxcpm-cuda",
        "tts-vulkan": dist / "voxcpm-vulkan",
        "asr-cpu": dist / "whisper-cpu",
        "asr-vulkan": dist / "whisper-vulkan",
        "asr-cuda13": dist / "whisper-cuda",
        "asr-cuda124-official": dist / "whisper-cuda124-official",
    }
    result = {}
    for name, path in targets.items():
        result[name] = {
            "files": sorted(p.name for p in path.iterdir() if p.is_file() and p.name != ".kator-tool.json"),
            "installed_bytes": dir_size(path),
            "compressed_zip_bytes": zip_size(path, name),
        }
        print(f"[size] {name}: installed={result[name]['installed_bytes']/1048576:.1f}MB "
              f"zip={result[name]['compressed_zip_bytes']/1048576:.1f}MB")
    (OUT / "sizes.json").write_text(json.dumps(result, indent=2), "utf8")
    return result


# ---------------------------------------------------------------- robustness


def cancel(kind: str, variant: str) -> dict[str, object]:
    """Kill mid-run (as Kator's cancel does after its grace period), check GPU release, then rerun."""
    out_dir = OUT / "cancel" / f"{kind}-{variant}"
    out_dir.mkdir(parents=True, exist_ok=True)
    long_cue = max(cues(), key=lambda c: len(c[2]))
    if kind == "tts":
        killed = tts_once(variant, long_cue, out_dir / "killed.wav", kill_after=4.0)
        base = killed["vram_base_mb"]
        release = gpu_release(base)
        rerun = tts_once(variant, long_cue, out_dir / "rerun.wav")
        ok = rerun["exit"] == 0 and (out_dir / "rerun.wav").exists()
    else:
        _, code, was_killed, _, _, base, _ = asr_run(variant, "en", kill_after=4.0)
        killed = {"exit": code, "killed": was_killed}
        release = gpu_release(base)
        _, code2, _, _, _, _, _ = asr_run(variant, "en")
        ok = code2 == 0
    result = {"kind": kind, "variant": variant, "killed": killed.get("killed"), "gpu_release": release,
              "rerun_ok": ok}
    (out_dir / "result.json").write_text(json.dumps(result, indent=2, default=str), "utf8")
    print(f"[cancel {kind} {variant}] {result}")
    return result


def fallback() -> dict[str, object]:
    """What each GPU build does when its GPU API has no usable device."""
    cue = cues()[0]
    out_dir = OUT / "fallback"
    out_dir.mkdir(parents=True, exist_ok=True)
    cases = {
        # The Vulkan loader ignores every installed driver: same as a PC with no Vulkan driver.
        "tts-vulkan-no-driver-backend-vulkan": ("tts", "vulkan", {"VK_LOADER_DRIVERS_DISABLE": "*"}, "vulkan"),
        "tts-vulkan-no-driver-backend-auto": ("tts", "vulkan", {"VK_LOADER_DRIVERS_DISABLE": "*"}, "auto"),
        "tts-cuda-no-device-backend-auto": ("tts", "cuda", {"CUDA_VISIBLE_DEVICES": "-1"}, "auto"),
        "asr-vulkan-no-driver": ("asr", "vulkan", {"VK_LOADER_DRIVERS_DISABLE": "*"}, None),
        "asr-cuda-no-device": ("asr", "cuda", {"CUDA_VISIBLE_DEVICES": "-1"}, None),
    }
    result = {}
    for name, (kind, variant, env, backend) in cases.items():
        if kind == "tts":
            exe, _, base_env = tts_variant(variant)
            env = {k: v for k, v in {**base_env, **env}.items() if k != "GGML_VK_VISIBLE_DEVICES"}
            ref_text = (VOICES / f"{cue[1]}.txt").read_text("utf8").strip()
            wav = out_dir / f"{name}.wav"
            wav.unlink(missing_ok=True)
            p = subprocess.run(
                [str(exe), "--model-path", str(TTS_MODEL), "--backend", backend, "--threads", "8",
                 "--inference-timesteps", "5", "--cfg-value", "2.0", "--prompt-audio", str(VOICES / f"{cue[1]}.wav"),
                 "--prompt-text", ref_text, "--text", cue[2], "--output", str(wav)],
                capture_output=True, text=True, encoding="utf-8", errors="replace", env=clean_env(env), timeout=900,
            )
            log = p.stdout + p.stderr
            used = re.search(r"Using backend: (.+)", log)
            result[name] = {"exit": p.returncode, "wav": wav.exists(), "backend_used": used.group(1) if used else None,
                            "tail": log.strip().splitlines()[-3:]}
        else:
            exe, _, _ = asr_variant(variant)
            items = json.loads((ASR_DATASETS / "en" / "manifest.json").read_text("utf-8"))[:1]
            Path(items[0]["wav"] + ".json").unlink(missing_ok=True)
            p = subprocess.run([str(exe), "-m", str(asr_model()), "-l", "en", "-t", "8", "-oj", items[0]["wav"]],
                               capture_output=True, text=True, encoding="utf-8", errors="replace",
                               env=clean_env(env), timeout=900)
            jp = Path(items[0]["wav"] + ".json")
            ok = jp.exists()
            jp.unlink(missing_ok=True)
            log = p.stdout + p.stderr
            result[name] = {"exit": p.returncode, "transcript": ok,
                            "gpu_lines": re.findall(r"(no GPU found|ggml_vulkan[^\n]*|CUDA[^\n]*|using [^\n]*backend[^\n]*)", log)[:4],
                            "tail": log.strip().splitlines()[-3:]}
        print(f"[fallback] {name}: {result[name]}", flush=True)
    (out_dir / "result.json").write_text(json.dumps(result, ensure_ascii=False, indent=2), "utf8")
    return result


def contention(variant: str) -> dict[str, object]:
    """TTS cues 02-06 while an export-style x264 encode and a hardware video decode run."""
    ffmpeg = next(FFMPEG.rglob("ffmpeg.exe"))
    out_dir = OUT / "contention" / variant
    out_dir.mkdir(parents=True, exist_ok=True)
    encode = subprocess.Popen(
        [str(ffmpeg), "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=size=1920x1080:rate=30",
         "-t", "3600", "-c:v", "libx264", "-preset", "medium", "-f", "null", "-"],
        env=clean_env({}), creationflags=subprocess.CREATE_NO_WINDOW,
    )
    decode = subprocess.Popen(
        [str(ffmpeg), "-hide_banner", "-loglevel", "error", "-hwaccel", "d3d11va", "-re", "-stream_loop", "-1",
         "-f", "lavfi", "-i", "testsrc2=size=1920x1080:rate=30", "-t", "3600", "-f", "null", "-"],
        env=clean_env({}), creationflags=subprocess.CREATE_NO_WINDOW,
    )
    try:
        time.sleep(3)
        rows = [tts_once(variant, c, out_dir / f"{c[0]}.wav") for c in cues()[1:6]]
    finally:
        encode.kill()
        decode.kill()
    ok = all(r["exit"] == 0 for r in rows)
    rtf = sum(r["gen_s"] for r in rows if r["gen_s"]) / sum(r["audio_s"] for r in rows if r["audio_s"])
    result = {"variant": variant, "all_ok": ok, "warm_rtf_under_load": round(rtf, 4),
              "end_to_end_rtf_under_load": round(sum(r["wall_s"] for r in rows) / sum(r["audio_s"] for r in rows if r["audio_s"]), 4),
              "rows": rows}
    (out_dir / "result.json").write_text(json.dumps(result, indent=2), "utf8")
    print(f"[contention {variant}] ok={ok} warmRTF={result['warm_rtf_under_load']}")
    return result


def sustained(variant: str, runs: int = 25) -> dict[str, object]:
    out_dir = OUT / "sustained" / variant
    out_dir.mkdir(parents=True, exist_ok=True)
    cue = max(cues(), key=lambda c: len(c[2]))
    start = nvidia_state()
    rows = []
    for i in range(runs):
        r = tts_once(variant, cue, out_dir / f"run-{i:02d}.wav")
        r["gpu"] = nvidia_state()
        rows.append(r)
        print(f"[sustained {variant}] {i + 1}/{runs} exit={r['exit']} gen={r['gen_s']}s gpu={r['gpu']}", flush=True)
    for p in out_dir.glob("run-*.wav"):
        if p.name != "run-00.wav":
            p.unlink()
    gens = [r["gen_s"] for r in rows if r["gen_s"]]
    result = {"variant": variant, "runs": runs, "succeeded": sum(1 for r in rows if r["exit"] == 0),
              "gen_s_min": min(gens), "gen_s_median": statistics.median(gens), "gen_s_max": max(gens),
              "gpu_start": start, "gpu_end": rows[-1]["gpu"], "release_after": gpu_release(rows[-1]["vram_base_mb"]),
              "rows": rows}
    (out_dir / "result.json").write_text(json.dumps(result, indent=2), "utf8")
    print(f"[sustained {variant}] {result['succeeded']}/{runs} ok, gen median {result['gen_s_median']}s "
          f"(min {result['gen_s_min']}, max {result['gen_s_max']})")
    return result


def log_mel(x: np.ndarray, sr: int) -> np.ndarray:
    n_fft, hop, n_mels = 2048, 512, 80
    window = np.hanning(n_fft)
    frames = [x[i:i + n_fft] * window for i in range(0, max(1, len(x) - n_fft), hop)]
    spec = np.abs(np.fft.rfft(np.array(frames), axis=1)) ** 2
    freqs = np.linspace(0, sr / 2, spec.shape[1])
    mel = lambda f: 2595 * np.log10(1 + f / 700)
    edges = np.linspace(mel(0), mel(sr / 2), n_mels + 2)
    hz = 700 * (10 ** (edges / 2595) - 1)
    fb = np.zeros((n_mels, len(freqs)))
    for m in range(n_mels):
        lo, ce, hi = hz[m], hz[m + 1], hz[m + 2]
        fb[m] = np.clip(np.minimum((freqs - lo) / (ce - lo), (hi - freqs) / (hi - ce)), 0, None)
    return np.log10(spec @ fb.T + 1e-10)


def quality(variant: str) -> dict[str, object]:
    """Duration ratio and log-mel distance of each cue against the CPU reference output."""
    ref_dir, cand_dir = OUT / "tts" / "cpu", OUT / "tts" / variant
    rows = []
    for cue in cues():
        a, sra = sf.read(ref_dir / f"{cue[0]}.wav")
        b, srb = sf.read(cand_dir / f"{cue[0]}.wav")
        ma, mb = log_mel(a, sra), log_mel(b, srb)
        n = min(len(ma), len(mb))
        rows.append({
            "cue": cue[0],
            "duration_ratio": round(len(b) / srb / (len(a) / sra), 4),
            "log_mel_l1_aligned_prefix": round(float(np.mean(np.abs(ma[:n] - mb[:n]))), 4),
            "identical_samples": bool(len(a) == len(b) and np.array_equal(a, b)),
        })
    result = {"variant": variant, "reference": "cpu", "rows": rows}
    (OUT / "tts" / variant / "quality-vs-cpu.json").write_text(json.dumps(result, indent=2), "utf8")
    for r in rows:
        print(f"[quality {variant}] {r}")
    return result


if __name__ == "__main__":
    OUT.mkdir(parents=True, exist_ok=True)
    cmd, *rest = sys.argv[1:]
    if cmd == "sizes":
        sizes()
    elif cmd == "tts":
        for v in rest:
            bench_tts(v)
    elif cmd == "asr":
        for v in rest:
            bench_asr(v)
    elif cmd == "cancel":
        cancel(rest[0], rest[1])
    elif cmd == "fallback":
        fallback()
    elif cmd == "contention":
        contention(rest[0])
    elif cmd == "sustained":
        sustained(rest[0], int(rest[1]) if len(rest) > 1 else 25)
    elif cmd == "quality":
        for v in rest:
            quality(v)
    else:
        raise SystemExit(__doc__)
