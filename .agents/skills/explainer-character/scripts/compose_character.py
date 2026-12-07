#!/usr/bin/env python3
"""Loop an approved Google Flow character clip over every board (video only).

Character pixels come only from the Flow clip. The talking range plays during
narration speech intervals, the idle range during pauses. Mouth shapes are
Flow-generated and NOT phoneme-aligned to this narration.

Run from the repo root:
  uvx --python 3.12 --with numpy --with pillow --with scipy python \
    .agents/skills/explainer-character/scripts/compose_character.py WORKDIR \
    [--clip REL] [--reference-board ID] [--talk S E] [--idle S E] [--max-seconds N]
Defaults come from WORKDIR/manifest.json settings.character and settings.geometry.
Inputs: boards/<id>.png, narration/narration.m4a, narration/timing.json, optional beats.json
(sentence-timed board cards and circles, see beats.py; drawn under the character)
Output: character/character-video.mp4 (no audio; assembly muxes narration)
"""
from __future__ import annotations

import argparse
import json
import subprocess
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter
from scipy import ndimage

import beats as beats_mod

FPS = 30


def run_bytes(cmd: list) -> bytes:
    return subprocess.check_output(cmd)


def load_clip(path: Path):
    rate = run_bytes(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries',
                      'stream=r_frame_rate', '-of', 'csv=p=0', str(path)]).decode().strip()
    num, _, den = rate.partition('/')
    fps = float(num) / float(den or 1)
    raw = run_bytes(['ffmpeg', '-v', 'error', '-i', str(path), '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'])
    return np.frombuffer(raw, np.uint8).reshape(-1, 720, 1280, 3), fps


def alpha_for(frame, base, seam, arm_box):
    s0, s1 = seam
    a = np.zeros((720, 1280), np.float32)
    a[:, s1:] = 1
    a[:, s0:s1] = np.linspace(0, 1, s1 - s0, dtype=np.float32)
    x0, y0, x1, y1 = arm_box
    patch = frame[y0:y1, x0:x1]
    diff = np.abs(patch.astype(np.int16) - base[y0:y1, x0:x1].astype(np.int16)).max(axis=2)
    labels, _ = ndimage.label(ndimage.binary_closing(diff > 35))
    # Keep only components touching the character side; drops board-text compression specks.
    keep = sorted(set(np.unique(labels[:, max(s0 - x0, 0):])) - {0})
    body = ndimage.binary_fill_holes(np.isin(labels, keep))
    # Interior = gray paw + fur. The outline is a ~3 px band around it; where the outline
    # crosses reference lettering it is unchanged (diff 0), so it is recovered as this band.
    # Lettering farther than the band is never taken from the clip.
    # A thinner band (measured ~3 px) broke the paw outline where it crosses lettering, so 4 px
    # is kept. Lettering strokes that physically touch the outline in the Flow clip itself
    # cannot be separated by masking; avoid them by generating clips on a board with no text
    # under the hand (see SKILL.md).
    interior = body & (patch.max(axis=2) >= 110)
    arm = body | ndimage.binary_dilation(interior, iterations=4)
    m = Image.fromarray(np.uint8(arm) * 255).filter(ImageFilter.GaussianBlur(1.0))
    a[y0:y1, x0:x1] = np.maximum(a[y0:y1, x0:x1], np.asarray(m, np.float32) / 255)
    return a[..., None]


class Cursor:
    """Walks real consecutive clip frames between the talk and idle ranges.

    Speech: ping-pong inside talk. Silence: travel forward through the source frames into
    idle and ping-pong there. Never blends two poses, so the arm cannot ghost.
    """

    def __init__(self, talk: tuple, idle: tuple, step: float):
        self.talk, self.idle, self.step = talk, idle, step
        self.pos, self.dir = float(talk[0]), 1.0

    def advance(self, speaking: bool) -> int:
        lo, hi = self.talk if speaking else self.idle
        if self.pos < lo:
            self.pos = min(lo, self.pos + 2 * self.step)
            self.dir = 1.0
        elif self.pos > hi:
            self.pos = max(hi, self.pos - 2 * self.step)
            self.dir = -1.0
        else:
            rate = self.step if speaking else self.step / 1.4
            self.pos += self.dir * rate
            if self.pos >= hi:
                self.pos, self.dir = 2 * hi - self.pos, -1.0
            elif self.pos <= lo:
                self.pos, self.dir = 2 * lo - self.pos, 1.0
        return int(round(self.pos))


def speech_mask(narration: Path, total: int) -> np.ndarray:
    a = np.frombuffer(run_bytes(['ffmpeg', '-v', 'error', '-i', str(narration), '-f', 'f32le',
                                 '-ac', '1', '-ar', '24000', '-']), np.float32)
    step = 24000 // FPS
    n = len(a) // step
    db = 20 * np.log10(np.sqrt((a[:n * step].reshape(n, step) ** 2).mean(1)) + 1e-9)
    on = db > -45
    out = on.copy()
    gap = 0
    for i in range(n):  # bridge pauses < 0.25 s so the mouth does not flutter mid-phrase
        if on[i]:
            if 0 < gap < int(0.25 * FPS):
                out[i - gap:i] = True
            gap = 0
        else:
            gap += 1
    return np.pad(out, (0, max(0, total - n)))[:total]


def read_timing(path: Path, board_ids: list) -> tuple:
    t = json.loads(path.read_text())
    starts = t.get('scene_starts') or t['scene_starts_seconds']
    duration = t.get('duration') or t['duration_seconds']
    ids = t.get('scene_ids') or board_ids[:len(starts)]
    speed = t.get('speed') or t.get('playback_speed') or 1.0
    return ids, list(starts) + [duration], duration, speed


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument('workdir')
    p.add_argument('--clip')
    p.add_argument('--reference-board')
    p.add_argument('--talk', nargs=2, type=float)
    p.add_argument('--idle', nargs=2, type=float)
    p.add_argument('--narration', default='narration/narration.m4a')
    p.add_argument('--timing', default='narration/timing.json')
    p.add_argument('--out', default='character/character-video.mp4')
    p.add_argument('--max-seconds', type=float, help='render only the first N seconds (testing)')
    a = p.parse_args()

    wd = Path(a.workdir)
    m = json.loads((wd / 'manifest.json').read_text())
    ch, geo = m['settings']['character'], m['settings']['geometry']
    clip_path = Path(a.clip or ch['clip'])
    clip_path = clip_path if clip_path.is_absolute() or clip_path.exists() else wd / clip_path
    ref_id = a.reference_board or ch['reference_board']
    talk_s, idle_s = a.talk or ch['talk'], a.idle or ch['idle']
    if not (clip_path.exists() and ref_id and talk_s and idle_s):
        raise SystemExit('clip, reference_board, talk, idle 이 필요합니다 (manifest settings.character 또는 인자)')

    board_ids = sorted(f.stem for f in (wd / 'boards').glob('*.png'))
    ids, starts, duration, speed = read_timing(wd / a.timing, board_ids)
    scene_beats = beats_mod.load(wd, json.loads((wd / a.timing).read_text()), Path.cwd())
    clip, clip_fps = load_clip(clip_path)
    talk = (round(talk_s[0] * clip_fps), round(talk_s[1] * clip_fps) - 1)
    idle = (round(idle_s[0] * clip_fps), round(idle_s[1] * clip_fps) - 1)
    if not talk[1] < idle[0]:
        raise SystemExit('talk 구간은 idle 구간보다 앞이어야 합니다 (연속 프레임으로 이동)')
    ref_board = Path(ref_id) if Path(ref_id).exists() else wd / 'boards' / f'{ref_id}.png'
    base = np.asarray(Image.open(ref_board).convert('RGB'))
    used = range(talk[0], idle[1] + 1)
    alphas = {i: alpha_for(clip[i], base, geo['character_seam'], geo['arm_box']) for i in used}

    end_t = min(duration, a.max_seconds or duration)
    total = int(round(duration * FPS))
    speech = speech_mask(wd / a.narration, total)
    out = wd / a.out
    out.parent.mkdir(parents=True, exist_ok=True)
    proc = subprocess.Popen(['ffmpeg', '-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', '1280x720',
                             '-r', str(FPS), '-i', '-', '-c:v', 'libx264', '-preset', 'medium', '-crf', '18',
                             '-pix_fmt', 'yuv420p', '-movflags', '+faststart', str(out)], stdin=subprocess.PIPE)
    cursor = Cursor(talk, idle, clip_fps * speed / FPS)
    last = len(ids) - 1
    for k, sid in enumerate(ids):
        f0, f1 = int(round(starts[k] * FPS)), int(round(min(starts[k + 1], end_t) * FPS))
        if f0 >= f1:
            break
        board = np.asarray(Image.open(wd / 'boards' / f'{sid}.png').convert('RGB')).astype(np.float32)
        length = (int(round(starts[k + 1] * FPS)) - f0) / FPS
        sb = scene_beats.get(sid)
        for f in range(f0, f1):
            i = cursor.advance(bool(speech[f]))
            local = (f - f0) / FPS
            under = sb.apply(board.copy(), local) if sb else board
            img = under * (1 - alphas[i]) + clip[i].astype(np.float32) * alphas[i]
            fade = min(1.0, local / 0.3 if k else 1.0, (length - local) / 0.3 if k < last else 1.0)
            proc.stdin.write(np.clip(img * max(fade, 0.0), 0, 255).astype(np.uint8).tobytes())
        print(f'{sid} rendered', flush=True)
    proc.stdin.close()
    if proc.wait() != 0:
        raise SystemExit('ffmpeg failed')
    print(out)


if __name__ == '__main__':
    main()
