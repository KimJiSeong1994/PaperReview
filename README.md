<div align="center">
  <h1>Jiphyeonjeon (집현전)</h1>

  <p><strong>AI-Powered Academic Research Platform</strong></p>

  <p>Ask. Read the evidence. Learn. — One platform for your entire research workflow.</p>

  [![Live](https://img.shields.io/badge/Live-jiphyeonjeon.kr-blue?style=for-the-badge&logo=googlechrome)](https://jiphyeonjeon.kr)
  [![License](https://img.shields.io/badge/License-Apache_2.0-green?style=for-the-badge)](./LICENSE)
  [![Python](https://img.shields.io/badge/Python-3.12-3776ab?style=for-the-badge&logo=python&logoColor=white)](https://python.org)
  [![React](https://img.shields.io/badge/React-19-61dafb?style=for-the-badge&logo=react&logoColor=black)](https://react.dev)
</div>

---

<div align="center">
  <img src="docs/images/jiphyeonjeon-home.gif" alt="Jiphyeonjeon home walkthrough — sample questions, a cited answer, and the conversation page with its graph panel" width="900" />
</div>

---

## Why Jiphyeonjeon?

Researchers spend hours jumping between Google Scholar, arXiv, PDF readers, and note apps. Jiphyeonjeon consolidates the entire workflow — **search, review, annotate, learn** — into a single platform powered by multi-agent AI.

- **Conversational research home** — ask in plain language; every answer cites its papers with numbered references, opens a graph / list artifact panel, and can continue into PDF highlights or a deep review
- **6 academic databases** searched in parallel (arXiv, Google Scholar, OpenAlex, DBLP, Connected Papers, Semantic Scholar)
- **Multi-agent review pipeline** with fact verification against source texts
- **Conference-quality poster generation** from review reports (NeurIPS / ICML / CVPR)
- **Personalized learning curricula** generated from your bookmarked papers
- **Per-user research memory** — a derived research profile personalises answers, searches and daily recommendations (never shown in the UI)
- **Try before sign-in** — public sample conversations at `/samples/{slug}`
- **Zero external DB required** — JSON-file-based storage, deploy anywhere

> Named after the Jiphyeonjeon (집현전), the Hall of Worthies from the Joseon Dynasty — a royal research institute where scholars gathered to study and create knowledge.

---

## Features

### Research & Discovery

| Feature | What it does | How it works |
|---------|-------------|--------------|
| **Conversational Home** | Ask about a topic or paper and get a cited answer plus a graph / list panel | Turn router (chat / search / answer / clarify / review / open_pdf / highlight_pdf / bookmarks) over an assistant tool registry, streamed over SSE at `/c/{id}` |
| **Public Samples** | Read sample conversations without an account | Anonymised exports in `data/samples/`, served at `/samples/{slug}` |
| **Multi-Mode Search** | Find papers across 6 databases in one query | 3 modes: **Basic** (keyword), **Smart** (LLM query expansion), **Deep** (ArxivQA ReAct agent with rubric evaluation) |
| **Further Reading** | Explore citation networks up to 3 levels deep | Semantic Scholar API — references, cited-by, influence scoring |
| **Knowledge Graph** | Build and query entity-relationship graphs from papers | Custom LightRAG with 5 retrieval modes (naive, local, global, hybrid, mix) |

### Analysis & Review

| Feature | What it does | How it works |
|---------|-------------|--------------|
| **Deep Review** | Generate systematic review reports | Multi-agent pipeline (LangGraph). **Fast** mode summarises; **Full** mode verifies each claim against the source text |
| **Paper Review** | Analyze individual papers in detail | Structured review with PDF highlight extraction + inline math explanation |
| **Notes & Highlights** | Annotate across 6 categories | AI-generated + manual highlights, memos, BibTeX/Markdown export |
| **Chat with Papers** | Q&A over your research collection | Streaming answers using reports + highlights + knowledge graph context |

### Creation & Learning

| Feature | What it does | How it works |
|---------|-------------|--------------|
| **Academic Poster** | Generate conference-style posters | Paper2Poster binary-tree layout, NeurIPS/ICML/CVPR templates, auto SVG diagrams |
| **Auto Figure** | Convert methodology descriptions to diagrams | PaperBanana SVG generation with Gemini fallback |
| **Learning Curriculum** | AI-generated learning paths from bookmarks | Per-module progress tracking, fork & share via public links |
| **Share** | Share bookmarks and curricula externally | Read-only links with configurable expiration |

---

## Architecture

```
User question (conversation)
  │
  ├─ Assistant ───── turn router → tools: search · answer · deep_review · open_pdf · highlight_pdf · bookmarks
  │                    ↓
  │              Soul memory → research profile (personalises answers & daily picks)
  │
  ├─ SearchAgent ─── arXiv / Scholar / OpenAlex / DBLP / Connected Papers / S2
  │                    ↓
  │              BM25 + FAISS + LLM Rerank → Deduplicated results
  │
  ├─ DeepAgent ──── Multi-agent review pipeline (LangGraph)
  │                    ↓
  │              Quality validation → Fact verification → Review report
  │
  ├─ QueryAgent ─── Query analysis, diversification, rubric evaluation
  │
  └─ GraphRAG ──── Entity extraction → Knowledge graph → 5-mode retrieval
```

### Multi-Agent Pipeline

The review pipeline orchestrates specialized LLM agents through LangGraph:

1. **Query Analysis** — Decompose research questions, diversify search terms
2. **Parallel Search** — Hit 6 databases concurrently, deduplicate via DOI/title similarity
3. **Hybrid Ranking** — BM25 (lexical) + FAISS (semantic) + LLM rerank (relevance judge)
4. **Deep Review** — Multi-pass analysis with section-level fact verification
5. **Post-Processing** — Poster generation, figure synthesis, curriculum creation

---

## Tech Stack

| Layer | Technologies |
|-------|-------------|
| **Frontend** | React 19, TypeScript, Vite 7, React Router, Plotly.js, dnd-kit |
| **Backend** | FastAPI, Python 3.12, Slowapi (rate limiting), JWT + bcrypt |
| **AI / LLM** | GPT-4.1, GPT-4o-mini, Google Gemini, text-embedding-3-small, sentence-transformers |
| **Diagrams & Posters** | PaperBanana (SVG generation), Playwright (HTML → PDF/PNG export) |
| **PDF Processing** | PyMuPDF, pdfplumber, PyPDF2 |
| **Search & Retrieval** | BM25 Okapi, FAISS, NetworkX, LangChain 0.3, LangGraph 0.2 |
| **External APIs** | arXiv, Google Scholar, OpenAlex, DBLP, Connected Papers, Semantic Scholar |
| **Infrastructure** | AWS EC2, Nginx, Let's Encrypt, Docker |

---

## Quick Start

### Option 1: Docker (recommended)

```bash
git clone https://github.com/KimJiSeong1994/PaperReview.git
cd PaperReview
cp .env.example .env      # configure your keys
docker compose up -d       # → http://localhost:8000
```

### Option 2: Manual

```bash
# Backend
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
python api_server.py                      # → http://localhost:8000

# Frontend
cd web-ui && npm install && npm run dev   # → http://localhost:5173
```

The standalone collection CLI is available from the repository root:

```bash
python -m scripts.collect_papers -q "graph learning" -n 5
# Direct invocation also works: python scripts/collect_papers.py --help
```

### Environment Variables

| Variable | Required | Description |
|----------|----------|-------------|
| `OPENAI_API_KEY` | Yes | OpenAI API key for GPT-4.1, embeddings |
| `JWT_SECRET` | Yes | JWT signing secret (min 32 chars) |
| `S2_API_KEY` | No | Semantic Scholar API key (relaxes rate limits) |
| `OPENALEX_API_KEY` | No | Free OpenAlex key: 1,000 searches a day instead of the 100 an IP shares without one |
| `GOOGLE_API_KEY` | No | Google Gemini API key (poster/diagram generation) |
| `GOOGLE_CLIENT_ID` | For Google sign-in | Google **Web application** OAuth client ID; separate from the Gemini API key |
| `CORS_ORIGINS` | No | Allowed origins, comma-separated |
| `API_AUTH_KEY` | No | Optional API-level auth key |
| `REQUEST_TIMEOUT` | No | Slow-log threshold in seconds (default: `120`) |

### Google sign-in

Create a Web application OAuth client in Google Auth Platform and register the
actual JavaScript origins: `https://jiphyeonjeon.kr` (and the `www` origin if used).
For local testing, register the exact frontend origin, such as
`http://localhost:5173`, and include it in `CORS_ORIGINS`. Google authentication
uses same-origin `/api/auth` requests through Vite's existing development proxy
or production Nginx, so its HttpOnly challenge cookie does not require enabling
cross-origin credentials for the rest of the API.
Configure the consent screen's branding, authorized domain, privacy-policy URL,
and testing/publishing audience before enabling real users. This popup ID-token
flow does not require a client secret, redirect callback URL, or Google API scopes.
See [Google's client setup guide](https://developers.google.com/identity/gsi/web/guides/get-google-api-clientid).

Set `GOOGLE_CLIENT_ID` on the server to enable the Google button. The frontend
reads the public setting from `/api/auth/config`; it needs no build-time key.
The production workflow also accepts a repository variable `GOOGLE_CLIENT_ID`
and writes it to the existing server `.env` before restart. If the variable is
absent, the workflow preserves the server's current value.

Existing users must choose **기존 계정 연결** and verify their old username/password
once before selecting their Google account. This preserves their data, account
identity and administrator role. Google email addresses never automatically
merge accounts; an unlinked Google sign-in creates a new ordinary user. A Google
account already used for a new account cannot be silently merged into another.
Once enabled, standalone password login and password registration return 403;
existing app JWTs remain valid under the usual account-lifecycle checks. Without
a client ID, legacy login stays available until configuration is ready.

---

## API Overview

All endpoints are prefixed with `/api`. Authentication uses JWT Bearer tokens.
Interactive docs: [`jiphyeonjeon.kr/docs`](https://jiphyeonjeon.kr/docs) (Swagger UI)

| Group | Key Endpoints | Description |
|-------|--------------|-------------|
| **Auth** | `GET /auth/config`, `POST /auth/google/challenge`, `/auth/google`, `GET /auth/verify` | Google sign-in / explicit existing-account linking → app JWT; legacy `/auth/login` and `/auth/register` only before Google is enabled |
| **Conversations** | `POST /conversations`, `POST /conversations/{id}/turns` (SSE), `GET /me/conversations` | Server-saved conversations with streamed turns |
| **Samples** | `GET /samples/conversations`, `/samples/conversations/{slug}` | Public sample conversations (no auth) |
| **Profile** | `GET /me/research-profile`, `GET /me/soul` | Derived research profile and memory |
| **Search** | `POST /search`, `/smart-search`, `/deep-search` | Three search modes |
| **Papers** | `POST /save`, `/extract-texts`, `/enrich-papers` | Paper storage & enrichment |
| **Reviews** | `POST /deep-review`, `GET /deep-review/status/{id}` | Async deep review with polling |
| **Paper Reviews** | `POST /bookmarks/{id}/papers/{idx}/review`, `/math-explain` | Per-paper review & math explanation |
| **Bookmarks** | `POST /bookmarks`, `/bookmarks/{id}/auto-highlight` | Bookmark management & AI highlights |
| **Curriculum** | `POST /curricula/generate`, `/curricula/{id}/fork` | Learning path generation |
| **Chat** | `POST /chat` | Streaming Q&A |
| **Knowledge Graph** | `POST /light-rag/build`, `/light-rag/query` | LightRAG build & query |
| **Exploration** | `POST /bookmarks/{id}/citation-tree` | Citation tree traversal |
| **Auto Figure** | `POST /autofigure/method-to-svg` | SVG diagram generation |
| **PDF** | `GET /pdf/proxy`, `/pdf/resolve` | PDF proxy & URL resolution |
| **Share** | `POST /bookmarks/{id}/share`, `GET /shared/{token}` | Share link management |
| **Admin** | `GET /admin/dashboard`, `/admin/users` | System management |

---

## Project Layout

```
api_server.py          FastAPI entrypoint — middleware, router registration
pyproject.toml         Python project, pytest, and Ruff configuration
scripts/               Operational scripts and collect_papers.py CLI
docs/                  Design contract (DESIGN.md) and operation guides
routers/               API routers
  ├── auth.py            Register / login / JWT verify
  ├── conversations.py   Server-saved conversations, SSE turns (assistant)
  ├── samples.py         Public sample conversations (data/samples)
  ├── soul.py            Per-user memory and research profile
  ├── search.py          Basic, Smart, Deep search (ArxivQA)
  ├── papers.py          Paper CRUD, references, code repos, graph data
  ├── reviews.py         Deep review pipeline + poster visualization
  ├── paper_reviews.py   Individual paper review, PDF highlights, math explain
  ├── bookmarks.py       Bookmark CRUD, auto-highlight, bulk ops
  ├── curriculum.py      Learning curriculum generate / fork / share
  ├── chat.py            Streaming Q&A over bookmarked papers
  ├── lightrag.py        Knowledge graph build / query / status
  ├── exploration.py     Citation tree (Semantic Scholar)
  ├── autofigure.py      PaperBanana SVG diagram generation
  ├── pdf_proxy.py       PDF proxy, URL resolve, batch resolve
  ├── share.py           Read-only share links with expiration
  └── admin.py           Dashboard, user/paper/bookmark management
app/                   Agent modules
  ├── assistant/         Turn router, tool registry, research profile
  ├── SearchAgent/       Multi-source parallel search
  ├── QueryAgent/        Query analysis, diversification, rubric evaluation
  ├── DeepAgent/         Multi-agent review pipeline (LangGraph)
  └── GraphRAG/          Graph-based retrieval-augmented generation
src/                   Core libraries
  ├── middleware.py      ASGI timing logs, security headers, crawler logs
  ├── collector/         Paper collection from external APIs
  ├── graph/             Citation graph construction (NetworkX)
  ├── graph_rag/         Hybrid ranking (BM25 + FAISS + LLM rerank)
  ├── light_rag/         Custom LightRAG implementation
  ├── storage/           SQLite stores (conversations, souls, bookmarks, papers, users)
  └── utils/             Shared utilities
web-ui/                React frontend
  ├── src/components/    Page components (MyPage, Curriculum, Admin, ...)
  │   ├── home/            Conversational home (guest samples + replay, sidebar, composer)
  │   ├── conversation/    Conversation page, artifact panel, citations, sample page
  │   ├── mypage/          Bookmark sidebar, paper viewer, report viewer
  │   └── curriculum/      Course sidebar, module view, detail panel
  ├── src/hooks/         Custom hooks (useDeepReview, useCurriculum, ...)
  └── src/api/           API client
data/                  JSON storage + FAISS indices + caches + samples/ (public sample conversations)
```

---

## Contributing

Contributions welcome! Open an [issue](https://github.com/KimJiSeong1994/PaperReview/issues) or submit a PR.

For coding conventions, see [`.claude/rules/`](.claude/rules/) — Python (PEP 8, type hints), TypeScript (strict mode, interface-first), API design patterns.

---

## References

- Robertson, S. E. et al. (1995). Okapi at TREC-3. *NIST Special Publication*, 500-225.
- Johnson, J. et al. (2019). Billion-scale similarity search with GPUs. *IEEE Trans. Big Data*, 7(3).
- Hagberg, A. A. et al. (2008). Exploring network structure using NetworkX. *SciPy*, 11-15.
- Guo, Z. et al. (2024). LightRAG: Simple and Fast Retrieval-Augmented Generation. *arXiv:2410.05779*.
- Lewis, P. et al. (2020). Retrieval-Augmented Generation for Knowledge-Intensive NLP Tasks. *NeurIPS*, 33.
- Mao, K. et al. (2024). ArxivQA: A Dataset for Paper Retrieval Agent Evaluation. *arXiv*.

---

## License

[Apache License 2.0](./LICENSE)
