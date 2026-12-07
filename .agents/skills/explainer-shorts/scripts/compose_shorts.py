#!/usr/bin/env python3
"""Compose a 1080x1920 explainer Short: title band + one classroom shot (alpaca in front of the board,
pointing at it) + captions on the desk front.

Run from the repo root:
  uvx --python 3.12 --with numpy --with pillow --with scipy python \
    .agents/skills/explainer-shorts/scripts/compose_shorts.py WORKDIR [--max-seconds N] [--still T]
Inputs (WORKDIR): script.json (series, top_title, scenes[].narration), boards-raw/<id>.png (square),
narration/narration.m4a + timing.json, manifest settings.character (approved Flow clip, reference board,
talk/idle seconds). Output: final.mp4 (video + narration muxed with -c copy) and captions.json,
or shorts-still.png with --still.

The hero is cut out of the approved 16:9 clip without its background. A rough mask (wall/desk flood fill
plus the reference-board arm difference) only marks where the alpaca roughly is; everything well outside
it seeds a flood fill over non-ink pixels, so the alpaca's black outline is the real boundary (no straight
seams at the old body/arm split). Board lettering and lines the paw touches never move during the clip,
so pixels equal to the clip-wide median in the arm area are removed.
"""
from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont
from scipy import ndimage

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'explainer-character' / 'scripts'))
from compose_character import FPS, Cursor, alpha_for, load_clip, read_timing, speech_mask  # noqa: E402

W, H = 1080, 1920
FONT = '/System/Library/Fonts/AppleSDGothicNeo.ttc'
# One classroom block (board + hero + desk), centred and lifted so captions sit in the lower-middle
# (~69-78% of the height), where Shorts viewers read text and the bottom title overlay does not reach.
BOARD = (88, 238, 826)           # x, y, size of the square board; its lower-right ~42% x 44% stays empty
HERO_SRC = (660, 30, 1280, 700)  # clip region holding the alpaca and its gesturing arm
HERO_SCALE = 0.929
HERO_XY = (415, 678)             # hero stands in front of the board's lower right; the paw lands on the board
BODY_X = 842                     # clip x right of which the wall/desk flood fill finds the body
BODY_BOTTOM = 616                # clip y where the clip's own desk hides the body
DESK_Y, DESK_H = 1214, 83        # desk top 8 px above the body bottom (678 + 586*0.929) so it hides the cut
CAPTION_Y = 1328                 # first caption line; two lines end near 78% of the height
TITLE_Y, SERIES_Y = 165, 92
XFADE = 0.3


def font(size: int, bold: bool = True) -> ImageFont.FreeTypeFont:
    return ImageFont.truetype(FONT, size, index=6 if bold else 2)


def largest(mask: np.ndarray) -> np.ndarray:
    lab, n = ndimage.label(mask)
    return lab == 1 + int(np.argmax(ndimage.sum(mask, lab, range(1, n + 1)))) if n else mask


def rough_matte(frame: np.ndarray, arm: np.ndarray) -> np.ndarray:
    """Where the alpaca roughly is: wall/desk flood fill right of BODY_X, reference-board difference left of it."""
    f = frame.astype(np.float32)
    wall = f[20:200, 1150:1270].reshape(-1, 3).mean(0)
    desk = f[680:715, 1000:1150].reshape(-1, 3).mean(0)
    sat = f.max(2) - f.min(2)
    bg = ((np.abs(f - wall).max(2) < 44) & (sat < 40)) | (np.abs(f - desk).max(2) < 34)
    bg[:, :BODY_X] = False
    seed = np.zeros_like(bg)
    seed[:, -1] = seed[0, BODY_X:] = seed[-1, BODY_X:] = seed[:, BODY_X] = True
    lab, _ = ndimage.label(bg)
    keep = np.unique(lab[seed & bg])
    fg = ~np.isin(lab, keep[keep > 0])
    fg[:, :BODY_X] = False
    fg = ndimage.binary_fill_holes(ndimage.binary_opening(fg, iterations=2))
    m = largest(fg)
    m[:, :BODY_X] = arm[:, :BODY_X, 0] > 0.5
    return m


def hero_mattes(clip: np.ndarray, base: np.ndarray, arm_box: list, frames: range) -> dict:
    ys, xs = slice(300, BODY_BOTTOM), slice(600, BODY_X)
    median = np.median(clip[:, ys, xs].astype(np.int16), axis=0)
    out = {}
    for i in frames:
        fr = clip[i]
        zone = ndimage.binary_dilation(rough_matte(fr, alpha_for(fr, base, (BODY_X, BODY_X + 1), arm_box)), iterations=36)
        ink = ndimage.binary_dilation(fr.astype(np.float32).mean(2) < 85, iterations=1)
        reg = np.zeros(ink.shape, bool)
        reg[:BODY_BOTTOM, 600:] = True
        open_ = reg & ~ink
        lab, _ = ndimage.label(open_)
        keep = np.unique(lab[open_ & ~zone])
        m = largest(ndimage.binary_fill_holes(reg & zone & ~np.isin(lab, keep[keep > 0])))
        static = np.abs(fr[ys, xs].astype(np.int16) - median).max(2) < 28
        m[ys, xs] &= ~static
        m = ndimage.binary_fill_holes(largest(ndimage.binary_closing(m, iterations=2)))
        out[i] = np.asarray(Image.fromarray(np.uint8(m * 255)).filter(ImageFilter.GaussianBlur(0.8)), np.float32) / 255
    return out


def sentence_spans(narration: Path, starts: list, n_lines: list) -> list:
    """Sentence (start, end) per scene line. Lines inside a scene are joined by pure digital silence."""
    a = np.frombuffer(subprocess.check_output(['ffmpeg', '-v', 'error', '-i', str(narration), '-f', 'f32le',
                                               '-ac', '1', '-ar', '16000', '-']), np.float32)
    hop = 160
    n = len(a) // hop
    db = 20 * np.log10(np.sqrt((a[:n * hop].reshape(n, hop) ** 2).mean(1)) + 1e-9)
    t = np.arange(n) * hop / 16000
    spans = []
    for k, lines in enumerate(n_lines):
        sel = (t >= starts[k]) & (t < starts[k + 1])
        idx = np.where(sel & (db > -45))[0]
        first, last = t[idx[0]], t[idx[-1]]
        quiet = np.where(sel & (db < -75))[0]
        runs, cur = [], ([quiet[0]] if len(quiet) else [])
        for i in quiet[1:]:
            if i == cur[-1] + 1:
                cur.append(i)
            else:
                runs.append(cur)
                cur = [i]
        if cur:
            runs.append(cur)
        inner = [r for r in runs if t[r[0]] > first and t[r[-1]] < last]
        cuts = sorted(sorted(inner, key=len, reverse=True)[:lines - 1], key=lambda r: r[0])
        if len(cuts) != lines - 1:
            raise SystemExit(f'scene {k}: found {len(cuts) + 1} sentences, expected {lines}')
        bounds = [first] + [x for r in cuts for x in (t[r[0]], t[r[-1]])] + [last]
        spans.append([(bounds[2 * i], bounds[2 * i + 1]) for i in range(lines)])
    return spans


def caption_chunks(text: str, start: float, end: float, limit: int = 14) -> list:
    """Split a narration line into on-screen chunks; time by character count.

    Sentences inside the line are split first (a chunk never starts with the tail of the previous
    sentence, e.g. "합니다. 중간 정답은"), then each sentence at word boundaries.
    """
    chunks = []
    for sentence in re.split(r'(?<=[.?!])\s+', text.strip()):
        part, cur = [], ''
        for w in sentence.split():
            if cur and len((cur + ' ' + w).replace(' ', '')) > limit:
                part.append(cur)
                cur = w
            else:
                cur = (cur + ' ' + w).strip()
        if cur:
            part.append(cur)
        # A short tail ("참고합니다.") alone on screen reads as a glitch; fold it into the previous chunk.
        if len(part) > 1 and len(part[-1].replace(' ', '')) <= 7:
            part[-2:] = [part[-2] + ' ' + part[-1]]
        chunks += part
    weights = [max(len(c.replace(' ', '')), 1) for c in chunks]
    total, t, out = sum(weights), start, []
    for c, w in zip(chunks, weights):
        d = (end - start) * w / total
        out.append((t, t + d, c))
        t += d
    return out


def wrap(text: str, f: ImageFont.FreeTypeFont, width: int) -> list:
    lines, cur = [], ''
    for w in text.split():
        trial = (cur + ' ' + w).strip()
        if cur and f.getlength(trial) > width:
            lines.append(cur)
            cur = w
        else:
            cur = trial
    return lines + ([cur] if cur else [])


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument('workdir')
    p.add_argument('--max-seconds', type=float)
    p.add_argument('--still', type=float, help='write one frame at this time to shorts-still.png and exit')
    p.add_argument('--stills', action='store_true', help='write a contact sheet of every scene (review/stills.jpg) and exit')
    a = p.parse_args()
    wd = Path(a.workdir)
    script = json.loads((wd / 'script.json').read_text())
    m = json.loads((wd / 'manifest.json').read_text())
    ch = m['settings']['character']
    scenes = script['scenes']
    ids, starts, duration, speed = read_timing(wd / 'narration/timing.json', [s['id'] for s in scenes])

    clip, clip_fps = load_clip(Path(ch['clip']))
    base = np.asarray(Image.open(ch['reference_board']).convert('RGB'))
    talk = (round(ch['talk'][0] * clip_fps), round(ch['talk'][1] * clip_fps) - 1)
    idle = (round(ch['idle'][0] * clip_fps), round(ch['idle'][1] * clip_fps) - 1)
    x0, y0, x1, y1 = HERO_SRC
    hw, hh = round((x1 - x0) * HERO_SCALE), round((y1 - y0) * HERO_SCALE)
    hx, hy = HERO_XY
    arm_box = m['settings']['geometry']['arm_box']
    heroes = {}
    mattes = hero_mattes(clip, base, arm_box, range(talk[0], idle[1] + 1))
    for i, matte in mattes.items():
        al = matte[y0:y1, x0:x1]
        rgb = Image.fromarray(clip[i][y0:y1, x0:x1]).resize((hw, hh), Image.LANCZOS)
        am = Image.fromarray(np.uint8(al * 255)).resize((hw, hh), Image.LANCZOS)
        heroes[i] = (np.asarray(rgb, np.float32), np.asarray(am, np.float32)[..., None] / 255)
    vis_h = min(hh, H - hy)          # rows of the hero that fall on screen
    vis_w = min(hw, W - hx)

    # Static background: wall, title band, board shadow. Desk strip is drawn in front of the hero.
    ref = clip[talk[0]].astype(np.float32)
    canvas = Image.new('RGB', (W, H), tuple(int(v) for v in ref[20:200, 1150:1270].reshape(-1, 3).mean(0)))
    dr = ImageDraw.Draw(canvas)
    dr.text((W // 2, SERIES_Y), script['series'], font=font(34, False), fill=(95, 88, 78), anchor='mm')
    dr.text((W // 2, TITLE_Y), script['top_title'], font=font(86), fill=(34, 32, 30), anchor='mm')
    bx, by, bs = BOARD
    shadow = Image.new('L', (W, H), 0)
    ImageDraw.Draw(shadow).rectangle((bx + 8, by + 12, bx + bs + 8, by + bs + 12), fill=110)
    shadow = np.asarray(shadow.filter(ImageFilter.GaussianBlur(14)), np.float32)[..., None] / 255
    bg = np.asarray(canvas, np.float32) * (1 - shadow * 0.5)
    desk = np.asarray(Image.fromarray(clip[talk[0]][640:715, 0:700]).resize((W, DESK_H), Image.LANCZOS), np.float32)
    # Desk front panel: the desk's own colour, shaded darker downward (tiled grain reads as repeated planks).
    rows = H - DESK_Y - DESK_H
    shade = np.linspace(0.72, 0.5, rows, dtype=np.float32)[:, None, None]
    bg[DESK_Y + DESK_H:] = desk.mean((0, 1)) * shade + np.random.default_rng(1).normal(0, 1.5, (rows, W, 3))

    boards = {s['id']: np.asarray(Image.open(wd / 'boards-raw' / f"{s['id']}.png").convert('RGB')
                                  .resize((bs, bs), Image.LANCZOS), np.float32) for s in scenes}

    spans = sentence_spans(wd / 'narration/narration.m4a', starts, [len(s['narration']) for s in scenes])
    caps = [c for k, s in enumerate(scenes) for (st, en), text in zip(spans[k], s['narration'])
            for c in caption_chunks(text, st, en)]
    cfont = font(64)
    cap_cache = {}

    def caption(text: str):
        if text not in cap_cache:
            layer = Image.new('RGBA', (W, H), (0, 0, 0, 0))
            d = ImageDraw.Draw(layer)
            ty = CAPTION_Y
            for line in wrap(text, cfont, W - 120)[:2]:
                d.text((W // 2, ty), line, font=cfont, fill=(255, 255, 255), stroke_width=6,
                       stroke_fill=(24, 22, 20), anchor='mt')
                ty += 80
            arr = np.asarray(layer, np.float32)
            cap_cache[text] = (arr[..., :3], arr[..., 3:] / 255)
        return cap_cache[text]

    total = int(round(duration * FPS))
    end_f = int(round(min(duration, a.max_seconds or duration) * FPS))
    speech = speech_mask(wd / 'narration/narration.m4a', total)
    cursor = Cursor(talk, idle, clip_fps * speed / FPS)

    def frame(f: int, i: int) -> np.ndarray:
        t = f / FPS
        k = max(j for j in range(len(ids)) if starts[j] <= t)
        img = bg.copy()
        brd = boards[ids[k]]
        if k > 0 and t - starts[k] < XFADE:
            w = (t - starts[k]) / XFADE
            brd = boards[ids[k - 1]] * (1 - w) + brd * w
        img[by:by + bs, bx:bx + bs] = brd
        rgb, al = heroes[i]
        reg = img[hy:hy + vis_h, hx:hx + vis_w]
        img[hy:hy + vis_h, hx:hx + vis_w] = reg * (1 - al[:vis_h, :vis_w]) + rgb[:vis_h, :vis_w] * al[:vis_h, :vis_w]
        img[DESK_Y:DESK_Y + DESK_H] = desk
        cur = next((c for c in caps if c[0] <= t < c[1] + 0.15), None)
        if cur:
            brgb, bal = caption(cur[2])
            img = img * (1 - bal) + brgb * bal
        return np.clip(img, 0, 255).astype(np.uint8)

    if a.stills:
        # Late in each scene the hero has had time to gesture; one frame per scene, side by side.
        times = [starts[k] + 0.7 * (starts[k + 1] - starts[k]) for k in range(len(ids))]
        sheet = Image.new('RGB', (360 * len(times), 640), 'white')
        f_needed = [int(t * FPS) for t in times]
        g = 0
        for k, f in enumerate(f_needed):
            while g < f:
                cursor.advance(bool(speech[g]))
                g += 1
            sheet.paste(Image.fromarray(frame(f, cursor.advance(bool(speech[f])))).resize((360, 640)), (360 * k, 0))
            g += 1
        (wd / 'review').mkdir(exist_ok=True)
        sheet.save(wd / 'review' / 'stills.jpg', quality=88)
        print(wd / 'review' / 'stills.jpg')
        return

    if a.still is not None:
        f = int(a.still * FPS)
        for g in range(f):
            cursor.advance(bool(speech[g]))
        Image.fromarray(frame(f, cursor.advance(bool(speech[f])))).save(wd / 'shorts-still.png')
        print(wd / 'shorts-still.png')
        return

    video = wd / 'shorts-video.mp4'
    proc = subprocess.Popen(['ffmpeg', '-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', f'{W}x{H}',
                             '-r', str(FPS), '-i', '-', '-c:v', 'libx264', '-preset', 'medium', '-crf', '18',
                             '-pix_fmt', 'yuv420p', '-movflags', '+faststart', str(video)], stdin=subprocess.PIPE)
    for f in range(end_f):
        proc.stdin.write(frame(f, cursor.advance(bool(speech[f]))).tobytes())
    proc.stdin.close()
    if proc.wait() != 0:
        raise SystemExit('ffmpeg failed')
    out = wd / 'final.mp4'
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', str(video), '-i', str(wd / 'narration/narration.m4a'),
                    '-map', '0:v', '-map', '1:a', '-c', 'copy', '-movflags', '+faststart', str(out)], check=True)
    video.unlink()
    (wd / 'captions.json').write_text(json.dumps([{'start': round(s, 3), 'end': round(e, 3), 'text': c}
                                                  for s, e, c in caps], ensure_ascii=False, indent=2) + '\n')
    print(out)


if __name__ == '__main__':
    main()
