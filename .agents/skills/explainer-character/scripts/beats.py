"""Sentence-timed board overlays ("beats") for 1280x720 explainer videos.

A beat appears when its narration sentence starts, so the board changes every few seconds
instead of once per scene (signaling + segmenting). Beats live in WORKDIR/beats.json, outside
script.json, so placing them never invalidates the storyboard or narration digests:

  {"S01": [{"line": 1, "type": "number", "big": "3840", "lines": ["HMMT 2026 #6"], "at": [520, 70]}],
   "S02": [{"line": 2, "type": "circle", "box": [300, 180, 420, 260]}],
   "S04": [{"line": 1, "type": "figure", "src": "data/blog/figures/x.png", "crop": [0, 0, 1209, 440],
            "width": 640, "at": [70, 120], "caption": "Figure 3 · Pappu et al. (2026)"}],
   "S06": [{"line": 1, "type": "rows", "rows": [["48.8%", "가장 강한 팀원"]], "at": [480, 230]}],
   "S03": [{"line": 2, "type": "code", "text": "divergence_reconciliation", "at": [80, 420]}]}

`line` is the narration index inside the scene; its start time comes from timing.json
`line_starts` (written by build_narration.py). Optional `delay` shifts the start in seconds.
Cards rise 10 px and fade in over 0.35 s; circles are drawn as red chalk over 0.6 s. Everything
stays until the scene ends, or fades out when line `until` starts (use it to replace a card with
the next one in the same spot).
Keep beats off the arm area (x > 700 and y > 380): the character is composited on top.
"""
from __future__ import annotations

import json
import math
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

FONT = '/System/Library/Fonts/AppleSDGothicNeo.ttc'
MONO = '/System/Library/Fonts/Menlo.ttc'
INK, RED, MUTED = (32, 51, 58), (173, 76, 59), (92, 88, 80)
PAPER = (250, 247, 239)
FADE, RISE, DRAW = 0.35, 10, 0.6


def font(size: int, bold: bool = True) -> ImageFont.FreeTypeFont:
    return ImageFont.truetype(FONT, size, index=6 if bold else 2)


def _card(body: Image.Image, pad: int = 16) -> np.ndarray:
    """Paper card with a soft drop shadow, returned as RGBA float array."""
    w, h = body.width + 2 * pad, body.height + 2 * pad
    sh = 10
    out = Image.new('RGBA', (w + 2 * sh, h + 2 * sh), (40, 32, 24, 0))
    shadow = Image.new('L', out.size, 0)
    ImageDraw.Draw(shadow).rounded_rectangle((sh + 4, sh + 6, sh + w + 4, sh + h + 6), 10, fill=120)
    out.putalpha(shadow.filter(ImageFilter.GaussianBlur(6)))
    paper = Image.new('RGBA', (w, h), (0, 0, 0, 0))
    ImageDraw.Draw(paper).rounded_rectangle((0, 0, w - 1, h - 1), 10, fill=PAPER + (255,), outline=(205, 196, 180, 255), width=2)
    paper.alpha_composite(body.convert('RGBA'), (pad, pad))
    out.alpha_composite(paper, (sh, sh))
    return np.asarray(out, np.float32)


def _text_block(items: list) -> Image.Image:
    """items: (text, font, fill, gap_after)."""
    probe = ImageDraw.Draw(Image.new('RGB', (1, 1)))
    boxes = [probe.textbbox((0, 0), t, font=f) for t, f, _, _ in items]
    w = max(b[2] for b in boxes)
    h = sum(b[3] + g for b, (_, _, _, g) in zip(boxes, items))
    img = Image.new('RGBA', (w, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    y = 0
    for (t, f, fill, g), b in zip(items, boxes):
        d.text((0, y), t, font=f, fill=fill)
        y += b[3] + g
    return img


def render_card(beat: dict, root: Path) -> np.ndarray:
    kind = beat['type']
    if kind == 'number':
        items = [(beat['big'], font(beat.get('size', 64)), RED, 8)]
        items += [(s, font(24, False), INK, 6) for s in beat.get('lines', [])]
        return _card(_text_block(items))
    if kind == 'rows':
        vf, lf = font(beat.get('size', 34)), font(beat.get('label_size', 24), False)
        probe = ImageDraw.Draw(Image.new('RGB', (1, 1)))
        vw = max(probe.textbbox((0, 0), v, font=vf)[2] for v, _ in beat['rows'])
        lw = max(probe.textbbox((0, 0), label, font=lf)[2] for _, label in beat['rows'])
        title = beat.get('title')
        th = 40 if title else 0
        tw = probe.textbbox((0, 0), title, font=font(24))[2] if title else 0
        rh = beat.get('size', 34) + 16
        img = Image.new('RGBA', (max(vw + 18 + lw, tw), th + rh * len(beat['rows'])), (0, 0, 0, 0))
        d = ImageDraw.Draw(img)
        if title:
            d.text((0, 0), title, font=font(24), fill=MUTED)
        for i, (v, label) in enumerate(beat['rows']):
            y = th + i * rh
            d.text((0, y), v, font=vf, fill=RED if i in beat.get('accent', []) else INK)
            d.text((vw + 18, y + (rh - 16) * 0.28), label, font=lf, fill=INK)
        return _card(img)
    if kind == 'code':
        f = ImageFont.truetype(MONO, beat.get('size', 26))
        items = [(beat['text'], f, INK, 4)]
        if beat.get('caption'):
            items.append((beat['caption'], font(20, False), MUTED, 0))
        return _card(_text_block(items), pad=12)
    if kind == 'figure':
        src = Image.open(root / beat['src']).convert('RGB')
        if beat.get('crop'):
            src = src.crop(tuple(beat['crop']))
        w = beat['width']
        fig = src.resize((w, round(src.height * w / src.width)), Image.LANCZOS)
        cap = _text_block([(beat['caption'], font(18, False), MUTED, 0)])
        body = Image.new('RGBA', (w, fig.height + 10 + cap.height), PAPER + (255,))
        body.paste(fig, (0, 0))
        body.alpha_composite(cap, (0, fig.height + 10))
        return _card(body, pad=12)
    raise ValueError(f'unknown beat type {kind}')


def _chalk_ellipse(box: list, progress: float, size: tuple) -> np.ndarray:
    """Red chalk ellipse drawn clockwise up to `progress` (0..1); returns alpha mask (H, W)."""
    x0, y0, x1, y1 = box
    cx, cy, rx, ry = (x0 + x1) / 2, (y0 + y1) / 2, (x1 - x0) / 2, (y1 - y0) / 2
    n = max(2, int(120 * progress))
    pts = []
    for i in range(n + 1):
        a = -math.pi * 0.6 + 2.15 * math.pi * progress * i / n   # slight overshoot, like a hand-drawn loop
        wob = 1 + 0.025 * math.sin(5 * a)
        pts.append((cx + rx * wob * math.cos(a), cy + ry * wob * math.sin(a)))
    m = Image.new('L', size, 0)
    ImageDraw.Draw(m).line(pts, fill=255, width=6, joint='curve')
    return np.asarray(m.filter(ImageFilter.GaussianBlur(0.7)), np.float32) / 255


class SceneBeats:
    """Precomputed overlays for one scene; `apply` composites them at a scene-local time."""

    def __init__(self, beats: list, line_starts: list, root: Path):
        self.items = []
        for b in beats:
            t0 = line_starts[b['line']] + b.get('delay', 0.0)
            t1 = line_starts[b['until']] if 'until' in b else float('inf')
            if b['type'] == 'circle':
                self.items.append(('circle', t0, t1, b['box'], None))
            else:
                self.items.append(('card', t0, t1, tuple(b['at']), render_card(b, root)))

    def times(self) -> list:
        return sorted(t for _, t, _, _, _ in self.items)

    def apply(self, img: np.ndarray, local: float) -> np.ndarray:
        for kind, t0, t1, where, card in self.items:
            dt = local - t0
            if dt <= 0 or local >= t1 + FADE:
                continue
            out = 1.0 if local < t1 else 1 - (local - t1) / FADE
            if kind == 'circle':
                a = _chalk_ellipse(where, min(1.0, dt / DRAW), (img.shape[1], img.shape[0]))[..., None] * out
                img = img * (1 - a) + np.array(RED, np.float32) * a
                continue
            p = min(1.0, dt / FADE)
            ease = (1 - (1 - p) ** 3) * out
            x, y = where[0] - 10, where[1] - 10 + round(RISE * (1 - ease))   # card arrays include a 10 px shadow margin
            h, w = card.shape[:2]
            ys, xs = slice(max(y, 0), min(y + h, img.shape[0])), slice(max(x, 0), min(x + w, img.shape[1]))
            c = card[ys.start - y:ys.stop - y, xs.start - x:xs.stop - x]
            al = c[..., 3:] / 255 * ease
            img[ys, xs] = img[ys, xs] * (1 - al) + c[..., :3] * al
        return img


def load(wd: Path, timing: dict, root: Path) -> dict:
    """scene id -> SceneBeats, or {} when WORKDIR/beats.json does not exist."""
    path = wd / 'beats.json'
    if not path.exists():
        return {}
    spec = json.loads(path.read_text())
    ls = timing.get('line_starts')
    if spec and not ls:
        raise SystemExit('beats.json 이 있지만 timing.json 에 line_starts 가 없습니다 (build_narration.py 재실행)')
    starts = dict(zip(timing['scene_ids'], timing['scene_starts']))
    out = {}
    for sid, beats in spec.items():
        n = len(ls[sid])
        bad = [b['line'] for b in beats if not 0 <= b['line'] < n]
        if bad:
            raise SystemExit(f'{sid}: 없는 문장 번호 {bad} (문장 {n}개)')
        out[sid] = SceneBeats(beats, [t - starts[sid] for t in ls[sid]], root)
    return out
