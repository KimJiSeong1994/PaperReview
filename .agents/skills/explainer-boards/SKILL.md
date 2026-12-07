---
name: explainer-boards
description: >
  Stage 2a of explainer-video. Generates one chalkboard image per storyboard scene with a
  Gemini image model, composites the shared master character panel so the alpaca is identical
  in every scene, and verifies the lettering. Use when making or fixing explainer boards.
---

# 2a단계: 장면 보드

선행: `storyboard` fresh. `python3 $M start WORKDIR boards`
(M=`.agents/skills/explainer-video/scripts/manifest.py`)

## 절차
1. 생성: `gemini-3-pro-image`, 입력 = 스타일 마스터 + 프롬프트, 16:9, 2K → `boards-raw/<id>.png`.
   프롬프트 골자: 첨부 이미지와 같은 화풍·구도·색 / 칠판 문구는 따옴표 안 철자 그대로 /
   지정 외 글자·배지·로고 금지 / 내용은 칠판 테두리 안, 오른쪽 아래 구석은 비움(팔 자리) / `board` 내용.
   그림 중심 문장을 함께 넣는다: "분필로 그린 큰 그림 하나가 칠판의 주인공. 글자는 따옴표로 지정한 짧은 라벨만, 문장은 쓰지 않음.
   강조는 붉은 분필 한 가지. 그림과 라벨은 칠판 위쪽 3분의 2, 가로 왼쪽 60~65% 안. 칠판 주변에 손·팔을 그리지 않음."
2. 패널 합성: 1280×720으로 줄이고 `geometry.board_seam`(x 812→842) 오른쪽을 스타일 마스터로 덮는다.
   모든 보드의 캐릭터 영역이 마스터와 같아야 캐릭터 합성이 이음새 없이 맞는다. → `boards/<id>.png`
3. 글자 검수: 보드 왼쪽(x 0~900) 2×2 시트를 만들어 `read`로 판독. 오탈자, 지정 외 문구·배지,
   칠판 밖 글자, 팔 자리(x 700~800, y 380~560)의 핵심 문구가 있으면 그 장면만 재생성.

숏츠는 `--aspect 1:1 --board-only`(캐릭터 없는 정사각 칠판)를 쓴다. 직접 부르지 말고
`explainer-shorts/scripts/shorts_boards.py`로 공통 배치 규칙을 붙여 생성한다.

## 재생성
- 보드만 고칠 때는 `script.json`을 건드리지 않는다(내레이션까지 stale이 됨). 대신 `boards-overrides.json`
  (`{"S05": "새 보드 지시"}`)에 장면별 지시를 쓰고 그 장면의 `boards-raw/<id>.png`만 지운 뒤 다시 생성한다.
  overrides 파일도 boards 출력에 넣는다.
- 요청이 오래 걸리면(이미지 1장 30~160초) 요청 타임아웃(240초)을 두고 장면 하나씩 돌린다.
- 대량 생성 후 `scripts/composite_panel.py WORKDIR [IDS]`로 합성·검수 시트를 만든다.

## 실패 패턴 (1·2편)
- 참조 이미지의 배지가 복사됨 → 배지 금지 문장.
- 출처 이름을 로고처럼 그림(가짜 상표) → "글자 상자만, 로고 금지".
- 칠판 톤이 파랗거나 주황으로 바뀜 → "참조와 같은 회색빛 아이보리, 검은 분필 글씨".
- 벤 다이어그램 안 글자가 깨짐 → 도형 안에는 글자 없이.
- 알파카가 칠판 쪽으로 팔을 뻗어 합성 이음새에 팔 조각이 남음 → "두 앞발 모두 책을 안음".
- 칠판 오른쪽 아래 문구가 캐릭터 손에 가려짐 → 그 구역은 그림만, 글자는 왼쪽 70% 안.
- 패널 합성을 빼면 장면마다 알파카가 달라짐.
- 칠판 색이 크림색으로 밝게 나옴(3편 S02·S10, 배경 232 대 197) → `composite_panel.py`가 마스터 칠판 색으로 자동 보정.
- 그림 속 개수가 라벨과 다름(3편 S04: "쿼리 8 · K/V 4"인데 그룹당 4개) → 연결 관계를 "원1·원2 → 상자1"처럼 명시.
- 같은 줄이 두 번 나옴(3편 S08) → "지정한 문구는 한 번만" 문장 추가.
- 손 가림은 보드만 보고는 놓친다 → 캐릭터 첫 프레임을 얹은 미리보기로 확인(긴 줄은 짧게 나눔).
- 줄글 칠판(장면당 60~80자, 문장형 줄 2~3개)은 "설명이 너무 줄글"로 거절됨 → 그림 1개 + 짧은 라벨로 재설계(6편 SkillOpt: 79자 → 24자).
- 그림 속 예시 표·격자에 모델이 가짜 숫자를 채움(6편 S09 "150·500") → "숫자는 쓰지 않음" 또는 원문 수치만 지정.
- 그림 개수가 지시와 다름(6편 S11 상자 9개, 지시 6개) → "정확히 N개(행×열)"로 지정.
- 순환 그림의 라벨이 단계처럼 읽힘(6편 S14) → 요약 키워드는 화살표 없이 나란히 둔다.
- 칠판 가장자리에 손을 그려 넣어 실제 팔과 겹침(6편 S14) → "칠판 주변에 손·팔을 그리지 않음".

## 완료
`python3 $M done WORKDIR boards --outputs boards --verify text_review=pass --note "..."`
검수 시트·`boards-raw`는 출력에서 제외(정리 대상).
