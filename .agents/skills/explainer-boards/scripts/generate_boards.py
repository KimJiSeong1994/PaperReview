#!/usr/bin/env python3
"""Generate raw explainer boards with a Gemini image model (skips existing files).

Run from the repo root (needs GOOGLE_API_KEY; never print it):
  uvx --python 3.12 --with google-genai --with pillow python \
    .agents/skills/explainer-boards/scripts/generate_boards.py WORKDIR [--model M] [IDS...]
Board text comes from script.json, or from boards-overrides.json for that scene when present.
Output: WORKDIR/boards-raw/<id>.png. Run one scene per call when requests are slow.
"""
from __future__ import annotations

import argparse
import io
import json
import os
import time
from pathlib import Path

from google import genai
from google.genai import types
from PIL import Image

PROMPT = (
    "첨부 이미지와 똑같은 화풍·구도·색으로 새 장면을 그려 주세요. 16:9 가로 화면. "
    "왼쪽: 같은 아이보리 칠판과 나무 테두리. 오른쪽: 같은 흰 알파카(RESEARCH 머리띠, 회청색 책을 두 앞발로 안고 있음), 같은 자세. "
    "아래: 같은 나무 책상. 세피아·회청색 손그림, 종이 질감, 교육용 해설 분위기. "
    "참고 이미지에 있는 배지·메달·로고는 그리지 않습니다. 칠판에는 아래 지정한 문구 외 다른 글자를 넣지 않습니다. "
    "칠판 문구는 큰 굵은 검은 글씨로, 칠판 테두리 안에만 둡니다. 칠판 오른쪽 아래 구석(캐릭터 팔 근처)은 글자 없이 비워 둡니다. "
    "칠판 내용: "
)

# Shorts: a square chalkboard on its own; the character is composited later from the approved clip.
PROMPT_BOARD_ONLY = (
    "첨부 이미지의 칠판과 똑같은 화풍·색으로 칠판 하나만 그려 주세요. 정사각 화면을 칠판과 나무 테두리가 꽉 채웁니다. "
    "알파카·사람·손·책상·방 배경은 그리지 않습니다. 참고 이미지의 배지·로고는 그리지 않습니다. "
    "칠판에는 아래 지정한 문구 외 다른 글자를 넣지 않습니다. 칠판 내용: "
)


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument('workdir')
    p.add_argument('ids', nargs='*')
    p.add_argument('--model', default='gemini-3-pro-image')
    p.add_argument('--aspect', default='16:9', help='16:9 (긴 영상) 또는 1:1 (숏츠 칠판)')
    p.add_argument('--board-only', action='store_true', help='캐릭터 없이 칠판만 (숏츠)')
    a = p.parse_args()
    wd = Path(a.workdir)
    scenes = {s['id']: s for s in json.loads((wd / 'script.json').read_text())['scenes']}
    overrides_path = wd / 'boards-overrides.json'
    overrides = json.loads(overrides_path.read_text()) if overrides_path.exists() else {}
    master = json.loads((wd / 'manifest.json').read_text())['settings']['style_master']
    ref = Image.open(wd / master).convert('RGB')
    client = genai.Client(api_key=os.environ['GOOGLE_API_KEY'], http_options=types.HttpOptions(timeout=240000))
    out = wd / 'boards-raw'
    out.mkdir(exist_ok=True)
    for sid in a.ids or sorted(scenes):
        target = out / f'{sid}.png'
        if target.exists():
            print(f'{sid} skip', flush=True)
            continue
        started = time.time()
        r = client.models.generate_content(
            model=a.model,
            contents=[ref, (PROMPT_BOARD_ONLY if a.board_only else PROMPT)
                      + (overrides[sid] if sid in overrides else scenes[sid]['board'])],
            config=types.GenerateContentConfig(
                response_modalities=['IMAGE'],
                image_config=types.ImageConfig(aspect_ratio=a.aspect, image_size='2K')))
        data = next(part.inline_data.data for part in r.candidates[0].content.parts if part.inline_data)
        Image.open(io.BytesIO(data)).save(target)
        print(json.dumps({'id': sid, 'seconds': round(time.time() - started)}), flush=True)


if __name__ == '__main__':
    main()
