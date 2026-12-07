# 집현전 React UI

논문 검색과 리뷰, 대화, 인용 그래프, PDF 열람, 블로그 및 관리자 화면을 제공하는 React 애플리케이션입니다. 라우트는 `src/App.tsx`, API 호출은 `src/api/`, 화면은 `src/components/`에서 관리합니다.

## 개발 서버 실행

### 1. 백엔드 서버 실행 (FastAPI)

프로젝트 루트 디렉토리에서:

```bash
cd <project-root>
source .venv/bin/activate
python api_server.py
```

백엔드는 `http://localhost:8000`에서 실행됩니다.

### 2. 프론트엔드 개발 서버 실행 (React + Vite)

`web-ui` 디렉토리에서:

```bash
cd web-ui
npm ci  # package-lock.json에 고정된 의존성 설치
npm run dev
```

프론트엔드는 기본적으로 `http://localhost:5173`에서 실행됩니다. `/api` 요청은 Vite가 `http://localhost:8000`으로 전달합니다.

## 검증과 빌드

`web-ui` 디렉터리에서 실행합니다.

```bash
npm test
npm run lint
npm run build
```

빌드는 TypeScript 검사, Vite 번들 생성, 정적 라우트 생성 순서로 실행합니다. `dist/`는 생성물이며 Git에 넣지 않습니다. CI는 이 디렉터리를 별도 배포 산출물로 전달합니다. 프런트엔드 배포와 복구 절차는 [운영 문서](../docs/frontend-release-operations.md)를 참고하세요.

## 기술 스택

- **Frontend**: React 19, TypeScript, Vite
- **Visualization**: Sigma.js / Graphology 기반 논문 그래프, Plotly 기반 대체 그래프와 차트
- **PDF와 문서**: React PDF, React Markdown, KaTeX
- **Backend**: FastAPI (Python)
- **Styling**: CSS

## 프로젝트 구조

```
web-ui/
├── src/
│   ├── components/
│   │   ├── conversation/      # 대화와 검색·리뷰 블록
│   │   ├── graph/             # 그래프 표시 도우미
│   │   ├── GraphView.tsx      # 그래프 렌더러 선택
│   │   └── BlogPage.tsx       # 블로그 목록과 상세
│   ├── api/                   # API 클라이언트와 기능별 호출
│   ├── seo/                   # 메타데이터와 구조화 데이터
│   ├── test/                  # UI 회귀 테스트
│   └── App.tsx                # 라우팅
├── public/                    # 그대로 배포할 정적 자산
├── scripts/                   # 정적 라우트 생성
└── package.json
```

## 정적 자산과 로컬 데이터

`public/`에는 브라우저에 공개할 파일만 둡니다. 로고의 PNG/WebP 변형, PWA 아이콘·스크린샷, IndexNow 검증 파일은 실제 참조가 있으므로 유지합니다. `public/robots.txt`가 크롤러 정책의 정본이며 빌드할 때 `dist/robots.txt`로 복사됩니다.

백엔드는 프로젝트 루트에서 실행하세요. 기본 데이터 경로는 루트의 `data/`이며 `DATA_DIR` 설정으로 변경할 수 있습니다. `web-ui/data/` 아래에 생성된 개발 데이터는 Git과 Docker 빌드 컨텍스트에서 제외합니다. 과거 추적되던 북마크와 2026-02-17 리뷰 워크스페이스는 제거했습니다. 다른 체크아웃에서 이 데이터를 사용 중이라면 정리 커밋 반영 전에 별도로 백업하세요.
