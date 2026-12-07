#!/usr/bin/env python3
"""Scaffold a "논문 용어 1분" Short work folder (run from the repo root, plain python3).

  python3 .agents/skills/explainer-shorts/scripts/new_short.py artifacts/shorts-<term> \
      --source https://jiphyeonjeon.kr/blog/<slug> --term "KV 캐시" --number 3 \
      [--long-video artifacts/<slug>-video] [--title "KV 캐시, 뭐길래?"]

Creates the manifest (speed 1.4, TTS model, approved Flow clip as the hero), copies the style master
and the source article (from the long video's folder when given, else from the blog API), writes a
script.json skeleton to fill in, and starts the storyboard stage.
"""
from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import urllib.request
from pathlib import Path

MANIFEST = '.agents/skills/explainer-video/scripts/manifest.py'
APPROVED = Path('artifacts/search-agent-video')      # 1편: approved Flow clip and the alpaca style master
CHARACTER = {
    'clip': APPROVED / 'flow-full/flow-char-talk.mp4',
    'reference_board': APPROVED / 'boards/S06.png',  # the board the clip was generated on
    'talk': [4.0, 6.1667],
    'idle': [6.3333, 6.875],
}
TTS_MODEL = 'gemini-3.1-flash-tts-preview'
SCENES = [
    ('S01', '고리: 첫 문장에 용어, 놀라운 사실이나 질문'),
    ('S02', '한 줄 정의'),
    ('S03', '원리 1'),
    ('S04', '원리 2 또는 논문의 실제 숫자'),
    ('S05', '논문의 실제 숫자 (설명용 계산이면 "설명용 계산"과 가정 표시)'),
    ('S06', '정리 + "전체 설명은 아래 영상에서 볼 수 있습니다."'),
]


def manifest(*args: str) -> str:
    return subprocess.run(['python3', MANIFEST, *args], check=True, capture_output=True, text=True).stdout


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument('workdir')
    p.add_argument('--source', required=True, help='집현전 블로그 글 URL')
    p.add_argument('--term', required=True, help='숏츠가 설명할 용어')
    p.add_argument('--number', type=int, required=True, help='시리즈 번호 (references/series.md)')
    p.add_argument('--long-video', help='같은 글의 긴 영상 작업 폴더 (source.md와 검토된 콘티 재사용)')
    p.add_argument('--title', help='상단 질문 (기본: "<용어>, 뭐길래?")')
    a = p.parse_args()

    wd = Path(a.workdir)
    if (wd / 'manifest.json').exists():
        raise SystemExit(f'{wd} 에 이미 manifest.json 이 있습니다')
    for path in [CHARACTER['clip'], CHARACTER['reference_board'], APPROVED / 'assets/style-master.png']:
        if not path.exists():
            raise SystemExit(f'승인 자산이 없습니다: {path}')
    slug = a.source.rstrip('/').split('/')[-1]
    manifest('init', str(wd), '--slug', f'{slug}-short', '--source', a.source,
             '--title', f'1분 논문 용어: {a.term}', '--speed', '1.4')
    char = {k: (str(v.resolve()) if isinstance(v, Path) else v) for k, v in CHARACTER.items()}
    manifest('set', str(wd), f'settings.tts.model={json.dumps(TTS_MODEL)}',
             *[f'settings.character.{k}={json.dumps(v)}' for k, v in char.items()])
    (wd / 'assets').mkdir(exist_ok=True)
    shutil.copy(APPROVED / 'assets/style-master.png', wd / 'assets/style-master.png')

    if a.long_video:
        lv = Path(a.long_video)
        for name in ['source.md', 'source-deep.md']:
            if (lv / name).exists():
                shutil.copy(lv / name, wd / name)
    else:
        url = f'https://jiphyeonjeon.kr/api/blog/posts/{slug}'
        post = json.loads(urllib.request.urlopen(url, timeout=30).read())
        (wd / 'source.md').write_text(post['content'])
        if post.get('deep_content'):
            (wd / 'source-deep.md').write_text(post['deep_content'])

    skeleton = {
        'source': a.source,
        'format': 'shorts-1080x1920',
        'series': f'논문 용어 1분 #{a.number}',
        'top_title': a.title or f'{a.term}, 뭐길래?',
        'source_title': '',
        'source_scope': '근거 글과 (있다면) 검토된 긴 영상 콘티의 장면 번호',
        'pronunciations': {},
        'scenes': [{'id': sid, 'title': '', 'purpose': role, 'board_content': '', 'board_text': [],
                    'narration': [], 'notes': ''} for sid, role in SCENES],
    }
    (wd / 'script.json').write_text(json.dumps(skeleton, ensure_ascii=False, indent=2) + '\n')
    note = f'숏츠 #{a.number} {a.term}. 근거 {a.source}' + (f', 긴 영상 {a.long_video}' if a.long_video else '')
    manifest('log', str(wd), '--kind', 'decision', '--text', note)
    manifest('start', str(wd), 'storyboard')
    print(f'{wd} 준비 완료: script.json 을 채운 뒤 critic 검토 (SKILL.md 2단계)')


if __name__ == '__main__':
    main()
