#!/usr/bin/env python3
"""Generate the square chalkboards of a Short (run from the repo root, plain python3).

  python3 .agents/skills/explainer-shorts/scripts/shorts_boards.py WORKDIR [IDS...] [--redo] [--dry-run]

Each scene's drawing comes from `board_content` in script.json, or from `boards-fixes.json`
({"S03": "새 그림 지시"}) when a board had to be fixed after review — fixes never touch script.json,
so narration does not go stale. The shared layout/style rules below are appended to every scene,
written to boards-overrides.json (machine-generated; do not edit by hand) and sent to
explainer-boards/generate_boards.py as 1:1 board-only images in boards-raw/.
"""
from __future__ import annotations

import argparse
import json
import subprocess
from pathlib import Path

GENERATE = '.agents/skills/explainer-boards/scripts/generate_boards.py'

# The hero stands in front of the board's lower right. Describe it as placement, never as a "구역"
# (the model then draws an empty box there).
LAYOUT = (' 모든 그림과 글씨는 칠판 위쪽 절반, 그리고 아래쪽 왼쪽에만 있습니다.'
          ' 칠판 오른쪽 아래와 맨 아래 가장자리는 아무것도 없는 매끈한 맨 칠판 면입니다.')
COLOR = ' 칠판 면은 참조 이미지와 같은 회색빛 아이보리입니다(초록·검정 칠판 금지).'
# Never give the model a percentage width ("왼쪽 60% 안"): it draws the boundary as a ruled line.
NO_EXTRA = (' 칠판을 나누는 선·구획선·안내선, 지정하지 않은 표·격자·테두리 상자, 흰 네모·글자 띠 배경은 그리지 않습니다.'
            ' 각 라벨은 한 번씩만 씁니다. 영어 문장이나 지정하지 않은 글자, 동물·사람 그림도 넣지 않습니다.')
STYLE = (' 정사각형 칠판 하나만 화면을 꽉 채웁니다(나무 테두리 포함). 캐릭터·책상·배경은 그리지 않습니다.'
         ' 분필로 그린 큰 그림 하나가 주인공이고, 글자는 장면 제목과 지정한 짧은 라벨만 씁니다. 문장 금지.'
         ' 회색빛 아이보리 칠판, 검은 분필, 강조는 붉은 분필 한 가지. 라벨은 크고 굵게. 로고 금지.'
         ' 지정한 라벨·숫자만, 각각 한 번씩.')


def compose(content: str) -> str:
    return content.strip() + LAYOUT + COLOR + NO_EXTRA + STYLE


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument('workdir')
    p.add_argument('ids', nargs='*')
    p.add_argument('--redo', action='store_true', help='지정한 장면의 boards-raw 이미지를 지우고 다시 생성')
    p.add_argument('--dry-run', action='store_true', help='조립한 지시만 출력')
    a = p.parse_args()

    wd = Path(a.workdir)
    scenes = {s['id']: s for s in json.loads((wd / 'script.json').read_text())['scenes']}
    fixes_path = wd / 'boards-fixes.json'
    fixes = json.loads(fixes_path.read_text()) if fixes_path.exists() else {}
    prompts = {}
    for sid, s in scenes.items():
        content = fixes.get(sid) or s.get('board_content') or ''
        if not content:
            raise SystemExit(f'{sid}: board_content 가 비어 있습니다')
        prompts[sid] = compose(content)
    (wd / 'boards-overrides.json').write_text(json.dumps(prompts, ensure_ascii=False, indent=2) + '\n')

    ids = a.ids or sorted(scenes)
    if a.dry_run:
        for sid in ids:
            print(f'[{sid}] {prompts[sid]}\n')
        return
    (wd / 'boards-raw').mkdir(exist_ok=True)
    for sid in ids:
        target = wd / 'boards-raw' / f'{sid}.png'
        if a.redo and target.exists():
            target.unlink()
        try:  # one board per call; a stuck request is retried by running the script again
            subprocess.run(['uvx', '--python', '3.12', '--with', 'google-genai', '--with', 'pillow', 'python', GENERATE,
                            str(wd), '--aspect', '1:1', '--board-only', sid], check=False, timeout=280)
        except subprocess.TimeoutExpired:
            print(f'{sid}: 280초 초과, 다시 실행하세요')


if __name__ == '__main__':
    main()
