---
name: explainer-storyboard
description: >
  Stage 1 of explainer-video. Deeply analyzes a source article (and the code it describes),
  then writes the scene-by-scene storyboard (콘티): script.json with board text, narration,
  character action and timing, plus a human-readable storyboard.md, reviewed by an
  independent critic. Use for 콘티, 대본, storyboard, or script work on an explainer video.
---

# 1단계: 원문 분석과 콘티

선행: 없음. 시작 전 `manifest.py show WORKDIR`로 작업 폴더를 확인한다(없으면 `explainer-video`의 init).

## 1. 원문 확보와 심층 분석
1. 블로그 글은 API 원문을 저장한다: `curl -s https://jiphyeonjeon.kr/api/blog/posts/<slug> > WORKDIR/source.json`, 본문을 `source.md`로.
2. 다음을 표로 정리한다(`storyboard.md` 앞부분):
   - **질문**: 글이 시작에서 던지는 질문.
   - **문제 목록**: 글이 제기한 문제 각각과, 그것을 해결하는 절(problem→payoff).
   - **메커니즘**: 수치·임계값·공식(원문 그대로).
   - **한계·향후 과제**.
   - **원문 주장 점검**: 일반적으로 성립하지 않을 수 있는 주장은 "원문은 ~라고 설명합니다"로 귀속할 목록.
   - **현재 코드와의 차이**: 글이 코드를 설명하면 `search`로 해당 코드를 찾아 대조한다. 영상은 **원문 기준**으로 설명하고, 차이는 콘티 메모에만 남긴다(영상에 넣을지 사용자 결정).

## 2. 구성 원칙 (1편 검토에서 도출)
- **개념 단위 장면**, 장면당 2~4문장. 8초 같은 제작 단위로 문장을 자르지 않는다.
- 흐름: 질문 → 문제·원인 → 첫 시도의 한계 → 해결 아이디어 → 메커니즘(단계별) → 결과 → 한계·향후 → 정리.
- 제기한 문제마다 해결 장면을 지정하고, 해결 장면 첫 문장에서 그 문제를 다시 부른다.
- 용어는 처음 쓸 때 정의한다(예: Jaccard = 두 집합의 겹치는 비율). 코드 식별자는 낭독하지 말고 보드에만.
- 가상 사례 금지(사용자가 요청할 때만, 명시적으로 "설명용"이라고 밝힘). 원문의 실제 예시를 쓴다.
- 추정·제안·실행, 관찰·측정을 구분한다.
- 존댓말, 일반 시청자 기준. 1.4배속 실측은 쉼 포함 약 6.5음절/초(RankEvolve 1,209음절 184초, SAT 1,516음절 233초) → 목표 길이에서 음절 수를 역산한다.
- **도입 훅**(근거: `artifacts/self-organizing-agent-teams-video/research-hooks-visuals.md`):
  시청자가 가진 오개념을 원문의 실제 사례로 먼저 꺼내고(Veritasium), 정의보다 구체 사례를 앞에 두며(3Blue1Brown),
  첫 5초 안에 놀라운 결과 하나를 보인다. 제목·썸네일의 약속은 첫 두 장면에서 회수하고 조건은 결과 장면에서 밝힌다.
- 문장마다 화면이 바뀌도록 `beats.json`(숫자 카드·원도판·분필 동그라미, `explainer-character` 5절)을 함께 설계한다.
  카드가 놓일 장면의 `board`에는 "칠판 오른쪽 위는 아무것도 그리지 않은 맨 칠판 면"을 넣는다.

## 3. 장면 명세 (`script.json`)
```json
{
  "source": "<url>", "source_title": "...", "structure": "질문 → ... → 정리",
  "pronunciations": {"0.06": "영 점 영육"},
  "problem_payoff": {"<문제>": ["S04", "S05"]},
  "scenes": [{
    "id": "S01", "chapter": "도입", "title": "...", "purpose": "이 장면이 답하는 질문",
    "board": "보드에 그릴 내용. 따옴표 안 문구는 철자 그대로 쓴다.",
    "board_text": ["보드에 들어갈 정확한 문구 목록"],
    "board_motion": "보드 강조 순서(선택)",
    "character": "talk | idle-gesture (flow-loop 방식에서는 모든 장면 공통 동작)",
    "narration": ["문장1", "문장2"],
    "syllables": 0, "est_seconds_at_speed": 0.0,
    "notes": "원문 근거 위치, 귀속·주의 사항"
  }]
}
```
- 보드 제약: 칠판 안, 화면 왼쪽 약 60%. **캐릭터 팔이 가리는 칠판 오른쪽 아래(대략 x 700~800, y 380~560)에는 핵심 문구를 두지 않는다**(1편에서 "다른 키워드"가 가려짐).
- **보드는 그림 중심이다.** 장면마다 분필로 그린 큰 그림 하나(흐름도·아이콘 비교·막대·스위치·저울 등)가 주인공이고, 글자는 그 그림의 짧은 라벨뿐이다.
  - 제목 12자 이하, 라벨 4~6개, 라벨 하나 12자 이하. 숫자는 큰 글씨로 하나(예: `58.8 → 82.3`).
  - **문장 금지.** 내레이션이 설명하는 내용을 칠판에 다시 적지 않는다(줄글 칠판은 "설명이 너무 줄글"로 거절됨, 2~5편 장면당 60~80자).
  - 목표: 장면당 칠판 글자(제목 포함) 30자 안팎. `board`에는 그림 구성과 라벨 위치를 쓰고, 조건·단서는 내레이션으로 보낸다.
  - 그림 속 예시 값은 원문 수치만 쓴다. 원문에 없는 숫자(가짜 셀 값 등)는 넣지 않는다.
- 수식은 핵심 하나.

## 4. 검토 게이트
1. 독립 critic(`task`, agent `critic` 또는 `architect`)에 `source.md`, 관련 코드 경로, `script.json`을 주고 사실 오류·논리 비약·용어 미정의·문제→해결 누락·과장 표현을 지적받는다.
2. 지적 사항을 반영하거나 반영하지 않은 이유를 `storyboard.md`의 검토 절에 남긴다.
3. 음절 수·예상 길이를 다시 계산한다.

## 5. 완료와 인계
```bash
python3 $M done WORKDIR storyboard --outputs source.md script.json storyboard.md \
  --verify critic=pass scenes=<n> syllables=<n> est_seconds=<s> --note "<요약>"
```
사용자에게 콘티(장면표·예상 길이·결정 필요 사항)를 보고하고 승인을 받는다. 승인 전에는 유료 단계로 넘어가지 않는다.
다음: `explainer-boards`, `explainer-narration`.
