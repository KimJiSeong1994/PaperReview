---
name: explainer-video
description: >
  Orchestrates a Korean explainer video for a blog post or paper (article → storyboard →
  boards → narration → Google Flow character → assembled video) through the stage skills
  explainer-storyboard, explainer-boards, explainer-narration, explainer-character and
  explainer-assembly, which share one manifest with gated, stale-aware stages. Use when the
  user asks to plan, make, remake or extend an explainer/review video (설명 영상, 콘티, 영상 제작).
---

# 설명 영상 제작 총괄

다섯 단계 스킬을 하나의 작업 폴더와 `manifest.json`으로 묶는다. 규칙의 근거는
`references/process-review.md`(1편 제작 심층 검토)에 있다. 착수 전에 반드시 읽는다.

## 단계와 계약

```
storyboard ──┬─> boards ─────┐
             └─> narration ──┴─> character ─> assembly
```

| 단계 | 스킬 | 주 산출물 (WORKDIR 기준) | 비용 |
|---|---|---|---|
| storyboard | `explainer-storyboard` | `source.md`, `script.json`, `storyboard.md` | 없음 |
| boards | `explainer-boards` | `boards/<scene>.png` (1280×720) | 이미지 생성 1회/장면 |
| narration | `explainer-narration` | `narration/narration.m4a`, `narration/timing.json` | TTS 1회/문장 |
| character | `explainer-character` | `character/character-video.mp4` | Flow 크레딧 (재사용 시 0) |
| assembly | `explainer-assembly` | `final.mp4`, `preview.jpg`, `report.json` | 없음 |

세로 숏츠(핵심 용어 1분 설명)는 `explainer-shorts`가 같은 manifest·내레이션·칠판 생성기를 쓰고
합성·칠판 배치만 따로 한다. 긴 영상을 먼저 만들고, 숏츠의 관련 영상에 연결한다.

작업 폴더: `artifacts/<slug>-video/`. 스타일 마스터: `assets/style-master.png`
(없으면 `artifacts/search-agent-video/assets/style-master.png`를 복사 — 1편과 같은 알파카).

## manifest 사용

```bash
M=.agents/skills/explainer-video/scripts/manifest.py
python3 $M init artifacts/<slug>-video --slug <slug> --source <url> --title "<제목>" --speed 1.4
python3 $M show artifacts/<slug>-video            # 상태와 다음 단계
python3 $M start WORKDIR <stage>                  # 선행 단계가 fresh가 아니면 거부
python3 $M done WORKDIR <stage> --outputs ... --verify key=value ... --note "..."
python3 $M log WORKDIR --kind budget --text "Flow 60 → 40 (Fast 8초 1회)"
```

- 상류 산출물(`script.json`, 보드 등)이 바뀌면 하류 단계는 자동으로 stale이 된다. `show`가 다시 할 단계를 알려 준다.
- 장면 하나만 고쳐도 해당 단계를 다시 `done` 처리하고, stale로 표시된 하류만 재실행한다.
- 사용자 결정(배속, 캐릭터 방식, 예산, 승인)은 `log --kind decision`으로 남긴다.

## 진행 순서

1. `init` → `explainer-storyboard`를 `skill` 도구로 불러 실행. **콘티를 사용자에게 보여 주고 승인받는다.**
2. `explainer-boards`와 `explainer-narration`은 서로 독립 — 어느 쪽이든 먼저 해도 된다.
3. `explainer-character`: 예산 확인 → (재사용 클립이 없으면) 시험 1개 → **승인** → 루프 합성.
4. `explainer-assembly`: 결합·QA·보고·정리.
5. 각 단계가 끝나면 `show`의 다음 단계를 이어서 부른다. 단계 스킬 단독 호출(재작업)도 가능하다.

## 경험 루프 (evokg)
이전 영상에서 사용자·critic·검증이 잡은 오류를 다음 영상 앞에 붙여 같은 오류를 되풀이하지 않기 위한 단계다. 사용법은 `evokg` 스킬에 있다.

- **`init` 전에 번들을 읽는다.** 읽기만 하는 명령이고, 출력은 스킬별 원칙 하나씩과 예시 세 개로 길이가 묶여 있다. 단계 스킬을 하위 에이전트로 부를 때는 블록 전체를 브리프에 넣는다.
```bash
EVOKG="$HOME/git/PaperReviewAgent/tools/evokg.py"
STORE="${EVOKG_HOME:-$HOME/Library/Mobile Documents/com~apple~CloudDocs/PaperWiki/PaperWiki/evokg}"
python3 "$EVOKG" --store "$STORE" bundle --task-type explainer-video --query "<이번 영상 한두 문장>"
```
- **판정이 나온 뒤 기록한다.** critic 판정, 사용자 판정, 검증 스크립트 결과가 나오면 잡힌 오류는 실패 노트로, 확인된 접근은 성공 노트로 남긴다. 스킬 id는 `explainer-storyboard`, `explainer-boards`, `explainer-narration`, `explainer-character`, `explainer-assembly`다. 제작한 쪽이 스스로 통과시킨 결과는 성공으로 기록하지 않는다(도구가 거부한다).

## 결정 게이트 (질문은 빠진 것만)
- 범위: 콘티만 / 전체 제작. 사용자가 "콘티"만 요청하면 storyboard에서 멈춘다.
- 배속(기본 1.4), 캐릭터 방식(기본 `flow-loop`, 승인 클립 재사용), 유료 생성 상한.
- 유료 생성은 **잔여량·1회 비용 확인 → 시험 1개 → 승인 → 확대**. 승인 없는 반복 생성 금지.

## 보고 규칙
- 존댓말, 결과 먼저. 측정한 것과 측정하지 않은 것(사람 청취·시청, 음소 립싱크 등)을 구분해 쓴다.
- 비용은 실제로 쓴 양만 쓴다. 예정 작업을 완료처럼 쓰지 않는다.

## 정리 정책
- 최종본 검증 후에만 삭제한다. 남길 것: 최종 영상, `script.json`·`storyboard.md`, 보드, 내레이션·timing, 승인 캐릭터 클립, manifest, report.
- 지울 것: 거부된 시험본, 중간 오디오, 검수용 이미지, 임시 스크립트. 클라우드(Flow) 자산은 지우지 않는다.
