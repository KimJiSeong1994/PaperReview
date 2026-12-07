---
name: explainer-character
description: >
  Stage 3 of explainer-video. Produces the animated alpaca layer: reuse an approved Google
  Flow clip or generate one (budget check, one test, user approval), select clean talk/idle
  ranges, and loop-composite it over every board driven by narration speech intervals.
  Use when animating the explainer character or fixing mouth/eye/arm problems.
---

# 3단계: 캐릭터 애니메이션

선행: `boards`, `narration` fresh. `python3 $M start WORKDIR character`

## 1. 클립 결정
- **재사용 우선**: `artifacts/search-agent-video/flow-full/flow-char-talk.mp4`는 승인된 클립이다
  (talk 4.0~6.1667초, idle 6.3333~6.875초, 기준 보드 = 1편 S06). 스타일 마스터가 같으면 크레딧 0으로 쓸 수 있다.
  재사용 시 기준 보드도 그 프로젝트의 `boards/S06.png` 경로로 지정한다(팔 마스크 계산 기준).
- 새로 만들 때만 Flow 사용(`references/flow-browser.md`). 먼저 잔여 크레딧·1회 비용을 읽고 `log --kind budget`.

## 2. 새 클립 생성 규칙
- Veo 3.1 Fast, 8초, 프레임 모드, x1, 시작 프레임 = 이번 프로젝트 보드 1장.
- 프롬프트 필수 문장: "눈 사이의 둥근 원은 주둥이, 그 안의 코와 이어진 W 미소가 유일한 입. 입 움직임은 원 안에서만.
  원 아래 턱·목 털은 끊기지 않음. 눈은 계속 뜸. 몸짓은 오른쪽 영역 안에서. 칠판·글자·카메라 고정."
- 시험 1개 → 사용자 승인 → 필요 시 추가. 편집기 모드 "수정"은 1편에서 실패 — 원본 이미지에서 새로 생성.

## 3. 검수와 구간 선택
- 0.25~0.5초 간격 얼굴 확대(`geometry.face_box`)·전신(`body_box`) 시트를 `read`로 판독.
- 버릴 것: 눈 감김·번짐, 목에 생긴 입, 칠판 글자 변형. 쓸 것: 눈 뜨고 주둥이 안 입이 움직이는 talk 구간,
  같은 자세에 입을 다문 idle 구간(이어지는 자세여야 전환이 매끄럽다).
- `set settings.character.clip=... reference_board=... talk=[s,e] idle=[s,e]`

## 4. 합성
```bash
uvx --python 3.12 --with numpy --with pillow --with scipy python \
  .agents/skills/explainer-character/scripts/compose_character.py WORKDIR [--max-seconds 20]
```
- 발화 중엔 talk 구간 안에서 왕복, 쉼에는 원본의 연속 프레임을 따라 idle로 이동. 두 자세를 섞지 않으므로
  팔이 겹쳐 보이지 않는다(2편: 렌더 프레임과 실제 Flow 프레임 최대 거리 1.57). 장면 경계 0.3초 페이드. 영상만 출력.
- 팔은 오른쪽 영역과 이어진 성분 + 4px 윤곽 띠만 합성 → 다른 보드에 기준 보드 글자가 비치지 않는다.
- 한계: 입 모양은 음소 단위로 내레이션과 맞지 않는다. 모든 장면이 같은 동작 반복.
  1편 클립은 손끝이 S06의 "결과 묶음 채점" 글자와 닿아 있어 손끝에 글자 조각 몇 픽셀이 남는다.
  새 클립을 만들 때는 **손이 닿는 칠판 오른쪽 아래가 비어 있는 보드**를 시작 프레임으로 쓴다.
- 검수: 장면별 손 주변(x 560~960, y 300~600) 확대 시트로 글자 가림을 본다. 핵심 문구가 가려지면
  그 보드를 재생성한다(2편 S05·S08).

## 5. 문장 단위 화면 갱신 (`beats.json`, 선택)
근거: `artifacts/video-style-review/report.md`(고조회 리뷰는 3.5~7.5초마다 화면 갱신, 우리는 장면당 1회)와
`artifacts/self-organizing-agent-teams-video/research-hooks-visuals.md`(signaling·segmenting 메타분석).
- `WORKDIR/beats.json`이 있으면 `compose_character.py`가 문장 시작 시각(`timing.json`의 `line_starts`,
  `build_narration.py`가 기록)에 칠판 위 카드를 띄운다. 형식·종류는 `scripts/beats.py` 머리말:
  `number`(큰 숫자 카드), `rows`(값·설명 표 카드), `code`(코드 식별자), `figure`(논문 원도판 + 출처 캡션),
  `circle`(붉은 분필 동그라미, 0.6초 동안 그려짐). 카드는 0.35초 동안 떠오르며 장면 끝까지 남는다.
- `script.json` 밖에 두므로 위치를 고쳐도 storyboard·narration이 stale이 되지 않는다. 고친 뒤 이 단계만 다시 렌더.
- 보드 생성 후 위치를 확정한다: 카드는 보드 그림의 빈 곳(콘티에서 "칠판 오른쪽 위는 맨 칠판 면"으로 비워 둠),
  팔 자리(x > 700, y > 380) 밖. 원도판 카드는 그림을 덮어도 되지만 출처 캡션은 필수.
- 카드 안의 숫자·문구는 원문 수치만 쓴다(칠판 생성과 같은 규칙). 숫자 오탈자를 피하려고 수치는 생성 칠판보다 카드에 둔다.
- 목표: 칠판 내용 갱신 간격 중앙값 ≤ 8초(장면 경계 + 카드 등장 시각 기준).

## 완료
`python3 $M done WORKDIR character --outputs character/character-video.mp4 --verify clip=reuse|new credits_spent=<n>`
최종본 검증 뒤 `python3 $M release WORKDIR character character/character-video.mp4`로 지운다(삭제해도 fresh 유지).
