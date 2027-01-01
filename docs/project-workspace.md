# 연구 근거표 운영과 검증

내 연구의 프로젝트를 선택한 뒤 **연구 근거표**를 연다. 기존 프로젝트에 직접 연결한 저장 자료와 완료된 딥리뷰, 현재 계정에서 이용 가능한 개인 PDF를 사용한다. 자료 연결로 조회되는 다른 대화의 자료는 자동으로 질문에 넣지 않는다.

## API

모든 경로는 계정 인증이 필요하다. 응답은 `private, no-store`로 보낸다. 프로젝트 소유자는 사용자명과 계정 생성 식별자 두 가지로 확인한다.

| 경로 | 동작 |
|---|---|
| `GET /api/me/research-projects/{id}/workspace` | 최초 리비전은 0이다. 조회 시 연결 자료의 현재 접근 권한, 근거 키와 원문 일치를 확인한다. |
| `POST /api/me/research-projects/{id}/workspace/query` | 선택한 1~4개 자료에서 자료당 최대 6개 발췌를 찾는다. 기본은 외부 모델 호출이 없다. synthesize=true인 경우 질문 및 선택한 발췌와 표 조건을 기존 대화 모델에 전달한다. 형식 또는 인용 번호 검증에 실패하면 발췌는 유지하고 모델 답변은 비운다. |
| `PUT /api/me/research-projects/{id}/workspace?revision=N` | 노트, 연결 PDF 목록, 실험 계획, 선택 순서를 한 번에 갱신한다. 판단이 있으면 당시 실험 계획과 근거 참조를 추가한다. 최신 상태가 다르면 409를 반환한다. |

웹은 최대 40개 근거, PDF 20개, 비교 선택 4개, 판단 이력 100개를 지원한다. 근거표의 리비전은 프로젝트 메모와 별개다. 기존 클라이언트가 프로젝트를 수정해도 근거표는 유지된다. 보관 기한이 지났거나 내용이 바뀐 원문은 노트에서 확인 불가로 표시하며 새 판단에 인용할 수 없다. PDF가 변경되면 다시 연결해 근거를 선택한다. 메모 필드는 사용자 입력을 그대로 보관하므로 원문을 복사해 넣을 때 주의한다. 파일 내보내기 기본값에서는 개인 메모와 내부 참조 ID를 제외한다.

## 운영 확인

- SQLite에 `project_workspaces` 테이블이 추가된다. 기존 프로젝트 테이블과 내용은 수정하지 않는다. 프로젝트 삭제와 계정 삭제 시 연결한 근거표가 함께 삭제된다. 이전 버전으로 롤백하면 신규 화면이 숨겨지고 별도 테이블은 남는다.
- 웹의 `/api/version`이 `project_evidence`와 `research_projects`를 모두 알릴 때 새 에이전트가 근거 도구 3개를 등록한다. 구버전 서버에서 새 에이전트의 기존 도구는 유지된다.
- 관리자의 **성장 → 사용자 성장**에 선택 기간 동안 근거·비교 선택을 저장하거나 판단을 추가한 보존 프로젝트 수가 표시된다. 관리자 계정과 조회만 한 활동을 제외한다. 계정별 메모, 원문, 판단, 제목은 전달하지 않는다.
- 비교표에서 조건부 차이는 같은 출처의 확인된 표에 한정한다. 자동으로 통계적 유의성을 주장하거나 서로 다른 연구의 순위를 산출하지 않는다.
- AI 답변의 인용 번호는 존재 여부를 확인한다. 모델이 발췌의 의미를 정확하게 해석했는지는 별도 검토가 필요하다.

## 회귀 검사

```sh
python -m pytest -q tests/test_project_workspace.py tests/test_project_evidence.py tests/test_research_projects.py tests/test_documents.py tests/test_admin_growth.py
npm --prefix web-ui test -- src/test/ProjectWorkspace.test.tsx src/test/EvidenceMatrix.test.tsx src/test/projectEvidence.test.ts src/test/ResearchWorkspace.test.tsx
npm --prefix web-ui run build
```

통합 검사는 jiphyeonjeon-agent의 `tests/integration/test_decision_runtime.py`를 사용한다. 브라우저 검증은 API와 같은 오리진에서 실행하도록 `VITE_API_URL=/`로 웹을 빌드한 뒤 테스트 전용 백엔드에 연결한다.
