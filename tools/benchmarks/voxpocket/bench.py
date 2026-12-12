import json
import secrets
import socket
import subprocess as sp
import sys
import threading
import time
from pathlib import Path

import numpy as np
import psutil
import requests
import soundfile as sf
from evidence import LABELS
from inputs import check, fixtures

clock = time.perf_counter
cues = fixtures()


def transcript(v):
    return Path(v + ".txt").read_text("utf8").strip()


def inspect(path, elapsed):
    x, sr = sf.read(path)
    assert (
        sr == 44100
        and x.ndim == 1
        and len(x)
        and np.isfinite(x).all()
        and abs(x).max() > 0.001
    ), path
    dur = len(x) / sr
    return {
        "wall": elapsed,
        "audio": dur,
        "rtf": elapsed / dur,
        "peak": float(abs(x).max()),
        "rails": int((abs(x) >= 32767 / 32768).sum()),
    }


def run(label):
    q, steps, backend = label.split("-")
    root = Path("cpu" if backend == "cpu" else "build") / "examples"
    d = Path("runs") / label
    d.mkdir(parents=True)
    shared = [
        "--model-path",
        q + ".gguf",
        "--backend",
        backend,
        "--threads",
        "8",
        "--inference-timesteps",
        steps,
    ]
    meta = {"label": label, "rows": {}}

    def save():
        (d / "metrics.json").write_text(json.dumps(meta, indent=2))

    def launch(exe, opts, tag):
        with (d / (tag + ".log")).open("wb") as f:
            start = clock()
            p = sp.Popen(
                [str(root / (exe + ".exe")), *shared, *opts],
                stdout=f,
                stderr=sp.STDOUT,
                creationflags=sp.CREATE_NO_WINDOW,
            )

        def watch():
            try:
                proc = psutil.Process(p.pid)
                while p.poll() is None:
                    meta[tag + "_ws"] = max(
                        meta.get(tag + "_ws", 0), proc.memory_info().peak_wset
                    )
                    time.sleep(0.01)
            except psutil.NoSuchProcess:
                pass

        threading.Thread(target=watch, daemon=True).start()
        return p, start

    def finish(p, tag):
        if p.poll() is None:
            p.terminate()
        p.wait(timeout=15)
        meta[tag + "_exited"] = not psutil.pid_exists(p.pid)
        save()

    print(label, "cold", flush=True)
    p, t = launch(
        "voxcpm_tts",
        [
            "--text",
            cues[0][-1],
            "--prompt-audio",
            "man-1.wav",
            "--prompt-text",
            transcript("man-1"),
            "--cfg-value",
            "2.0",
            "--output",
            str(d / "cold.wav"),
        ],
        "cli",
    )
    try:
        code = p.wait(timeout=240)
        elapsed = clock() - t
        if code:
            raise RuntimeError(("cli", code))
        meta["cold"] = inspect(d / "cold.wav", elapsed)
    finally:
        finish(p, "cli")
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    url = "http://127.0.0.1:" + str(port)
    key = secrets.token_hex(24)
    session = requests.Session()
    session.trust_env = False
    session.max_redirects = 0
    session.headers["Authorization"] = "Bearer " + key
    p, t = launch(
        "voxcpm-server",
        [
            "--max-decode-steps",
            "256",
            "--host",
            "127.0.0.1",
            "--port",
            str(port),
            "--model-name",
            "khmer",
            "--voice-dir",
            str(d / "voices"),
            "--api-key",
            key,
        ],
        "server",
    )
    try:
        while True:
            if p.poll() is not None or clock() - t > 90:
                raise RuntimeError("startup")
            try:
                with socket.create_connection(("127.0.0.1", port), timeout=0.02):
                    pass
                response = session.get(url + "/healthz", timeout=2)
                if response.status_code == 200 and response.json()["status"] == "ok":
                    break
            except (OSError, requests.RequestException):
                time.sleep(0.01)
        meta["ready"] = clock() - t
        # Confirm the child owns the listener before sending reference audio.
        listeners = psutil.Process(p.pid).net_connections(kind="tcp")
        if not any(
            c.status == psutil.CONN_LISTEN and c.laddr == ("127.0.0.1", port)
            for c in listeners
        ):
            raise RuntimeError("Cannot verify loopback voice server")
        meta["list_status"] = session.get(url + "/v1/voices", timeout=5).status_code
        for v in ["man-1", "woman-1"]:
            data = Path(v + ".wav").read_bytes()
            t = clock()
            r = session.post(
                url + "/v1/voices",
                files={"audio": (v + ".wav", data, "audio/wav")},
                data={"id": v, "text": transcript(v)},
                timeout=120,
            )
            if r.status_code != 201:
                raise ValueError(r.status_code)
            meta[v] = clock() - t
            session.get(url + "/v1/voices/" + v, timeout=5).raise_for_status()
        save()
        for i, v, kind, text in cues:
            payload = {
                "model": "khmer",
                "input": text,
                "voice": v,
                "response_format": "wav",
                "instructions": "",
            }
            t = clock()
            r = session.post(url + "/v1/audio/speech", json=payload, timeout=420)
            elapsed = clock() - t
            if not r.ok:
                raise ValueError(r.status_code)
            path = d / (i + ".wav")
            path.write_bytes(r.content)
            row = inspect(path, elapsed)
            meta["rows"][i] = row
            print(label, i, round(elapsed, 3), row["audio"], flush=True)
            save()
        rows = list(meta["rows"].values())[1:12]
        meta["rtf"] = sum(r["wall"] for r in rows) / sum(r["audio"] for r in rows)
    finally:
        session.close()
        finish(p, "server")


if not sys.argv[1:] or not set(sys.argv[1:]) <= set(LABELS):
    raise SystemExit("Supply explicit matrix labels")
for q in {label.split("-")[0] for label in sys.argv[1:]}:
    check(q + ".gguf")
for name in sys.argv[1:]:
    run(name)
