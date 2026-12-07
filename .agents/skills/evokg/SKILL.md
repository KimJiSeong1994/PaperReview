---
name: evokg
description: >
  Reads and writes the append-only experience store (evokg) for recurring agent work: paper deep
  reviews, easy rewrites, review publication, explainer videos and repo changes. Use at the start of
  such a task to load verified past experience for its task type, after an independent check to record
  what the check caught or confirmed, and when asked which task types or skills need attention.
  Triggers: "evokg", "경험 번들", "경험 기록", "지난 실수 불러와", "교훈 기록", "스킬 숙련도".
---

# evokg — 검증된 경험을 읽고 남기기

같은 종류의 작업에서 검증이 잡은 오류와 통한 접근을 과제 유형별로 쌓아 두고, 다음 작업 앞에 세 개만 붙인다.
노트 형식과 저장소 규칙의 정본은 볼트의 `evokg/README.md`이고, 이 문서는 언제 무엇을 실행하는지만 적는다.

## 실행 준비

셸 상태는 명령 사이에 유지되지 않으므로 아래 두 줄을 각 명령 앞에 붙인다. 경로에 공백이 있어 따옴표를 빼면 안 된다.

```bash
EVOKG="$HOME/git/PaperReviewAgent/tools/evokg.py"
STORE="${EVOKG_HOME:-$HOME/Library/Mobile Documents/com~apple~CloudDocs/PaperWiki/PaperWiki/evokg}"
```

과제 유형과 스킬 id는 `$STORE/registry.json`에 있다. 거기 없는 id는 도구가 거부한다. 태그가 빠진 노트는 나중에 찾을 수 없기 때문이다.

## 1. 과제를 시작할 때: 번들을 읽는다

```bash
python3 "$EVOKG" --store "$STORE" bundle --task-type paper-deep-review --query "이번 과제를 한두 문장으로"
```

`bundle`은 저장소를 읽기만 하고 아무것도 쓰지 않는다. 출력(스킬마다 최신 원칙 1개, 성공·실패 합쳐 3개)을 작업 문맥의 참고 자료로 둔다. 하위 에이전트에게 일을 넘길 때는 그 블록을 브리프에 그대로 넣는다.
번들이 이번 과제의 요구와 충돌하면 과제의 요구를 따른다.

## 2. 독립 검증이 끝난 뒤: 기록한다

검증이 오류를 잡았으면 오류마다 실패 노트를, 검증을 통과했으면 성공 노트를 쓴다.

```bash
python3 "$EVOKG" --store "$STORE" record --outcome failure \
  --task-type paper-deep-review --skill bibliography \
  --title "참고문헌의 제목과 저자를 지어냄" \
  --reward-source "독립 검증 레인" --evidence "raw/reviews/<slug>/verification.json" --body - <<'EOF'
**상황** 무엇을 하던 중이었는가.
**잘못된 결과** 무엇이 틀렸는가. 원문과 어떻게 달랐는가.
**교정** 무엇으로 고쳤는가.
EOF
```

- 성공 노트의 본문은 **과제 / 통한 접근 / 결과 / 분해** 순서로 쓴다. 분해는 `(스킬: 한 일) → (스킬: 한 일)` 꼴이고, 다음에 같은 과제를 할 때 따라 할 단계다.
- `--reward-source`에는 결과물을 만든 쪽이 아닌 채점 주체를 적는다(검증 스크립트, 검증 레인, CI, 사용자). 성공의 채점 주체가 `self`로 시작하면 도구가 거부한다. 스스로 통과시킨 결과가 다음 작업의 모범 예시가 되는 것을 막기 위해서다.
- `--evidence`에는 그 사실이 적힌 파일 경로나 URL을 적는다. 본문이 여러 절을 쓰면 전부 적는다.
- 본문에는 근거 문서에 적힌 것만 쓴다. 기록에 없는 교정이나 절차를 그럴듯하게 채우지 않는다. 근거에 결과만 있으면 결과만 남긴다. 첫 시드 50건 중 19건이 독립 검증에서 이 유형으로 지적됐다.
- 실패 노트에 채점 주체가 매긴 등급이 있으면 `--severity major|minor|nit`으로 적는다. 여러 지적을 묶은 노트는 그중 가장 높은 등급을 적는다. 생략하면 major로 읽히고, 숙련도 계산에서 minor는 절반, nit은 0으로 센다. 같은 노트 한 건이 사소한 지적 묶음이어도 숙련도를 크게 깎았기 때문이다.
- 본문은 1,500자 이하. 넘으면 도구가 거부하니 한 노트에 한 가지 오류만 쓴다.
- 이미 있는 노트가 틀렸으면 고치지 말고 `--supersedes <옛 id>`를 붙여 새로 쓴다. 등급이나 `--mutates` 해시만 바로잡을 때는 같은 제목·본문으로 다시 기록해도 된다. 대체하는 노트와 같은 내용은 중복으로 보지 않는다. 노트 파일을 직접 만들거나 본문을 고치면 도구가 그 파일을 대며 모든 명령을 멈춘다. 파일 이름이 내용 해시이기 때문이다.
- 도구가 "파일 이름이 내용과 맞지 않습니다"나 다른 읽기 오류로 멈추면 그 경로를 사용자에게 보고하고 멈춘다. 그 파일의 이름을 바꾸거나, 지우거나, 다시 기록해서 넘어가지 않는다. 이름을 고쳐 맞추면 수정된 본문이 검증 없이 새 노트로 살아나고 대체 표시에서도 벗어난다.

검증을 거치지 않은 작업, 사용자 대화 내용, 제품 사용자의 데이터는 기록하지 않는다.

## 3. 요청받았을 때: 상태를 보고 원칙으로 묶는다

```bash
python3 "$EVOKG" --store "$STORE" status
```

- **진화 대상**에 ★가 붙은 과제 유형은 아직 원칙으로 정리되지 않은 실패가 있다. 그 실패 노트들을 읽고 공통 규칙이 있으면 `--outcome principle` 노트 하나로 묶는다. `--evidence`에는 묶은 실패·성공 노트의 id를 적는다. id가 없으면 도구가 거부한다. 그 스킬에 살아 있는 원칙이 이미 있으면 도구가 새 원칙을 거부하고 대체할 id를 알려 준다. 기존 원칙의 내용을 합쳐 `--supersedes`로 대체한다. 번들에는 스킬마다 최신 원칙 하나만 들어가기 때문이다.
- **스킬 숙련도**의 숫자는 하루치 성공률로 계산한 거친 눈금이다. 옆에 나오는 성공·실패 건수를 함께 보고한다.
- **스킬 문서 변경 이후**에 `회귀`나 `기록 없는 변경`이 뜨면 사용자에게 알린다. 되돌리는 것은 사용자가 정한다. `회귀` 줄에는 되돌릴 때 복사해 넣을 이전 사본의 경로가 함께 나온다. 한 문서를 두 스킬이 고쳤다면 사본을 넣는 순간 문서 전체가 그 시점으로 돌아간다.

## 스킬 문서를 고칠 때

원칙을 스킬 문서(SKILL.md, 에이전트 정의, 프롬프트)에 반영하는 일은 이 스킬의 범위 밖이고 사용자 승인이 필요하다.
고치기 전에 `python3 "$EVOKG" --store "$STORE" snapshot <문서 경로>`로 지금 판의 사본을 남긴다. 이 사본이 없으면 첫 변경은 되돌릴 대상이 없다.
승인받아 고쳤다면 그 변경을 원칙 노트에 `--mutates <문서 경로>`로 남긴다. 그래야 `status`가 변경 전후의 성공률을 비교할 수 있다. `--mutates`는 고친 뒤의 판도 저장소의 `skill-docs/`에 사본으로 남긴다.
그 원칙 노트를 나중에 대체할 때는 새 노트에도 같은 `--mutates`를 붙인다. 빼면 그 문서의 변경 추적이 끊긴다.
