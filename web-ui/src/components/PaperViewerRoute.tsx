import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import LazyLoadErrorBoundary from './LazyLoadErrorBoundary';
import SEOHead from './SEOHead';
import { useAuth } from '../contexts/AuthContext';
import { getBookmarkDetail } from '../api/bookmarks';
import type { HighlightItem } from '../api/client';
import './PaperViewerRoute.css';

const PaperViewerPanel = lazy(() => import('./mypage/PaperViewerPanel'));

const SITE_URL = 'https://jiphyeonjeon.kr';

// Where the reader came from; the viewer itself is the same for all of them.
const SOURCE_KICKER: Record<string, string> = {
  'blog-reference': '블로그 참고 논문',
  search: '검색 결과',
  recommendation: '추천 논문',
  curriculum: '커리큘럼 논문',
  bookmark: '북마크 논문',
};

function splitAuthors(value: string | null): string[] {
  return value
    ?.split(';')
    .map((author) => author.trim())
    .filter(Boolean) ?? [];
}

function parseYear(value: string | null): number | undefined {
  if (!value) return undefined;
  const year = Number(value);
  return Number.isFinite(year) ? year : undefined;
}

function normalizeUrl(value: string | null): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    if (url.protocol === 'http:' || url.protocol === 'https:') {
      return url.toString();
    }
  } catch {
    return undefined;
  }
  return undefined;
}

const normalized = (value: unknown, stripVersion = false) => {
  const clean = String(value ?? '').trim().toLowerCase()
    .replace(/^(?:doi:\s*)?(?:https?:\/\/(?:dx\.)?doi\.org\/)?/i, '');
  return stripVersion ? clean.replace(/v\d+$/i, '') : clean;
};

function samePaper(left: Record<string, unknown>, right: Record<string, unknown>): boolean {
  for (const field of ['doi', 'arxiv_id', 'openalex_id', 'semantic_scholar_id', 'pmid']) {
    const a = normalized(left[field], field === 'arxiv_id');
    const b = normalized(right[field], field === 'arxiv_id');
    if (a && b) return a === b;
  }
  for (const field of ['url', 'pdf_url']) {
    const a = normalizeUrl(String(left[field] ?? ''));
    const b = normalizeUrl(String(right[field] ?? ''));
    if (a && b) return a === b;
  }
  // Titles identify display text, not papers. A title-only viewer remains
  // usable, but cannot mutate a saved record.
  return false;
}

function paperFingerprint(paper: Record<string, unknown>): string {
  for (const field of ['doi', 'arxiv_id', 'openalex_id', 'semantic_scholar_id', 'pmid']) {
    const value = normalized(paper[field], field === 'arxiv_id');
    if (value) return `${field}:${value}`;
  }
  for (const field of ['url', 'pdf_url']) {
    const value = normalizeUrl(String(paper[field] ?? ''));
    if (value) return `${field}:${value}`;
  }
  return '';
}

function readingKey(bookmarkId: string, paper: Record<string, unknown>): string {
  let owner = 'unknown';
  try { owner = localStorage.getItem('username') || owner; } catch { /* scoped fallback */ }
  return `jh.pdfPage:${encodeURIComponent(owner)}:${encodeURIComponent(bookmarkId)}:${encodeURIComponent(
    paper.doi ? normalized(paper.doi) : paperFingerprint(paper),
  )}`;
}

export default function PaperViewerRoute() {
  const location = useLocation();
  const navigate = useNavigate();
  const { isAuthenticated } = useAuth();
  // Opened in a fresh tab there is nothing to go back to; closing is the honest control.
  const hasHistory = window.history.length > 1;
  const params = useMemo(() => new URLSearchParams(location.search), [location.search]);
  const bookmarkId = params.get('bookmarkId')?.trim() || null;
  const [saved, setSaved] = useState<{ id: string; highlights: HighlightItem[]; fingerprint: string } | null>(null);

  const paper = useMemo(() => {
    const title = params.get('title')?.trim();
    if (!title) return null;

    return {
      title,
      authors: splitAuthors(params.get('authors')),
      year: parseYear(params.get('year')),
      pdf_url: normalizeUrl(params.get('pdf_url')),
      doi: params.get('doi')?.trim() || undefined,
      arxiv_id: params.get('arxiv_id')?.trim() || undefined,
      openalex_id: params.get('openalex_id')?.trim() || undefined,
      semantic_scholar_id: params.get('semantic_scholar_id')?.trim() || undefined,
      pmid: params.get('pmid')?.trim() || undefined,
      url: normalizeUrl(params.get('url')),
      source: params.get('source')?.trim() || 'blog-reference',
    };
  }, [params]);

  useEffect(() => {
    if (!isAuthenticated || !bookmarkId || !paper) return;
    const controller = new AbortController();
    getBookmarkDetail(bookmarkId, controller.signal).then(detail => {
      if (controller.signal.aborted) return;
      const papers: Record<string, unknown>[] = Array.isArray(detail?.papers) ? detail.papers : [];
      if (!papers.some(item => samePaper(item, paper))) { setSaved(null); return; }
      setSaved({ id: bookmarkId, highlights: Array.isArray(detail?.highlights) ? detail.highlights : [], fingerprint: paperFingerprint(paper) });
    }).catch(() => { if (!controller.signal.aborted) setSaved(null); });
    return () => controller.abort();
  }, [bookmarkId, isAuthenticated, paper]);
  const boundSaved = isAuthenticated && paper && saved?.id === bookmarkId && saved.fingerprint === paperFingerprint(paper) ? saved : null;

  const initialPage = useMemo(() => {
    if (!paper || !boundSaved) return 1;
    try { return Math.max(1, Number(localStorage.getItem(readingKey(boundSaved.id, paper))) || 1); } catch { return 1; }
  }, [paper, boundSaved]);
  const rememberPage = useCallback((page: number) => {
    if (!paper || !boundSaved) return;
    try { localStorage.setItem(readingKey(boundSaved.id, paper), String(page)); } catch { /* optional preference */ }
  }, [paper, boundSaved]);

  const openDraft = useCallback((researchDraft: string) => {
    if (!paper) return;
    navigate('/', { state: {
      researchDraft,
      researchRef: boundSaved ? { kind: 'bookmark', id: boundSaved.id, title: paper.title } : undefined,
      researchPaper: {
        title: paper.title, doi: paper.doi, arxiv_id: paper.arxiv_id,
        openalex_id: paper.openalex_id, semantic_scholar_id: paper.semantic_scholar_id,
        pmid: paper.pmid, url: paper.url,
      },
    } });
  }, [boundSaved, navigate, paper]);

  const identifier = paper?.doi ? `DOI ${paper.doi}`
    : paper?.arxiv_id ? `arXiv:${paper.arxiv_id}`
    : paper?.pmid ? `PMID ${paper.pmid}`
    : paper?.openalex_id ? `OpenAlex ${paper.openalex_id}`
    : paper?.semantic_scholar_id ? `Semantic Scholar ${paper.semantic_scholar_id}` : '';
  const citation = paper ? [`「${paper.title}」`, paper.authors[0], paper.year, identifier].filter(Boolean).join(' · ') : '';

  const askPaper = () => {
    if (!paper) return;
    openDraft(`${citation}\n이 논문의 핵심 주장과 실험 조건을 근거와 함께 설명해 줘.`);
  };

  const askSelection = useCallback((text: string, action: 'explain' | 'translate', pages: string) => {
    if (!paper) return;
    const request = action === 'translate'
      ? '다음 원문을 한국어로 번역하고 중요한 용어는 원문을 함께 표시해 줘.'
      : '다음 원문이 논문에서 무엇을 뜻하는지 전제와 한계를 포함해 설명해 줘.';
    openDraft(`${citation} · PDF ${pages}쪽\n${request}\n\n“${text}”`);
  }, [citation, openDraft, paper]);

  const pageTitle = paper ? `${paper.title} | Jiphyeonjeon Paper Viewer` : 'Paper Viewer | Jiphyeonjeon';
  const canonical = `${SITE_URL}/paper-viewer${location.search}`;

  return (
    <main className="paper-viewer-route" id="main" tabIndex={-1}>
      <SEOHead
        title={pageTitle}
        description="집현전 Paper Viewer에서 논문 PDF를 바로 읽고 확인합니다."
        canonical={canonical}
        // Every shared PDF link is a unique ?title=…&pdf_url=… combo; keep these
        // thin, near-duplicate viewer pages out of the index (follow so the
        // links still pass) so they don't dilute crawl budget for /blog.
        robots="noindex,follow"
      />
      <header className="paper-viewer-route-header">
        <button className="paper-viewer-route-back" onClick={() => (hasHistory ? navigate(-1) : window.close())} type="button">
          {hasHistory ? '← 돌아가기' : '✕ 닫기'}
        </button>
        <Link className="paper-viewer-route-brand" to="/">
          <span className="paper-viewer-route-brand-mark">集</span>
          <span>집현전 논문 뷰어</span>
        </Link>
      </header>

      {paper ? (
        <section className="paper-viewer-route-body" aria-label={`${paper.title} PDF 뷰어`}>
          <div className="paper-viewer-route-titlebar">
            <div>
              <p className="paper-viewer-route-kicker">{SOURCE_KICKER[paper.source] ?? '논문 PDF'}</p>
              <h1>{paper.title}</h1>
              {(paper.authors.length > 0 || paper.year) && (
                <p className="paper-viewer-route-meta">
                  {paper.authors.slice(0, 4).join(', ')}{paper.authors.length > 4 ? ' et al.' : ''}
                  {paper.year ? `${paper.authors.length > 0 ? ' · ' : ''}${paper.year}` : ''}
                </p>
              )}
            </div>
            <div className="paper-viewer-route-actions">
              {boundSaved && <Link to={`/mypage?bookmark=${encodeURIComponent(boundSaved.id)}`}
                state={{ fromLibrary: 'saved', openNotes: true }}>저장 메모 열기</Link>}
              <button type="button" onClick={askPaper}>이 논문으로 질문</button>
            </div>
          </div>

          <div className="paper-viewer-route-panel-wrap">
            <LazyLoadErrorBoundary>
              <Suspense fallback={<div className="paper-viewer-route-loading" role="status">뷰어 불러오는 중…</div>}>
                <PaperViewerPanel
                  bookmarkDetail={{ papers: [paper] }}
                  loadingDetail={false}
                  hasSelectedBookmark={true}
                  autoSelectFirst={true}
                  canAnnotate={isAuthenticated}
                  bookmarkId={boundSaved?.id}
                  highlights={boundSaved?.highlights}
                  highlightsSource={boundSaved ? 'saved' : 'temporary'}
                  initialPage={initialPage}
                  onPageChange={rememberPage}
                  onAskSelection={askSelection}
                />
              </Suspense>
            </LazyLoadErrorBoundary>
          </div>
        </section>
      ) : (
        <section className="paper-viewer-route-empty">
          <h1>논문 정보를 찾을 수 없습니다</h1>
          <p>이 링크에 논문 제목이나 PDF 정보가 없습니다. 논문을 연 화면에서 다시 시도해 주세요.</p>
          <Link to="/">홈으로</Link>
        </section>
      )}
    </main>
  );
}
