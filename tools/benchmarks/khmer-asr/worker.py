"""Source-only Khmer preview. Receives supervised PCM derivatives, never original media."""
import hashlib
import json
import os
from pathlib import Path
import sys
import types
import wave

os.environ.update(HF_HUB_OFFLINE="1", HF_HUB_DISABLE_TELEMETRY="1")
import numpy as np
import onnxruntime as ort

# Nukthean/krama-asr-khmer-onnx @ babc41ecce6157039fe5e74bb24fac81bbca19d2
PINS = {
    "krama/encoder.int8.onnx": "f55495028b08e5656eb1500e751a6a201b0f81a0f281b942f4bb6f9c1491dcc0",
    "krama/decoder.int8.onnx": "7c6e4be37c26d57f2cd9be69367a3a42c1c9ce98c95281a22ace39224d4e25c7",
    "krama/krama_onnx.py": "91f3eb28a76f91fc6745ba4fa189c0608e8ebd735866670fd1bebbdd96daed87",
    "krama/logmel_params.npz": "1451d9bd2fb54b0d9e09e1c28a1b1f1835c36bc057a595c1acb8022066f0fd95",
    "krama/config.json": "da757cc6a2a0e682f497d51504833cc03e5ce57934b1f920c6b63e484ccb90cb",
    "krama/vocab.json": "daf1d81048ab83c3f7eeb37a8b7015fecd9d1c7f5da908a185f8da80461174ca",
    "vad.onnx": "f6f4407b41e05e277e7f5cfd9b9ae957b1dfe763c6076a934734c0b448e09b31",
}


def load_krama(root):
    for name, expected in PINS.items():
        path = root / name
        if path.resolve() != path or not path.is_file():
            raise ValueError
        with path.open("rb") as f:
            if hashlib.file_digest(f, "sha256").hexdigest() != expected:
                raise ValueError
    # Load only verified source bytes, never a sibling module or cached bytecode.
    source = (root / "krama/krama_onnx.py").read_bytes()
    if hashlib.sha256(source).hexdigest() != PINS["krama/krama_onnx.py"]:
        raise ValueError
    module = types.ModuleType("krama_onnx")
    sys.modules[module.__name__] = module
    exec(compile(source, "krama_onnx.py", "exec"), module.__dict__)
    return module


def pcm(path):
    with wave.open(str(path)) as wav:
        if (wav.getframerate(), wav.getnchannels(), wav.getsampwidth()) != (16000, 1, 2):
            raise ValueError
        if wav.getnframes() > 16000 * 3600:
            raise ValueError
        return np.frombuffer(wav.readframes(wav.getnframes()), "<i2").astype("f") / 32768


def spans(audio, vad, cancel):
    state = np.zeros((2, 1, 128), "f")
    padded = np.pad(audio, (64, 512))
    probs, groups = [], []
    for offset in range(0, len(audio), 512):
        if offset % 16384 == 0 and cancel.exists():
            raise SystemExit(130)
        y, state = vad.run(None, dict(input=padded[None, offset:offset+576],
                                      state=state, sr=np.array(16000, dtype="int64")))
        i = len(probs)
        probs.append(float(y.item()))
        continues = groups and groups[-1][-1] == i - 1
        if probs[i] > .5 or continues and probs[i] > .35:
            if not groups or i - groups[-1][-1] > 13:
                groups.append([])
            groups[-1].append(i)
    # Keep 600 ms before and 500 ms after speech, at most halfway to the next, for quiet words.
    edges = [(g[0] * 512, min(len(audio), g[-1] * 512 + 512)) for g in groups if len(g) >= 8]
    for k, (first, last) in enumerate(edges):
        start = max(0, first - 9600, (edges[k-1][1] + first) // 2 if k else 0)
        end = min(last + 8000, (last + edges[k+1][0]) // 2 if k + 1 < len(edges) else len(audio))
        while end - start > 16000 * 12.5:
            cut = min(range(start + 80000, start + 144000, 512),
                      key=lambda i: probs[i // 512] + np.std(audio[i-1024:i+1024]))
            yield start, cut
            start = cut
        yield start, end


def main(root, source, output, cancel):
    k = load_krama(root.resolve())
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = 1
    vad = ort.InferenceSession(str(root / "vad.onnx"), opts, providers=["CPUExecutionProvider"])
    model, tokens = k.load_model(root / "krama", num_threads=4)
    audio = pcm(source)
    segments = []
    for start, end in spans(audio, vad, cancel):
        if cancel.exists():
            raise SystemExit(130)
        # Quiet speech is raised to a peak of 0.7, by at most 20 times.
        speech = audio[start:end]
        speech = speech * min(20, max(1, .7 / max(1e-4, np.abs(speech).max())))
        text = k.transcribe(model, tokens, speech, sr=16000, use_decoder=True, beam_size=12)
        if len(text) > 2000 or len(segments) >= 20000:
            raise ValueError
        if text.strip():
            segments.append(dict(start_ms=round(start / 16), end_ms=round(end / 16),
                                 text=text, language="km"))
    with output.open("x", encoding="utf8") as f:
        json.dump(dict(contract="kator-transcript-draft", engine="krama-preview",
                       device="cpu", segments=segments), f, ensure_ascii=False)


if __name__ == "__main__":
    try:
        main(*map(Path, sys.argv[1:]))
    except Exception:
        sys.exit(1)
