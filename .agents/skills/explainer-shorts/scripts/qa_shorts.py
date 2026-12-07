#!/usr/bin/env python3
"""QA a rendered Short and write preview.jpg + report.json (run from the repo root).

  uvx --python 3.12 --with numpy --with pillow --with scipy python \
    .agents/skills/explainer-shorts/scripts/qa_shorts.py WORKDIR

Checks: final audio == verified narration (timing.json audio_sha256), duration, each scene shows its
board (upper drawing area vs boards-raw), the hero moves in every scene, caption chunk lengths.
Exit code 1 when a check fails. Human viewing/listening is not measured.
"""
from __future__ import annotations

import hashlib
import io
import json
import subprocess
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

sys.path.insert(0, str(Path(__file__).resolve().parent))
from compose_shorts import BOARD, DESK_Y, HERO_SCALE, HERO_SRC, HERO_XY  # noqa: E402

BOARD_MAE_MAX = 4.0     # mean abs difference of the drawing area (JPEG/encode noise is ~1.5-2.5)
MOTION_MIN = 5.0        # at least one of 6 samples per scene must move this much (pauses read ~0.5-3)
CAPTION_MAX = 22        # characters without spaces per on-screen chunk


def frame(video: Path, t: float) -> np.ndarray:
    png = subprocess.check_output(['ffmpeg', '-v', 'error', '-ss', f'{t:.2f}', '-i', str(video), '-frames:v', '1',
                                   '-f', 'image2pipe', '-vcodec', 'png', '-'])
    return np.asarray(Image.open(io.BytesIO(png)).convert('RGB'), np.float32)


def main() -> None:
    wd = Path(sys.argv[1])
    video = wd / 'final.mp4'
    timing = json.loads((wd / 'narration/timing.json').read_text())
    starts = timing['scene_starts'] + [timing['duration']]
    ids = timing['scene_ids']
    audio = subprocess.check_output(['ffmpeg', '-v', 'error', '-i', str(video), '-map', '0:a', '-c', 'copy', '-f', 'adts', '-'])
    duration = float(subprocess.check_output(['ffprobe', '-v', 'error', '-show_entries', 'format=duration',
                                              '-of', 'csv=p=0', str(video)]))
    bx, by, bs = BOARD
    hx, hy = HERO_XY
    hx1 = hx + round((HERO_SRC[2] - HERO_SRC[0]) * HERO_SCALE)
    m0, m1 = int(bs * 0.06), int(bs * 0.5)          # board drawing area (top half, clear of the hero)
    scenes = []
    for k, sid in enumerate(ids):
        mid = (starts[k] + starts[k + 1]) / 2
        board = np.asarray(Image.open(wd / 'boards-raw' / f'{sid}.png').convert('RGB').resize((bs, bs), Image.LANCZOS), np.float32)
        shot = frame(video, mid)
        mae = float(np.abs(shot[by + m0:by + m1, bx + m0:bx + bs - m0] - board[m0:m1, m0:bs - m0]).mean())
        # Talk and idle alternate within a scene; sample across the whole scene, not two fixed points
        # (a fixed pair can land on a pause between sentences and read as "no motion").
        motion = []
        for t in np.linspace(starts[k] + 0.3, starts[k + 1] - 0.8, 6):
            a, b = frame(video, t), frame(video, t + 0.4)
            motion.append(round(float(np.abs(a[hy:DESK_Y, hx:hx1] - b[hy:DESK_Y, hx:hx1]).mean()), 1))
        # Uniform sparse samples can alias with the repeating character loop.
        # Retain the threshold and inspect denser pairs before declaring it static.
        if max(motion) < MOTION_MIN:
            for t in np.arange(starts[k] + 0.1, starts[k + 1] - 0.5, 0.2):
                a, b = frame(video, t), frame(video, t + 0.4)
                motion.append(round(float(np.abs(a[hy:DESK_Y, hx:hx1] - b[hy:DESK_Y, hx:hx1]).mean()), 1))
                if motion[-1] >= MOTION_MIN:
                    break
        scenes.append({'scene': sid, 'board_mae': round(mae, 2), 'hero_motion': motion})
    caps = json.loads((wd / 'captions.json').read_text())
    lengths = [len(c['text'].replace(' ', '')) for c in caps]
    qa = {
        'audio_identical': hashlib.sha256(audio).hexdigest() == timing['audio_sha256'],
        'duration': round(duration, 2),
        'duration_matches': abs(duration - timing['duration']) < 0.1,
        'board_mae_max': max(s['board_mae'] for s in scenes),
        'hero_motion_min_of_max': min(max(s['hero_motion']) for s in scenes),
        'caption_chunks': len(caps),
        'caption_chars': [min(lengths), max(lengths)],
        'human_viewing': False,
    }
    failures = [name for name, bad in [
        ('audio_identical', not qa['audio_identical']),
        ('duration_matches', not qa['duration_matches']),
        ('board_mae', qa['board_mae_max'] > BOARD_MAE_MAX),
        ('hero_motion', qa['hero_motion_min_of_max'] < MOTION_MIN),
        ('caption_chars', max(lengths) > CAPTION_MAX),
    ] if bad]

    sheet = Image.new('RGB', (270 * len(ids), 500), 'white')
    draw = ImageDraw.Draw(sheet)
    for k, sid in enumerate(ids):
        shot = frame(video, starts[k] + 0.7 * (starts[k + 1] - starts[k]))
        sheet.paste(Image.fromarray(shot.astype(np.uint8)).resize((270, 480)), (270 * k, 20))
        draw.text((270 * k + 4, 4), f'{starts[k]:.0f}s {sid}', fill='red')
    sheet.save(wd / 'preview.jpg', quality=88)

    report_path = wd / 'report.json'
    report = json.loads(report_path.read_text()) if report_path.exists() else {}
    report.update(video='final.mp4', resolution='1080x1920', qa=qa, per_scene=scenes, qa_failures=failures)
    report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n')
    print(json.dumps({'qa': qa, 'failures': failures}, ensure_ascii=False))
    sys.exit(1 if failures else 0)


if __name__ == '__main__':
    main()
