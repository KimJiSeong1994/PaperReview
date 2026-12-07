#!/usr/bin/env python3
"""Composite the master character panel onto raw boards and build lettering review sheets.

Run from the repo root:
  uvx --python 3.12 --with numpy --with pillow python \
    .agents/skills/explainer-boards/scripts/composite_panel.py WORKDIR [IDS...]
Inputs : boards-raw/<id>.png, settings.style_master, settings.geometry.board_seam
Outputs: boards/<id>.png (1280x720), review/board-text-<n>.jpg (2x2 sheets for reading)
Every board's right panel is pixel-identical to the master, so the character loop lines up.
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

SIZE = (1280, 720)


def board_tone(a: np.ndarray) -> np.ndarray:
    """Mean RGB of light chalkboard pixels (ink excluded) inside the board area."""
    region = a[60:520, 60:760]
    return region[region.min(axis=2) > 150].mean(axis=0)


def main() -> None:
    wd = Path(sys.argv[1])
    settings = json.loads((wd / 'manifest.json').read_text())['settings']
    s0, s1 = settings['geometry']['board_seam']
    master = Image.open(wd / settings['style_master']).convert('RGB').resize(SIZE, Image.LANCZOS)
    ramp = np.zeros((SIZE[1], SIZE[0]), np.uint8)
    ramp[:, s1:] = 255
    ramp[:, s0:s1] = np.linspace(0, 255, s1 - s0).astype(np.uint8)
    mask = Image.fromarray(ramp)

    ids = sys.argv[2:] or sorted(p.stem for p in (wd / 'boards-raw').glob('*.png'))
    # Image models sometimes drift the chalkboard tone (too cream/bright). Match every raw board's
    # background to the master's board background so scenes cut together without a flash.
    target = board_tone(np.asarray(master).astype(float))
    # Optional: union of the character clip's arm masks (saved by explainer-character as
    # assets/arm-union.npy). Dark ink under it is text the hand will cover at some point.
    # A board frame edge alone scores ~30-200; review anything above 150 visually.
    arm_path = wd / 'assets' / 'arm-union.npy'
    arm = np.load(arm_path) if arm_path.exists() else None
    (wd / 'boards').mkdir(exist_ok=True)
    (wd / 'review').mkdir(exist_ok=True)
    m_arr = np.asarray(master)[:, s1:].astype(float)
    for sid in ids:
        raw = Image.open(wd / 'boards-raw' / f'{sid}.png').convert('RGB').resize(SIZE, Image.LANCZOS)
        arr = np.asarray(raw).astype(float)
        tone = board_tone(arr)
        gain = target / tone
        if np.abs(gain - 1).max() > 0.04:
            arr = np.clip(arr * gain, 0, 255)
            raw = Image.fromarray(arr.astype(np.uint8))
            print(f'{sid} tone {tone.round().tolist()} -> {target.round().tolist()}')
        out = Image.composite(master, raw, mask)
        out.save(wd / 'boards' / f'{sid}.png')
        if arm is not None:
            ink = int(((np.asarray(out.convert('L')) < 90) & arm).sum())
            print(f'{sid} arm_ink={ink}' + ('  <- 손에 가려지는 글자 확인' if ink > 150 else ''))
        panel_mae = float(abs(np.asarray(out)[:, s1:].astype(float) - m_arr).mean())
        print(f'{sid} panel_mae={panel_mae:.2f}')

    for n in range(0, len(ids), 4):
        sheet = Image.new('RGB', (1800, 1300), 'white')
        draw = ImageDraw.Draw(sheet)
        for k, sid in enumerate(ids[n:n + 4]):
            crop = Image.open(wd / 'boards' / f'{sid}.png').crop((0, 0, 900, 620))
            x, y = (k % 2) * 900, (k // 2) * 650
            sheet.paste(crop, (x, y + 30))
            draw.text((x + 8, y + 6), sid, fill='red')
        sheet.save(wd / 'review' / f'board-text-{n // 4 + 1}.jpg', quality=90)
    print(f'review sheets: {(len(ids) + 3) // 4}')


if __name__ == '__main__':
    main()
