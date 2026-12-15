"""Generate the controlled 3-video Chinese subtitle OCR benchmark corpus.

Produces 3 H.264 MP4 files (44.0 s total, 25 FPS, 16 cues) and corpus-gt.json
in the target output directory. Requires ffmpeg on PATH, numpy, and Pillow.
"""

from __future__ import annotations

import argparse
import json
import subprocess
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw, ImageFont

DEFAULT_FONTS = [
    r"C:\Windows\Fonts\msyhbd.ttc",
    r"C:\Windows\Fonts\msyh.ttc",
    r"C:\Windows\Fonts\simhei.ttf",
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc",
    "/usr/share/fonts/truetype/noto/NotoSansCJK-Bold.ttc",
]

VIDEOS = [
    {
        "id": "vid01_portrait_drama",
        "width": 720, "height": 1280, "fps": 25, "duration_s": 18.0, "crf": 23,
        "watermark": "短剧精选 · EP10",
        "text_color": [255, 255, 255], "stroke_color": [0, 0, 0], "font_size": 42,
        "sub_y_ratio": 0.78,
        "cues": [
            {"id": 1, "start_ms": 800,  "end_ms": 2400, "text": "你终于来了，我等了你整整三年。"},
            {"id": 2, "start_ms": 2400, "end_ms": 3800, "text": "陆沉渊，别再装作不认识我！"},
            {"id": 3, "start_ms": 4800, "end_ms": 5520, "text": "住口！滚出去！"},
            {"id": 4, "start_ms": 5520, "end_ms": 7400, "text": "这件衣服只要35,000元，打10%折扣。"},
            {"id": 5, "start_ms": 9200, "end_ms": 11200, "text": "小声点，外面全是保安和记者。"},
            {"id": 6, "start_ms": 12000, "end_ms": 13600, "text": "把合约发到我的微信和Telegram。"},
            {"id": 7, "start_ms": 14400, "end_ms": 16400, "text": "太好了！今天终于拿回顾家股权！"},
        ],
    },
    {
        "id": "vid02_landscape_trad",
        "width": 1280, "height": 720, "fps": 25, "duration_s": 14.0, "crf": 23,
        "watermark": "繁體劇場 HD",
        "text_color": [255, 240, 120], "stroke_color": [10, 10, 10], "font_size": 44,
        "sub_y_ratio": 0.85,
        "cues": [
            {"id": 1, "start_ms": 1200, "end_ms": 3200, "text": "請問總裁現在方便開會嗎？"},
            {"id": 2, "start_ms": 3600, "end_ms": 5600, "text": "這份機密文件絕對不能外洩。"},
            {"id": 3, "start_ms": 7200, "end_ms": 9200, "text": "我們已經聯絡了香港的律師團隊。"},
            {"id": 4, "start_ms": 9600, "end_ms": 12000, "text": "明天早上九點準時在會議室見。"},
        ],
    },
    {
        "id": "vid03_lowres_compressed",
        "width": 540, "height": 960, "fps": 25, "duration_s": 12.0, "crf": 34,
        "watermark": "热播短剧",
        "text_color": [255, 255, 255], "stroke_color": [0, 0, 0], "font_size": 30,
        "sub_y_ratio": 0.77,
        "cues": [
            {"id": 1, "start_ms": 600,  "end_ms": 1240, "text": "快走！来不及了！"},
            {"id": 2, "start_ms": 1240, "end_ms": 2040, "text": "别回头，车就在前面。"},
            {"id": 3, "start_ms": 2040, "end_ms": 3800, "text": "账上还差十二万五千元怎么交代？"},
            {"id": 4, "start_ms": 5600, "end_ms": 7600, "text": "沈小姐，这是老爷留给你的信。"},
            {"id": 5, "start_ms": 8400, "end_ms": 10800, "text": "从今天起，我再也不欠你们任何东西。"},
        ],
    },
]


def render_video(out_dir: Path, font_path: str, spec: dict) -> dict:
    w, h, fps = spec["width"], spec["height"], spec["fps"]
    n_frames = int(spec["duration_s"] * fps)
    out_mp4 = out_dir / f"{spec['id']}.mp4"

    font_sub = ImageFont.truetype(font_path, spec["font_size"])
    font_wm = ImageFont.truetype(font_path, max(18, spec["font_size"] // 2))

    cmd = [
        "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
        "-f", "rawvideo", "-vcodec", "rawvideo", "-pix_fmt", "rgb24",
        "-s", f"{w}x{h}", "-r", str(fps), "-i", "-",
        "-c:v", "libx264", "-preset", "fast", "-crf", str(spec["crf"]),
        "-pix_fmt", "yuv420p", str(out_mp4),
    ]
    proc = subprocess.Popen(cmd, stdin=subprocess.PIPE)
    assert proc.stdin is not None
    xs = np.linspace(0, 1, w, dtype=np.float32)[None, :]
    ys = np.linspace(0, 1, h, dtype=np.float32)[:, None]

    for fi in range(n_frames):
        t_ms = int(round(fi * 1000.0 / fps))
        phase = fi * 0.05
        r = (70 + 60 * np.sin(xs * 4.0 + phase) + 40 * ys).clip(0, 255)
        g = (60 + 50 * np.cos(ys * 3.5 - phase * 0.7) + 30 * xs).clip(0, 255)
        b = (90 + 60 * np.sin((xs + ys) * 3.0 + phase * 0.5)).clip(0, 255)
        img = Image.fromarray(np.stack([r, g, b], axis=-1).astype(np.uint8), mode="RGB")
        draw = ImageDraw.Draw(img)

        wm_box = draw.textbbox((0, 0), spec["watermark"], font=font_wm)
        wm_w = wm_box[2] - wm_box[0]
        draw.text((w - wm_w - 24, 24), spec["watermark"], font=font_wm, fill=(235, 235, 235), stroke_width=2, stroke_fill=(20, 20, 20))

        active = next((c["text"] for c in spec["cues"] if c["start_ms"] <= t_ms < c["end_ms"]), None)
        if active:
            bb = draw.textbbox((0, 0), active, font=font_sub, stroke_width=3)
            tw = bb[2] - bb[0]
            tx = max(12, (w - tw) // 2)
            ty = int(h * spec["sub_y_ratio"])
            draw.text((tx + 3, ty + 3), active, font=font_sub, fill=(0, 0, 0))
            draw.text((tx, ty), active, font=font_sub, fill=tuple(spec["text_color"]), stroke_width=3, stroke_fill=tuple(spec["stroke_color"]))

        proc.stdin.write(img.tobytes())

    proc.stdin.close()
    ret = proc.wait()
    if ret != 0:
        raise RuntimeError(f"ffmpeg failed for {spec['id']}: exit {ret}")
    return {**spec, "mp4": out_mp4.name}


def main() -> None:
    parser = argparse.ArgumentParser(description="Generate controlled Chinese subtitle OCR benchmark videos.")
    parser.add_argument("--out-dir", type=Path, required=True, help="Output directory outside the Git checkout.")
    parser.add_argument("--font", type=str, default=None, help="Path to a CJK TrueType/OpenType font.")
    args = parser.parse_args()

    font_path = args.font or next((p for p in DEFAULT_FONTS if Path(p).exists()), None)
    if not font_path:
        raise FileNotFoundError("No CJK font found; pass --font /path/to/font.ttc")

    args.out_dir.mkdir(parents=True, exist_ok=True)
    gt = [render_video(args.out_dir, font_path, v) for v in VIDEOS]
    (args.out_dir / "corpus-gt.json").write_text(json.dumps(gt, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"Generated {len(gt)} videos in {args.out_dir}")


if __name__ == "__main__":
    main()
