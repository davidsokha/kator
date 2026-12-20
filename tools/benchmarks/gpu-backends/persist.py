"""Persistent VoxPocket voice worker benchmark (isolated experiment, not production code).

Measures VoxCPM.cpp's `voxcpm-server` kept running with the model loaded and each reference voice's
conditioning cached, against the per-line `voxcpm_tts` process the app runs today. Same model
(VoxPocket v6.3 Q8_0), 5 inference steps, CFG 2.0, fixed seed (windows.patch), 8 threads, no retries.

Conditioning modes:
- `prompt`: prompt-audio + transcript continuation, the same conditioning the per-line CLI uses.
- `ref`: reference-only conditioning (server-ref.patch, the research's voxcpm-server-ref approach).

Usage (Python 3.11 with numpy, soundfile, psutil):
    python -I tools/benchmarks/gpu-backends/persist.py pass <variant> <mode>        # 12 cues, timing + CER inputs
    python -I tools/benchmarks/gpu-backends/persist.py sequence <variant> [n]        # n requests (default 100)
    python -I tools/benchmarks/gpu-backends/persist.py cold <variant>                # cold start, shader cache split
    python -I tools/benchmarks/gpu-backends/persist.py cancel <variant>              # kill mid-request, recover
variants: cpu cuda vulkan

The voice store lives in a per-run temporary folder under build/ and is deleted at the end of each
run, so no reference conditioning outlives the run. The server binds 127.0.0.1 with a random bearer
token. Private voices and models are read in place and never copied into the repository.
"""

from __future__ import annotations

import json
import os
import secrets
import shutil
import socket
import statistics
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
import uuid
from pathlib import Path

import numpy as np
import psutil
import soundfile as sf

sys.path.insert(0, str(Path(__file__).resolve().parent))
import bench  # noqa: E402

OUT = bench.OUT / "persist"
DIST = bench.BUILD / "gpu-bench" / "dist"
MODEL_NAME = "voxpocket-v6.3-q8"
THREADS = "8"
STEPS = "5"
VOICE_NAMES = ["man-1", "woman-1", "woman-2"]


def variant(name: str) -> tuple[Path, str, dict[str, str]]:
    if name == "cpu":
        return DIST / "server-cpu" / "voxcpm-server.exe", "cpu", {}
    if name == "cuda":
        return DIST / "server-cuda" / "voxcpm-server.exe", "cuda", {}
    if name == "vulkan":
        return DIST / "server-vulkan" / "voxcpm-server.exe", "vulkan", {"GGML_VK_VISIBLE_DEVICES": bench.nvidia_vk_index()}
    raise SystemExit(f"unknown variant {name}")


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def wav_seconds(data: bytes) -> float:
    import io

    info = sf.info(io.BytesIO(data))
    return info.frames / info.samplerate


class Server:
    """One voxcpm-server process with harness-clock timing, memory sampling and a temp voice store."""

    def __init__(self, name: str, run_dir: Path, env_extra: dict[str, str] | None = None) -> None:
        exe, backend, env = variant(name)
        self.name = name
        self.run_dir = run_dir
        self.voice_dir = run_dir / f"voices-{uuid.uuid4().hex[:8]}"
        self.voice_dir.mkdir(parents=True)
        self.port = free_port()
        self.token = secrets.token_hex(16)
        self.log_path = run_dir / f"server-{self.port}.log"
        args = [
            str(exe), "--host", "127.0.0.1", "--port", str(self.port), "--model-path", str(bench.TTS_MODEL),
            "--model-name", MODEL_NAME, "--voice-dir", str(self.voice_dir), "--backend", backend,
            "--threads", THREADS, "--api-key", self.token, "--inference-timesteps", STEPS, "--max-attempts", "1",
            # The stock server caps decoding at 32-128 frames (about 5-20 s of audio) unless told
            # otherwise; 2000 makes its budget equal the CLI's natural limit (min(tokens*6+10, 2000)).
            "--max-decode-steps", "2000",
        ]
        self.vram_base = bench.nvidia_mem_mb()
        self.t0 = time.perf_counter()
        self.proc = subprocess.Popen(args, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                     env=bench.clean_env({**env, **(env_extra or {})}),
                                     creationflags=subprocess.CREATE_NO_WINDOW)
        self.listening_s: float | None = None
        self.backend_line: str | None = None
        self._log = self.log_path.open("w", encoding="utf-8")
        self._reader = threading.Thread(target=self._pump, daemon=True)
        self._reader.start()
        self.peak_ws = 0
        self.vram_peak = self.vram_base
        self._stop = False
        self._sampler = threading.Thread(target=self._sample, daemon=True)
        self._sampler.start()

    def _pump(self) -> None:
        for raw in self.proc.stdout:
            now = time.perf_counter() - self.t0
            line = raw.decode("utf-8", "replace")
            self._log.write(f"{now:9.3f} {line}")
            if self.listening_s is None and "Listening on" in line:
                self.listening_s = now
            if self.backend_line is None and ("backend" in line.lower() and ("using" in line.lower() or "selected" in line.lower())):
                self.backend_line = line.strip()
        self._log.close()

    def _sample(self) -> None:
        try:
            p = psutil.Process(self.proc.pid)
        except psutil.NoSuchProcess:
            return
        while not self._stop and self.proc.poll() is None:
            try:
                self.peak_ws = max(self.peak_ws, p.memory_info().peak_wset)
            except psutil.Error:
                pass
            mem = bench.nvidia_mem_mb()
            if mem is not None and self.vram_peak is not None:
                self.vram_peak = max(self.vram_peak, mem)
            time.sleep(0.1)

    def memory_now(self) -> dict[str, object]:
        try:
            ws = psutil.Process(self.proc.pid).memory_info().rss
        except psutil.Error:
            ws = 0
        mem = bench.nvidia_mem_mb()
        return {
            "ws_mb": round(ws / 1048576, 1),
            "vram_held_mb": (mem - self.vram_base) if mem is not None and self.vram_base is not None else None,
        }

    def wait_ready(self, timeout: float = 600) -> float:
        deadline = time.perf_counter() + timeout
        while time.perf_counter() < deadline:
            if self.proc.poll() is not None:
                raise RuntimeError(f"server exited {self.proc.returncode}; see {self.log_path}")
            try:
                with urllib.request.urlopen(f"http://127.0.0.1:{self.port}/healthz", timeout=2) as r:
                    if r.status == 200:
                        return time.perf_counter() - self.t0
            except (urllib.error.URLError, ConnectionError, TimeoutError):
                pass
            time.sleep(0.05)
        raise RuntimeError("server did not become ready")

    def _request(self, path: str, data: bytes, content_type: str, timeout: float = 900) -> tuple[int, bytes, float]:
        req = urllib.request.Request(f"http://127.0.0.1:{self.port}{path}", data=data, method="POST",
                                     headers={"Authorization": f"Bearer {self.token}", "Content-Type": content_type})
        t = time.perf_counter()
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                body, status = r.read(), r.status
        except urllib.error.HTTPError as e:
            body, status = e.read(), e.code
        return status, body, time.perf_counter() - t

    def add_voice(self, voice_id: str, voice: str, mode: str) -> dict[str, object]:
        boundary = uuid.uuid4().hex
        parts = [("id", voice_id.encode())]
        if mode == "prompt":
            parts.append(("text", (bench.VOICES / f"{voice}.txt").read_text("utf8").strip().encode("utf8")))
        body = b""
        for key, value in parts:
            body += f'--{boundary}\r\nContent-Disposition: form-data; name="{key}"\r\n\r\n'.encode() + value + b"\r\n"
        audio = (bench.VOICES / f"{voice}.wav").read_bytes()
        body += (f'--{boundary}\r\nContent-Disposition: form-data; name="audio"; filename="{voice}.wav"\r\n'
                 "Content-Type: audio/wav\r\n\r\n").encode() + audio + b"\r\n" + f"--{boundary}--\r\n".encode()
        status, resp, secs = self._request("/v1/voices", body, f"multipart/form-data; boundary={boundary}")
        if status != 201:
            raise RuntimeError(f"voice {voice_id}: HTTP {status} {resp[:300]!r}")
        return {"voice_id": voice_id, "encode_s": round(secs, 3)}

    def speak(self, voice_id: str, text: str, out_wav: Path) -> dict[str, object]:
        body = json.dumps({"model": MODEL_NAME, "input": text, "voice": voice_id, "response_format": "wav",
                           "max-attempts": 1}).encode("utf8")
        status, resp, secs = self._request("/v1/audio/speech", body, "application/json")
        row: dict[str, object] = {"status": status, "request_s": round(secs, 3)}
        if status != 200:
            row["error"] = resp[:300].decode("utf8", "replace")
            return row
        out_wav.write_bytes(resp)
        audio = wav_seconds(resp)
        samples, _ = sf.read(out_wav, dtype="float32")
        row.update(audio_s=round(audio, 3), rtf=round(secs / audio, 4) if audio else None,
                   finite=bool(np.isfinite(samples).all()), peak=round(float(np.abs(samples).max()), 4))
        return row

    def stop(self) -> dict[str, object]:
        """Graceful-as-possible shutdown (the server has no shutdown endpoint), then release checks."""
        self._stop = True
        t = time.perf_counter()
        if self.proc.poll() is None:
            self.proc.terminate()
        try:
            self.proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            self.proc.kill()
            self.proc.wait()
        exit_s = time.perf_counter() - t
        self._reader.join(timeout=5)
        self._sampler.join(timeout=5)
        release = bench.gpu_release(self.vram_base)
        shutil.rmtree(self.voice_dir, ignore_errors=True)
        return {"exit_code": self.proc.returncode, "exit_s": round(exit_s, 3), **release,
                "voice_store_deleted": not self.voice_dir.exists(),
                "peak_ws_mb": round(self.peak_ws / 1048576, 1),
                "peak_nvidia_vram_delta_mb": (self.vram_peak - self.vram_base)
                if self.vram_peak is not None and self.vram_base is not None else None}


def orphans() -> list[int]:
    return [p.pid for p in psutil.process_iter(["name"]) if (p.info["name"] or "").lower() == "voxcpm-server.exe"]


def bucket(audio_s: float) -> str:
    return "short" if audio_s < 5 else "medium" if audio_s < 12 else "long"


def summarize(rows: list[dict[str, object]]) -> dict[str, object]:
    ok = [r for r in rows if r.get("status") == 200 and r.get("audio_s")]
    out: dict[str, object] = {"n": len(rows), "ok": len(ok)}

    def stats(sel: list[dict[str, object]]) -> dict[str, object]:
        if not sel:
            return {"n": 0}
        rtfs = sorted(float(r["rtf"]) for r in sel)
        p95 = rtfs[min(len(rtfs) - 1, int(round(0.95 * (len(rtfs) - 1))))]
        return {"n": len(sel), "median_rtf": round(statistics.median(rtfs), 4), "p95_rtf": round(p95, 4),
                "weighted_rtf": round(sum(float(r["request_s"]) for r in sel) / sum(float(r["audio_s"]) for r in sel), 4),
                "median_request_s": round(statistics.median(float(r["request_s"]) for r in sel), 3),
                "audio_s": round(sum(float(r["audio_s"]) for r in sel), 2)}

    out["all"] = stats(ok)
    for b in ("short", "medium", "long"):
        out[b] = stats([r for r in ok if bucket(float(r["audio_s"])) == b])
    return out


def run_dir(kind: str, name: str) -> Path:
    d = OUT / f"{kind}-{name}"
    if d.exists():
        shutil.rmtree(d)
    d.mkdir(parents=True)
    return d


# ---------------------------------------------------------------- 12-cue pass


def cmd_pass(name: str, mode: str) -> None:
    d = run_dir(f"pass-{mode}", name)
    srv = Server(name, d)
    ready = srv.wait_ready()
    voices = {v: srv.add_voice(f"{v}-{mode}", v, mode) for v in ("man-1", "woman-1")}
    idle = srv.memory_now()
    rows = []
    for cue_id, voice, text in bench.cues():
        row = {"cue": cue_id, "voice": voice, **srv.speak(f"{voice}-{mode}", text, d / f"{cue_id}.wav")}
        rows.append(row)
        print(f"[pass {name}/{mode}] {cue_id}: {row.get('status')} req={row.get('request_s')}s "
              f"audio={row.get('audio_s')}s rtf={row.get('rtf')}", flush=True)
    held = srv.memory_now()
    stop = srv.stop()
    warm = [r for r in rows if r["cue"] != "01"]
    result = {
        "variant": name, "mode": mode, "listening_s": srv.listening_s, "ready_s": round(ready, 3),
        "backend_line": srv.backend_line, "voice_encode": voices, "memory_after_load": idle,
        "memory_idle_after_pass": held, "first_request": rows[0],
        # Same window as the per-line baseline: cues 02-12.
        "warm_02_12": summarize(warm), "rows": rows, "stop": stop, "orphans_after": orphans(),
    }
    (d / "metrics.json").write_text(json.dumps(result, indent=2), "utf8")
    w = result["warm_02_12"]
    print(f"[pass {name}/{mode}] ready={ready:.2f}s weighted={w['all']['weighted_rtf']} median={w['all']['median_rtf']} "
          f"p95={w['all']['p95_rtf']} short={w['short'].get('weighted_rtf')} long={w['long'].get('weighted_rtf')} "
          f"ws={stop['peak_ws_mb']}MB vram+={stop['peak_nvidia_vram_delta_mb']}MB release={stop.get('release_s')}s", flush=True)


# ---------------------------------------------------------------- 100-request sequence


def sequence_plan(n: int) -> list[tuple[str, str, str]]:
    """(cue id, voice, text): every cue with each voice in turn, so consecutive requests switch
    characters, texts repeat, and three reference voices are added mid-run."""
    cue_list = bench.cues()
    plan = []
    i = 0
    while len(plan) < n:
        cue_id, _, text = cue_list[i % len(cue_list)]
        voice = VOICE_NAMES[i % len(VOICE_NAMES)]
        plan.append((cue_id, voice, text))
        i += 1
    return plan


def cmd_sequence(name: str, n: int) -> None:
    d = run_dir("sequence", name)
    srv = Server(name, d)
    ready = srv.wait_ready()
    encodes = []
    added: set[str] = set()
    rows = []
    started = time.perf_counter()
    for idx, (cue_id, voice, text) in enumerate(sequence_plan(n)):
        if voice not in added:  # reference change: a new voice joins mid-sequence
            encodes.append({"at_request": idx, **srv.add_voice(voice, voice, "prompt")})
            added.add(voice)
        if idx == n // 2:  # reference change: re-encode one voice under a new id mid-run
            encodes.append({"at_request": idx, "replaced": True, **srv.add_voice(f"{voice}-r2", voice, "prompt")})
            voice_id = f"{voice}-r2"
        else:
            voice_id = voice
        wav = d / f"{idx:03d}-{cue_id}-{voice}.wav"
        row = {"i": idx, "cue": cue_id, "voice": voice, "wav": wav.name, **srv.speak(voice_id, text, wav)}
        rows.append(row)
        if row.get("status") != 200 or not row.get("finite"):
            print(f"[seq {name}] {idx}: FAILED {row}", flush=True)
        elif idx % 10 == 0:
            print(f"[seq {name}] {idx}: req={row['request_s']}s rtf={row['rtf']} mem={srv.memory_now()}", flush=True)
        if srv.proc.poll() is not None:
            print(f"[seq {name}] server exited {srv.proc.returncode} at request {idx}", flush=True)
            break
    total = time.perf_counter() - started
    held = srv.memory_now()
    alive = srv.proc.poll() is None
    stop = srv.stop()
    result = {
        "variant": name, "mode": "prompt", "ready_s": round(ready, 3), "requests": len(rows),
        "valid_wavs": sum(1 for r in rows if r.get("status") == 200 and r.get("finite") and r.get("audio_s")),
        "wall_s": round(total, 1), "server_alive_at_end": alive, "voice_encodes": encodes,
        "memory_idle_after_sequence": held,
        "warm": summarize(rows[1:]), "rows": rows, "stop": stop, "orphans_after": orphans(),
    }
    (d / "metrics.json").write_text(json.dumps(result, indent=2), "utf8")
    (d / "manifest.json").write_text(json.dumps({r["wav"]: r["cue"] for r in rows if r.get("status") == 200}), "utf8")
    w = result["warm"]
    print(f"[seq {name}] valid={result['valid_wavs']}/{n} weighted={w['all']['weighted_rtf']} median={w['all']['median_rtf']} "
          f"p95={w['all']['p95_rtf']} short={w['short']} alive={alive} orphans={result['orphans_after']}", flush=True)


# ---------------------------------------------------------------- cold start


def cmd_cold(name: str) -> None:
    """Cold start to first audio, three ways: a fresh NVIDIA shader cache (redirected to an empty
    temporary folder, so the user's cache is not touched), then the populated cache twice."""
    d = run_dir("cold", name)
    cache = d / "nv-shader-cache"
    cache.mkdir()
    cue_id, voice, text = bench.cues()[1]
    runs = []
    for label, env in (("fresh-cache", {"__GL_SHADER_DISK_CACHE_PATH": str(cache)}),
                       ("warm-cache-1", {"__GL_SHADER_DISK_CACHE_PATH": str(cache)}),
                       ("warm-cache-2", {"__GL_SHADER_DISK_CACHE_PATH": str(cache)})):
        srv = Server(name, d, env)
        ready = srv.wait_ready()
        enc = srv.add_voice(voice, voice, "prompt")
        first = srv.speak(voice, text, d / f"{label}-first.wav")
        second = srv.speak(voice, text, d / f"{label}-second.wav")
        stop = srv.stop()
        row = {"label": label, "listening_s": srv.listening_s, "ready_s": round(ready, 3), "voice_encode_s": enc["encode_s"],
               "first_request_s": first.get("request_s"), "second_request_s": second.get("request_s"),
               "audio_s": first.get("audio_s"),
               "start_to_first_audio_s": round(ready + enc["encode_s"] + float(first.get("request_s") or 0), 3),
               "cache_files": sum(1 for _ in cache.rglob("*") if _.is_file()), "stop": stop}
        runs.append(row)
        print(f"[cold {name}] {label}: ready={row['ready_s']}s encode={row['voice_encode_s']}s first={row['first_request_s']}s "
              f"second={row['second_request_s']}s start->audio={row['start_to_first_audio_s']}s cachefiles={row['cache_files']}", flush=True)
    shutil.rmtree(cache, ignore_errors=True)
    (d / "metrics.json").write_text(json.dumps({"variant": name, "runs": runs, "orphans_after": orphans()}, indent=2), "utf8")


# ---------------------------------------------------------------- cancellation


def cmd_cancel(name: str) -> None:
    """The server has no cancel endpoint, so a cancel kills the worker mid-request. Measures time
    to exit and GPU release, then that a fresh worker serves the next request."""
    d = run_dir("cancel", name)
    long_cue = bench.cues()[-1]
    srv = Server(name, d)
    srv.wait_ready()
    srv.add_voice(long_cue[1], long_cue[1], "prompt")
    result: dict[str, object] = {"variant": name}
    holder: dict[str, object] = {}

    def client() -> None:
        holder.update(srv.speak(long_cue[1], long_cue[2], d / "cancelled.wav"))

    th = threading.Thread(target=client, daemon=True)
    try:
        th.start()
        time.sleep(3.0)
        result["memory_mid_request"] = srv.memory_now()
        t = time.perf_counter()
        srv.proc.kill()
        srv.proc.wait(timeout=10)
        result["kill_to_exit_s"] = round(time.perf_counter() - t, 3)
        result["release_after_kill"] = bench.gpu_release(srv.vram_base)
        th.join(timeout=10)
        result["client_saw"] = {k: holder.get(k) for k in ("status", "error")} if holder else "connection error"
    except Exception as e:  # noqa: BLE001
        result["client_saw"] = f"{type(e).__name__}"
    srv.stop()
    result["orphans_after_kill"] = orphans()
    t = time.perf_counter()
    srv2 = Server(name, d)
    srv2.wait_ready()
    srv2.add_voice(long_cue[1], long_cue[1], "prompt")
    cue_id, voice, text = bench.cues()[1]
    rec = srv2.speak(long_cue[1], text, d / "recovered.wav")
    result["recovery"] = {"restart_to_audio_s": round(time.perf_counter() - t, 3), **rec}
    result["recovery_stop"] = srv2.stop()
    result["orphans_after"] = orphans()
    (d / "metrics.json").write_text(json.dumps(result, indent=2, default=str), "utf8")
    print(f"[cancel {name}] kill->exit={result.get('kill_to_exit_s')}s release={result.get('release_after_kill')} "
          f"recovery={result['recovery'].get('status')} in {result['recovery']['restart_to_audio_s']}s orphans={result['orphans_after']}",
          flush=True)


if __name__ == "__main__":
    if not bench.TTS_MODEL.exists():
        raise SystemExit(f"model missing: {bench.TTS_MODEL}")
    cmd, *rest = sys.argv[1:]
    if cmd == "pass":
        cmd_pass(rest[0], rest[1] if len(rest) > 1 else "prompt")
    elif cmd == "sequence":
        cmd_sequence(rest[0], int(rest[1]) if len(rest) > 1 else 100)
    elif cmd == "cold":
        cmd_cold(rest[0])
    elif cmd == "cancel":
        cmd_cancel(rest[0])
    else:
        raise SystemExit(__doc__)
