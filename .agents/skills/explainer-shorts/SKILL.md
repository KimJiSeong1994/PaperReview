---
name: explainer-shorts
description: >
  Makes a "논문 용어 1분" YouTube Short (1080x1920, 45~55 s) that explains one key term from a 집현전
  blog post: one classroom shot where the alpaca hero stands in front of a square chalkboard and points
  at it, a fixed question at the top and captions in the lower-middle. Reuses the explainer-* pipeline
  (manifest, critic-reviewed script, Gemini boards, TTS narration) and the approved Flow clip, so it
  costs about 6 board images and ~10 TTS lines, no Flow credits. Use for 숏츠, Shorts, 용어 설명 세로 영상.
---

# 논문 용어 숏츠

근거: `references/research.md`(반응 좋은 용어 설명 숏츠 13편 분석 + 사용자 피드백). 시리즈 번호와 후보:
`references/series.md`. 업로드 문구: `references/upload.md`. 긴 영상 파이프라인 규칙(`explainer-video`)을 따르고,
여기서는 숏츠에만 다른 점을 적는다.

```
new_short ─> script.json ─> critic ─┬─> shorts_boards ──┐
                                    └─> narration ───────┴─> compose_shorts (--stills → 전체) ─> qa_shorts ─> 보고
```
명령은 모두 저장소 루트에서 실행한다. `S=.agents/skills/explainer-shorts/scripts`, `M=.agents/skills/explainer-video/scripts/manifest.py`.

## 1. 작업 폴더
```bash
python3 $S/new_short.py artifacts/shorts-<term> --source https://jiphyeonjeon.kr/blog/<slug> \
  --term "<용어>" --number <n> [--long-video artifacts/<slug>-video] [--title "<용어>, 뭐길래?"]
```
manifest(1.4배속, TTS 모델, 승인 Flow 클립을 주인공으로), 스타일 마스터, 근거 글, `script.json` 뼈대를 만들고
storyboard 단계를 시작한다. 같은 글의 긴 영상이 있으면 `--long-video`로 그 `source.md`를 쓰고 검토된 콘티를 참고한다.

## 2. 대본 `script.json`
- 최상위: `series`("논문 용어 1분 #n"), `top_title`(질문형, 86px로 한 줄 — 14자 안팎), `source_scope`, `pronunciations`.
- 장면 6개: 고리(첫 문장에 용어) → 정의 → 원리 1~2 → 논문 실제 숫자 → 정리 + "전체 설명은 아래 영상에서 볼 수 있습니다."
- 장면마다 `narration` 1~2문장, 합계 **250~300음절**(1.4배속 약 45~53초). 처음 쓴 안은 대개 길다(KV 393, MTP 399음절 → 줄임).
- `board_content`: 그림 하나 + 따옴표 라벨. 문장 금지. 개수·연결은 "정확히 N개, 1·2번이 네모 1에"처럼.
  비율은 길이 대신 개수로("같은 블록 4개 대 1개"). 레이아웃 문구는 쓰지 않는다(3단계 스크립트가 붙인다).
- `board_text`: 칠판에 들어갈 라벨 목록(검수용). `pronunciations`: 숫자·영문 약어 → 한글 읽기, 긴 키부터 치환되는지 확인.
- 원문 규칙 그대로: 원문 수치만, 설명용 계산은 "설명용 계산"과 가정 표시, 서로 다른 실험(예: 13B 정답률과 7B 속도)을
  한 문장으로 묶지 않음, 리뷰어 판단 금지.
- **독립 critic**(task, agent `architect`)에 `script.json`, `source.md`, 긴 영상 콘티를 주고 사실·과장·실험 혼합·칠판 왜곡·발음을
  본다. 줄이면서 생긴 오해(크기 이분법, 지표 이름 누락, 비교 기준 누락)가 주로 걸린다. 반영 내용을 `storyboard.md` 검토 절에 남긴다.
```bash
python3 $M done WORKDIR storyboard --outputs source.md script.json storyboard.md --verify critic=<판정>-applied scenes=6 format=shorts
```
사용자가 제작까지 요청했으면 critic 반영 후 바로 진행한다. "콘티만"이면 여기서 멈추고 보고한다.

## 3. 칠판
```bash
python3 $M start WORKDIR boards
python3 $S/shorts_boards.py WORKDIR                 # 전체. 장면 지정·--redo·--dry-run 가능
```
`board_content`에 공통 규칙(알파카 자리 비우기, 칠판 색, 지정 외 표·격자·글자·동물 금지, 그림 중심 스타일)을 붙여
1:1·칠판 단독으로 생성한다. 검수 후 고칠 장면은 **`boards-fixes.json`**(`{"S03": "새 그림 지시"}`)에 쓰고
`--redo S03` — `script.json`을 고치면 내레이션까지 stale이 된다.

## 4. 내레이션
긴 영상과 같다: `tts.py` → `build_narration.py` → `verify_narration.py`(잡음·클리핑·장면 음량·전사).
낮은 전사 점수는 개별 전사로 표기 차이만인지 확인하고 `--accept`, 사유를 `verify.json`에 남긴다.

## 5. 합성과 검수
```bash
uvx --python 3.12 --with numpy --with pillow --with scipy python $S/compose_shorts.py WORKDIR --stills   # review/stills.jpg
uvx --python 3.12 --with numpy --with pillow --with scipy python $S/compose_shorts.py WORKDIR            # final.mp4, captions.json
uvx --python 3.12 --with numpy --with pillow --with scipy python $S/qa_shorts.py WORKDIR                # preview.jpg, report.json
```
- `--stills`(장면마다 한 장)를 `read`로 보고 다음을 확인한 뒤 전체 렌더:
  칠판 오탈자·지어낸 글자·빈 상자·격자, 개수, 알파카에 가린 라벨(귀·머리 위치), 자막 끊김.
  가린 라벨은 `boards-fixes.json`에서 위로 옮기거나 줄을 나눠 재생성.
- `qa_shorts.py`: 음성 = 검증본, 길이, 장면별 칠판 일치, 장면마다 알파카 움직임, 자막 조각 길이. 실패하면 종료 코드 1.
```bash
python3 $M start WORKDIR character; python3 $M done WORKDIR character --outputs final.mp4 --verify hero=outline-flood-matte credits_spent=0
python3 $M start WORKDIR assembly;  python3 $M done WORKDIR assembly --outputs final.mp4 captions.json preview.jpg report.json --verify <qa 값>
```

## 6. 보고·업로드·정리
- 보고: 결과 먼저, 장면표(시각·칠판·내용), critic 반영, 재생성 이유, QA 값. 사람이 보지 않았다는 점을 밝힌다.
- 업로드 문구는 `references/upload.md`. 관련 영상에 긴 영상 연결을 안내한다. `references/series.md`를 갱신한다.
- 정리: `narration/lines`, `review/`, `shorts-still.png`, `/tmp` 임시 파일. 남길 것: `final.mp4`, `script.json`,
  `storyboard.md`, `boards-raw/`, `boards-fixes.json`, `boards-overrides.json`, `narration/narration.m4a`·`timing.json`·`verify.json`,
  `captions.json`, `preview.jpg`, `report.json`, `manifest.json`.

## 화면 (compose_shorts.py 상수) — 한 장면의 교실
- 상단: 시리즈명(34px, y 92) + 질문(86px, y 165). 칠판 826px 정사각(x 88, y 238).
- 주인공: 승인 클립에서 알파카만 따낸다. 대략적인 영역을 먼저 잡고 그 바깥에서 출발해 검은 외곽선까지만
  배경을 채운다(몸·팔 경계에 직선 이음새 없음). 앞발이 걸친 칠판 글자·선은 클립 내내 움직이지 않으므로
  클립 전체 중앙값과 같은 픽셀을 지운다. 0.929배, 칠판 오른쪽 아래 앞(x 415, y 678), 앞발이 칠판에 닿음.
- 책상: 윗면을 몸 아래 끝보다 8px 높게(y 1214) 그려 잘린 아래쪽을 가린다. 앞판은 책상 색 그러데이션.
- 자막: 하중단(y 1328, 화면 높이 69~78%), 흰 글씨·검은 테두리 64px. 한 줄 안의 문장(마침표)에서 먼저
  끊고, 문장을 14자 단위로(7자 이하 꼬리는 앞에 붙임). 문장 길이 안에서 글자 수 비례로 시간 배분,
  문장 경계는 내레이션의 디지털 무음. 화면 맨 아래는 숏츠 제목·채널명이 덮으므로 비워 둔다.

## 7. 경험 루프 (evokg)
- **시작할 때 번들을 읽는다.** 읽기만 하는 명령이다. 이전 숏츠에서 critic·사용자·`qa_shorts.py`가 잡은 오류와 통과한 접근이 나온다.
```bash
EVOKG="$HOME/git/PaperReviewAgent/tools/evokg.py"
STORE="${EVOKG_HOME:-$HOME/Library/Mobile Documents/com~apple~CloudDocs/PaperWiki/PaperWiki/evokg}"
python3 "$EVOKG" --store "$STORE" bundle --task-type explainer-shorts --query "<이번 숏츠 한두 문장>"
```
- **판정이 나온 뒤 기록한다.** critic 판정, 사용자 지적, `qa_shorts.py` 결과가 나오면 `evokg` 스킬의 절차대로 실패·성공 노트를 남긴다(`--task-type explainer-shorts --skill explainer-shorts`). 칠판 이미지 자체의 문제는 `--task-type explainer-video --skill explainer-boards`로 남긴다.
- 아래 "실패 패턴"은 이 스킬의 제작 요령이다. evokg에는 채점 주체와 근거 파일이 있는 사건만 남긴다.

## 실패 패턴
- 알파카를 네모 배경째 잘라 붙이면 작고 상자처럼 보임 → "메인 히어로가 나와야" 피드백. 배경을 떼고 크게.
- 칠판 아래에 알파카를 따로 세우고 말풍선을 붙이면 "설명과 hero가 따로 논다" → 칠판 앞에 서서 앞발로
  가리키는 한 장면으로. 칠판은 알파카 자리를 비워 생성.
- 자막을 화면 아래(82%)에 두면 보기 불편 → 하중단(69~78%)으로. 교실 묶음을 0.86배로 줄여 올림.
- 몸은 벽 채우기, 팔은 참조 보드 차이로 따로 따내면 두 영역 경계가 세로로 거칠게 잘림("캐릭터가 짤려 있어")
  → 외곽선 기준 하나의 채우기로. 책상은 몸 끝보다 조금 높게.
- 칠판 지시에 "구역"이라고 쓰면 그 자리에 빈 상자를 그림 → "위쪽 절반과 아래쪽 왼쪽에만, 오른쪽 아래 4분의 1은
  매끈한 맨 칠판 면"처럼 배치로 설명(`shorts_boards.py` 공통 문구).
- 칠판 지시에 "가로 왼쪽 60% 안"처럼 퍼센트 폭을 쓰면 그 경계를 세로·가로 구획선으로 그림(에이전트 스킬 S02·S03)
  → "칠판 위쪽 절반의 왼쪽에"처럼 말로 설명하고 구획선 금지(공통 문구). 라벨 줄이 길면 알파카 자리로 넘침 → 짧게.
- 한 단어를 여러 번 쓰거나("좋아질 때만 채택" 두 번) 라벨 뒤에 흰 네모를 깔 때가 있음 → "각 라벨은 한 번씩만", "흰 네모·글자 띠 금지".
- 로봇·문서가 오가는 그림으로 "A의 스킬을 B가 받음"을 그리게 하면 방향이 뒤바뀜 → 글자와 화살표만("27B 스킬 → 9B").
- Gemini TTS는 모델당 하루 100회 한도(`GenerateRequestsPerDayPerProjectPerModel`). 숏츠 한 편 약 9문장이고 재생성까지 치면 하루 긴 영상 한 편 + 숏츠 두세 편이 한계.
  다른 TTS 모델로 바꾸면 목소리가 달라지므로 기다렸다 이어서 한다. 한도가 걸리면 manifest에 `blocked`로 남긴다.
- 생성 후 알파카 자리를 프로그램으로 지우면 경계에 걸친 그림(KV S04 네 번째 네모)까지 지움 → 쓰지 않고 재생성.
- 막대 길이로 4:1을 그리게 하면 배경 트랙·눈금이 생겨 비율이 틀어짐 → 같은 블록 4개 대 1개로.
- 지어낸 글자("작간 구매"), 영어 문구("Shared Body above Head"), 알파카 그림, 표 격자가 들어감 → 금지 문구 + 재생성.
- 붉은 라벨이 알파카 귀 높이(칠판 세로 55~65%)에 있으면 가려짐 → 라벨을 위로, 줄을 나눠 짧게.
- 자막 끊기가 길면 한 단어만 남는 조각("참고합니다.", "낮아졌습니다.") → 14자 단위, 7자 이하 꼬리는 앞에 붙임.
- 한 내레이션 줄에 두 문장이면 "합니다. 중간 정답은"처럼 끝과 시작이 섞임 → 마침표에서 먼저 끊음.
- 책상 앞판을 나무결 타일로 채우면 같은 판자가 반복돼 보임 → 단색 그러데이션.
- `script.json`에서 칠판 라벨만 고쳐도 storyboard·narration digest가 바뀌어 stale → 칠판 수정은 `boards-fixes.json`으로.
  이미 고쳤다면 내레이션 문장이 그대로인지 확인하고 storyboard·narration을 다시 `done`.
