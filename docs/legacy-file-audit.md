# 레거시 파일 검토와 정리

2026-12-06 작업 트리 기준으로 실행 경로가 끊긴 파일과 잘못 추적된 개발 산출물을 정리했다. 미사용 파일 3개와 과거 개발 데이터 9개를 실제 삭제했다. `dist/robots.txt`는 Git 추적만 해제하고 현재 빌드 출력을 유지했다. 백엔드 Python 파일은 삭제할 근거가 충분하지 않아 유지했다. 검토 중 발견한 Docker 소스 누락과 오래된 CLI 안내도 수정했다.

이후 루트 파일 정리로 일부 경로가 바뀌었다. 앞부분은 최초 감사 당시 경로이며, 현재 경로는 아래의 **후속 루트 파일 정리**를 따른다.

## 검토 범위와 기준

시작 시 Git 추적 파일은 2,280개였다. 전체 파일 목록을 분류한 뒤 백엔드 import·CLI·동적 로딩 경로, 프런트엔드 정적·동적 import, 테스트 fixture, 정적 자산 URL, CI와 Docker 복사 경로를 대조했다. 백엔드·프런트엔드 조사는 별도 에이전트가 수행했고, 수정 전에 별도 에이전트가 정리 계획을 검토했다. 전체 파일의 내용이나 외부 소비자를 모두 검증했다는 의미는 아니다.

시작 시 이미 수정된 추적 파일 36개는 해시로 보호했다. 미추적 영상·스킬·검색 기능 작업, 삭제 대상으로 확정한 9개 이외의 데이터, 과거 발행 증거는 이번 정리 범위에 포함하지 않았다. 파일의 나이나 `legacy`라는 이름만으로 삭제하지 않았다.

## 적용한 정리

| 파일 | 변경과 근거 |
| --- | --- |
| `web-ui/src/assets/react.svg` | 삭제. React 스타터 자산이며 실행 소스와 정적 URL 참조가 없다. |
| `web-ui/public/.gitkeep` | 삭제. 운영 자산이 있는 디렉터리의 불필요한 표식이다. |
| `web-ui/public/README.md` | 삭제. 과거 로고 도입 완료 안내이며 현재 없는 콘솔 로그를 안내한다. `public/`에서 함께 배포되던 문서였다. 필요한 자산 규칙은 프런트엔드 README에 기록했다. |
| `web-ui/data/bookmarks.json`, `.lock` | 실제 삭제 및 Git 추적 해제. 기본 실행 경로·테스트·프런트엔드에서 참조되지 않는 과거 개발 데이터다. |
| `web-ui/data/workspace/review_20260217_185217_f35b5511/` | 분석 JSON·메타데이터·리뷰 Markdown 3개를 실제 삭제했다. |
| `web-ui/data/workspace/review_20260217_203556_a761ab57/` | 분석 JSON·메타데이터·포스터 HTML·리뷰 Markdown 4개를 실제 삭제했다. |
| `web-ui/dist/robots.txt` | 로컬 보존, Git 추적 해제. `public/robots.txt`에서 재생성되는 빌드 출력이다. |
| `.gitignore`, `.dockerignore` | `web-ui/data/` 전체를 제외한다. Git ignore만으로는 `COPY web-ui/ ./`의 Docker 컨텍스트 유입을 막지 못한다. |
| `Dockerfile` | `middleware.py`를 런타임 복사 목록에 추가했다. API가 직접 import하지만 이미지에는 누락되어 있었다. |
| `tests/test_container_source_contract.py` | API 진입점이 import하는 저장소 내 Python 소스가 Docker 최종 단계에 복사되는지 검사한다. 수정 전에는 `middleware.py` 누락으로 실패했다. |
| `app/LangGraphUI/cli.py` | 존재하지 않는 `python build_graph.py` 안내를 `python -m app.GraphRAG.cli build`로 교체했다. |
| `web-ui/README.md` | 실제 UI 구조, Sigma·Plotly 사용, 설치·검증·배포 명령, 정적 자산과 데이터 경계를 갱신했다. |

데이터 9개의 합계는 181,424바이트다. 첫 정리에서는 로컬 파일을 보존하고 추적만 해제했으나, 사용자의 후속 제거 요청에 따라 감사 당시 SHA-256과 동일함을 재확인한 뒤 실제 삭제했다. 같은 경로의 다른 로컬 데이터 5개와 현재 robots 출력은 유지했다. 다른 체크아웃에서 `DATA_DIR` 등을 통해 삭제 대상 경로를 사용 중이면 변경 반영 전에 백업해야 한다. 삭제된 파일의 내용은 Git 이력에 남아 있다.

## 유지한 파일과 이유

| 대상 | 유지 근거 |
| --- | --- |
| `main.py`, `app/LangGraphUI/`, `app/GraphRAG/cli.py` | 명시적 CLI 진입점이다. 다른 모듈이 import하지 않아도 실행 가능하다. |
| `routers/geo_comparisons_generated.py` | 일반 import 대신 `geo_comparisons.py`가 AST literal을 읽고 원본 해시를 확인한다. 단순 import 검색으로는 사용을 놓친다. |
| 루트 및 `routers/deps/`의 `middleware.py` | 각각 ASGI 스트리밍·보안 헤더와 rate limit·API key 검증을 담당한다. 같은 이름의 중복 구현이 아니다. |
| GraphRAG ranker와 DeepAgent 포스터 코드 | 응답 생성·포스터 라우트에서 실제 호출된다. |
| `src/search_eval/`, `src/deep_review_eval/`, `tools/skillopt_compat/` | 런타임과 분리된 평가·호환성 도구다. 폐기된 v0 형식도 비권위 fixture와 수출 금지 검증에 사용된다. |
| `GraphView`, `SigmaGraphView`, `PlotlyChart`, `api/client.ts` | 프런트엔드 실행 모듈 143개의 import 경로를 확인했다. 그래프 대체 렌더러와 관리자 차트, API 재수출이 사용 중이다. |
| PNG·WebP·AVIF 변형, PWA 자산, IndexNow TXT | `picture`, `srcSet`, CSS `image-set`, manifest와 검증 경로에서 사용한다. |
| `data/blog/`, `data/search_eval/`, `data/deep_review_eval/`, `data/samples/` 등 | 고정 콘텐츠 fallback, 테스트 fixture 또는 제품 데이터다. 개발 캐시와 구분해야 한다. 블로그 정본·발행 경계는 [콘텐츠 동기화 문서](content-repo-sync.md)를 따른다. |
| `docs/reviews/`, 과거 로드맵, 추적된 `artifacts/` | 발행 근거·검증 결과·의도적으로 보존한 설계 기록이다. 과거 문서라는 이유로 제거하지 않았다. |

`public/demo.gif`, `demo-screenshot.png`, `pipeline-diagram.png`는 저장소 참조를 찾지 못했지만 이미 공개된 URL의 외부 사용 여부를 확인할 수 없어 보류했다. 미추적 영상 산출물, `_workspace/`, `.omx/` 상태·캐시는 별도의 보존 정책 없이 삭제하지 않았다.

## 호환성 분기 검토

계정 incarnation과 이전 인증 형식, 소유자가 없는 세션의 sentinel, 배포 attestation·롤백, SkillOpt 호환성·실패 시 정책은 명시적인 경계와 회귀 테스트가 있는 유지 대상이다. 이를 일괄 삭제하거나 광범위한 예외 처리를 이번 파일 정리에 섞지 않았다. 오류 은폐형 fallback 전체에 대한 별도 재설계나 보안 감사를 완료했다는 의미는 아니다.

## 최초 정리 검증 결과

| 검증 | 결과 |
| --- | --- |
| 변경 전 API 시작·robots·배포 테스트 | 89 passed, 1 skipped |
| 변경 후 위 테스트 + Docker import 계약·SSE·느린 요청 로깅 | 97 passed, 1 skipped. skip은 Linux 전용 `renameat2` 검사다. |
| 프런트엔드 전체 테스트 | 변경 전후 69개 파일, 716개 테스트 통과 |
| `npm run build` | TypeScript 검사, Vite 번들, 정적 라우트 생성 통과 |
| 빌드 출력 | robots 정본과 출력 동일. 삭제한 README·표식이 dist에 없다. |
| 변경한 Python 파일 Ruff | 통과 |
| 전체 `ruff check .` | 기존 62개 오류 유지. 정리 전후 출력이 바이트 단위로 동일하다. 미추적 영상·스킬·스크립트 작업에도 오류가 있어 일괄 자동 수정하지 않았다. |
| 전체 `npm run lint` | 기존 31 errors, 71 warnings 유지. 전후 출력 동일 |
| CLI | `python -m app.GraphRAG.cli build --help` 성공. 모델·네트워크 호출 없는 가짜 agent로 그래프 누락 오류 안내 확인 |
| 보존 검사 | 기존 변경 36개 및 추적 해제 파일 10개의 SHA-256 불변 |
| Git | diff 공백 검사 통과. data/dist 추적 파일 0개, ignore 규칙 확인 |

Docker 실행 도구가 없어 실제 이미지 빌드·컨테이너 기동은 검증하지 못했다. Python 전체 테스트 스위트와 외부 API 통합 검증은 실행하지 않았다. 빌드의 500 kB 초과 chunk 경고와 기존 lint 오류는 남아 있다. 배포·커밋·푸시는 수행하지 않았으며, 추적 해제 10개만 Git index에 staged 상태로 남는다.

## 후속 실제 삭제 검증

사용자의 제거 요청 후 과거 개발 데이터 9개가 실제로 없는 것을 확인하고 빈 리뷰 디렉터리 7개를 제거했다. 최초부터 수정 중이던 파일 36개와 그 밖의 로컬 개발 데이터 5개는 해시가 같다. robots 원본과 빌드 출력도 일치한다. 삭제 후 `test_api_health.py`, `test_bookmarks.py`, `test_review_session_access.py`의 28개 테스트가 모두 통과했고 Git diff 공백 검사도 통과했다.

## 후속 루트 파일 정리

현재 저장소 최상위의 파일 5개를 이동하거나 통합했다.

| 이전 경로 | 현재 위치 | 연결 수정 |
| --- | --- | --- |
| `main.py` | `scripts/collect_papers.py` | 직접 파일 실행과 `python -m scripts.collect_papers` 지원. cwd 의미와 기존 CLI 동작을 유지하고 README·로컬 개발 안내 갱신 |
| `middleware.py` | `src/middleware.py` | API·회귀 테스트 import 변경. Docker의 기존 `COPY src/`로 포함 |
| `DESIGN.md` | `docs/DESIGN.md` | 설계 내용 유지. 저장소 루트 기준 경로임을 명시하고 문서 링크 갱신 |
| `pytest.ini` | `pyproject.toml`의 `tool.pytest.ini_options` | 테스트 경로·asyncio 모드 유지. CI의 이전 설정 파일 필터 제거 |
| `ruff.toml` | `pyproject.toml`의 `tool.ruff` | 모든 설정값 유지. CLI의 E402 예외 경로만 이동 |

`api_server.py`는 운영 서비스의 `api_server:app` 실행 계약 때문에 루트에 둔다. `requirements.txt`는 CI·원격 배포·롤백이 참조한다. README, LICENSE/NOTICE, Dockerfile/Compose, `.env`와 도구의 자동 탐색용 설정·lockfile도 현재 위치를 유지한다. 외부 서비스 설정이나 사용자 비밀 파일은 옮기지 않았다.

이동 전 CLI 검색·저장·참고문헌·본문 추출·LangGraph 분기를 가짜 서비스로 검증하는 회귀 테스트 3개를 추가했다. 이동 전 관련 테스트 51개, 이동 후 API 시작·분석 테스트를 포함한 66개가 통과했다. 전체 pytest 수집 목록은 전후 3,357개로 동일하다. Ruff 유효 설정도 파일 경로·출력 순서를 제외하면 동일하고 Python 대상 버전 3.12를 유지한다. 변경한 Python 파일 8개의 lint가 통과했으며 CLI 직접 실행·모듈 실행의 `--help`가 모두 성공했다.

이번 단계 시작 시 수정 중이던 파일 41개 가운데 README·CI·Dockerfile에만 계획한 참조 변경을 적용했고 나머지 38개의 해시는 유지했다. Docker 실행 도구가 없어 이미지 빌드·컨테이너 기동은 미검증이며 전체 Python 테스트는 수집만 수행했다. 프런트엔드 코드는 변경하지 않았다.

## 게시 검증

최신 `main`의 `ee5ee149`에서 별도 작업 폴더를 만들고 이 감사의 변경만 옮겼다. 이전 작업 폴더의 Google 로그인·KCI·검색·화면 수정은 포함하지 않았다. 이 분리된 작업 폴더에서 전체 Ruff 검사와 TypeScript·프로덕션 빌드가 통과했고, 백엔드 회귀 테스트는 108 passed, 1 Linux-only skipped였다. 최초 작업 폴더에서 보고한 전체 lint 오류는 이 커밋의 오류가 아니다.

최신 main에 있던 시리즈 UI 테스트가 목록 DOM 표시 직후 아직 갱신되지 않은 JSON-LD를 읽는 문제를 재현했다. 기존 `CollectionPage`·설명·정확한 항목 수 검증을 `waitFor`로 감싸 `SEOHead` 효과의 완료를 기다리게 했으며, 검증 조건과 제품 코드는 바꾸지 않았다. 독립 검토 후 단일 파일 83개, 프런트엔드 전체 69개 파일·753개 테스트가 통과했다. 이 테스트 안정화는 정리 커밋과 별도 커밋으로 기록한다.

## 2026-12-27 연구 화면 후속 정리

`9b765048` 기준으로 홈은 샘플을 선택하면 공개 대화로 바로 이동한다. 이 경로에서 더 이상 호출하지 않는 자동 재생기와 발췌 도우미, 과거 두 열 홈의 스타일을 제거했다. 소개 페이지의 정적 예시와 과거 `home_default` 노출 통계는 유지한다.

- 사이드바를 접어도 헤더와 본문은 같은 작업 열에서 서로 다른 행을 차지한다. 회원과 비회원 모두 접기·펼치기, 860px과 861px 사이 전환, 입력하던 질문 보존을 브라우저 테스트로 확인한다.
- 마이페이지에서 호출하지 않는 지식 그래프 생성·상태 조회 핸들러와 해당 입력 양식의 스타일을 제거했다. LightRAG 서버 경로, 프런트엔드 API 내보내기와 타입은 유지한다.
- 이전 검색 모드 토글, 상세 패널의 참고문헌·코드 저장소 영역, 관계 그래프의 옛 조작부와 연도 범례에만 쓰이던 스타일을 제거했다. 기존 검색 그래프, 실제 논문 인용과 원문 링크는 유지한다.
- 수동 운영 도구, 마이그레이션 및 배포 호환 경로와 외부 URL 사용 여부를 확인하기 어려운 공개 자산은 유지한다.
