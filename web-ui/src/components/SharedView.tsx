import { useState, useEffect, useMemo } from 'react';
import { Link, useParams } from 'react-router-dom';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { getSharedBookmark } from '../api/client';
import type { SharedBookmarkData } from '../api/client';
import './MyPage.css';
import SEOHead from './SEOHead';
import { copyToClipboard } from '../utils/clipboard';

type SharedError = 'not_found' | 'expired' | 'unknown' | null;
const SITE_URL = 'https://jiphyeonjeon.kr';
interface SharedPaperSummary {
  title?: string;
  authors?: string[];
  year?: number | string;
  url?: string;
  pdf_url?: string;
  doi?: string;
}

function publicPaperUrl(paper: SharedPaperSummary): string | null {
  const candidates = [paper.pdf_url, paper.url, paper.doi ? `https://doi.org/${paper.doi}` : null];
  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      const url = new URL(candidate);
      if (url.protocol === 'https:') return url.toString();
    } catch { /* malformed public metadata has no action */ }
  }
  return null;
}

export default function SharedView() {
  const { token } = useParams<{ token: string }>();
  return <SharedReport key={token} token={token} />;
}

function SharedReport({ token }: { token?: string }) {
  const [attempt, setAttempt] = useState(0);
  const [data, setData] = useState<SharedBookmarkData | null>(null);
  const [loading, setLoading] = useState(!!token);
  const [error, setError] = useState<SharedError>(token ? null : 'not_found');
  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      setLoading(true);
      setError(null);
      getSharedBookmark(token)
        .then((result) => {
          if (!cancelled) setData(result);
        })
        .catch((err) => {
          if (cancelled) return;
          const status = err?.response?.status;
          if (status === 410) setError('expired');
          else if (status === 404) setError('not_found');
          else setError('unknown');
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    });
    return () => {
      cancelled = true;
    };
  }, [token, attempt]);

  const seo = (
    <SEOHead
      title={data?.title ? `${data.title} | 집현전 공유 리포트` : '공유 리포트 | 집현전'}
      description="공유받은 논문 리뷰와 출처를 읽어보세요."
      canonical={token ? `${SITE_URL}/share/${token}` : undefined}
      robots="noindex,nofollow"
    />
  );

  if (loading) {
    return (
      <main className="shared-view" id="main" tabIndex={-1}>
        {seo}
        <div className="shared-view-loading" role="status">
          <div className="shared-view-spinner" />
          공유 리포트를 불러오는 중…
        </div>
      </main>
    );
  }

  if (error || !data) {
    return (
      <main className="shared-view" id="main" tabIndex={-1}>
        {seo}
        <div className="shared-view-error" role="alert">
          <div className="shared-view-error-icon" aria-hidden="true">
            {error === 'expired' ? (
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" width="48" height="48">
                <circle cx="12" cy="12" r="10" />
                <polyline points="12 6 12 12 16 14" />
              </svg>
            ) : (
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" width="48" height="48">
                <circle cx="12" cy="12" r="10" />
                <line x1="15" y1="9" x2="9" y2="15" />
                <line x1="9" y1="9" x2="15" y2="15" />
              </svg>
            )}
          </div>
          <h1>{error === 'expired' ? '공유 기간이 끝났습니다' : error === 'not_found'
            ? '공유 링크를 찾을 수 없습니다' : '리포트를 불러오지 못했습니다'}</h1>
          <p>{error === 'expired' ? '공유한 사람에게 새 링크를 요청해 주세요.' : error === 'not_found'
            ? '링크가 잘못되었거나 공유가 중단되었습니다. 주소를 다시 확인해 주세요.'
            : '잠시 후 다시 불러오거나 네트워크 연결을 확인해 주세요.'}</p>
          <div className="shared-view-recovery">
            {error !== 'expired' && error !== 'not_found' && (
              <button type="button" className="shared-view-home-btn" onClick={() => setAttempt(value => value + 1)}>
                다시 불러오기
              </button>
            )}
            <Link className="shared-view-home-btn" to="/">집현전 홈으로</Link>
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className="shared-view" id="main" tabIndex={-1}>
      {seo}
      {/* ── Header ── */}
      <header className="shared-view-header">
        <div className="shared-view-header-inner">
          <Link className="shared-view-brand" to="/" aria-label="집현전 홈으로">
            <picture>
              <source srcSet="/Jiphyeonjeon_llama.webp" type="image/webp" />
              <img
                src="/Jiphyeonjeon_llama.png"
                alt=""
                className="shared-view-logo"
                width={128}
                height={128}
                loading="eager"
                fetchPriority="high"
                onError={(e) => { e.currentTarget.style.display = 'none'; }}
              />
            </picture>
            <span className="shared-view-brand-name">집현전</span>
          </Link>
          <span className="shared-view-badge">공유 리포트 · 읽기 전용</span>
        </div>
      </header>

      <SharedReportContent data={data} />

      {/* ── Footer ── */}
      <footer className="shared-view-footer">
        <a href="#main">맨 위로 ↑</a>
      </footer>
    </main>
  );
}


/** The owner sees the same public projection that a link recipient will read. */
export function SharedReportContent({ data, preview = false }: { data: SharedBookmarkData; preview?: boolean }) {
  const [copy, setCopy] = useState<{ index: number; failed: boolean } | null>(null);

  const highlights = useMemo(() => data?.highlights ?? [], [data]);

  const applyHighlights = (children: React.ReactNode): React.ReactNode => {
    if (highlights.length === 0) return children;
    const processNode = (node: React.ReactNode): React.ReactNode => {
      if (typeof node === 'string') {
        let result: React.ReactNode[] = [node];
        for (const hl of highlights) {
          const nextResult: React.ReactNode[] = [];
          for (const part of result) {
            if (typeof part !== 'string') { nextResult.push(part); continue; }
            const idx = part.indexOf(hl.text);
            if (idx === -1) { nextResult.push(part); continue; }
            if (idx > 0) nextResult.push(part.slice(0, idx));
            nextResult.push(
              <mark
                key={`sh-${hl.id}-${idx}`}
                className="mypage-user-highlight shared-hl"
                style={hl.color && hl.color !== '#a5b4fc' ? { background: `${hl.color}33`, borderBottomColor: `${hl.color}aa` } : undefined}
                title={hl.memo || undefined}
              >
                {hl.text}
              </mark>
            );
            if (idx + hl.text.length < part.length) nextResult.push(part.slice(idx + hl.text.length));
          }
          result = nextResult;
        }
        return result.length === 1 ? result[0] : <>{result}</>;
      }
      if (Array.isArray(node)) return node.map((child) => processNode(child));
      return node;
    };
    if (Array.isArray(children)) return children.map((child) => processNode(child));
    return processNode(children);
  };

  const sortedHighlights = useMemo(() =>
    [...highlights].sort((a, b) => (b.significance ?? 3) - (a.significance ?? 3)),
    [highlights],
  );

  const hasReport = Boolean(data.report_markdown?.trim());
  const sections = [
    ...(hasReport ? [{ id: 'shared-report', label: '리포트' }] : []),
    ...(data.papers?.length ? [{ id: 'shared-papers', label: `논문 ${data.papers.length}편` }] : []),
    ...(data.notes ? [{ id: 'shared-notes', label: '연구 메모' }] : []),
    ...(highlights.length ? [{ id: 'shared-highlights', label: `하이라이트 ${highlights.length}개` }] : []),
  ];
  const markdownComponents = highlights.length > 0 ? {
    p: ({ children }: { children?: React.ReactNode }) => <p>{applyHighlights(children)}</p>,
    li: ({ children }: { children?: React.ReactNode }) => <li>{applyHighlights(children)}</li>,
    td: ({ children }: { children?: React.ReactNode }) => <td>{applyHighlights(children)}</td>,
  } : undefined;

  return (
    <>
      {/* ── Hero section ── */}
      <div className="shared-view-hero">
        <div className="shared-view-hero-inner">
          <h1 className="shared-view-title">{data.title || '제목 없는 리포트'}</h1>
          <div className="shared-view-meta">
            <span className="shared-view-meta-item">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="13" height="13">
                <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                <polyline points="14 2 14 8 20 8" />
              </svg>
              논문 {data.num_papers}편
            </span>
            <span className="shared-view-meta-item">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="13" height="13">
                <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
                <line x1="16" y1="2" x2="16" y2="6" /><line x1="8" y1="2" x2="8" y2="6" />
                <line x1="3" y1="10" x2="21" y2="10" />
              </svg>
              {new Date(data.created_at).toLocaleDateString('ko-KR')}
            </span>
          </div>
        </div>
      </div>

      <div className="shared-view-body">
        <div className="shared-view-body-inner">
          {!preview && sections.length > 1 && (
            <nav className="shared-view-toc" aria-label="공유 리포트 목차">
              {sections.map(({ id, label }) => <a key={id} href={`#${id}`}>{label}</a>)}
            </nav>
          )}
          {sections.length === 0 && <p role="status">이 링크에 공유된 내용이 없습니다.</p>}

          {/* ── Report section ── */}
          {hasReport && (
            <section className="shared-view-report" id="shared-report" tabIndex={-1}>
              <h2 className="shared-view-section-title">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="14" height="14">
                  <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                  <polyline points="14 2 14 8 20 8" />
                  <line x1="16" y1="13" x2="8" y2="13" /><line x1="16" y1="17" x2="8" y2="17" />
                  <polyline points="10 9 9 9 8 9" />
                </svg>
                리포트 본문
              </h2>
              <div className="shared-view-report-content mypage-report-content prose-base">
                <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
                  {data.report_markdown}
                </ReactMarkdown>
              </div>
            </section>
          )}

          {/* ── Papers section ── */}
          {data.papers && data.papers.length > 0 && (
            <section className="shared-view-papers" id="shared-papers" tabIndex={-1}>
              <h2 className="shared-view-section-title">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="14" height="14">
                  <path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z" />
                  <path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z" />
                </svg>
                관련 논문 {data.papers.length}편
              </h2>
              <div className="shared-view-papers-list">
                {data.papers.map((p: SharedPaperSummary, i: number) => {
                  const authors = p.authors ?? [];
                  const paperUrl = publicPaperUrl(p);
                  return (
                    <div key={i} className="shared-view-paper-item">
                      <span className="shared-view-paper-num">{i + 1}</span>
                      <div className="shared-view-paper-info">
                        <span className="shared-view-paper-title">{p.title}</span>
                        <span className="shared-view-paper-authors">
                          {authors.slice(0, 3).join(', ')}{authors.length > 3 ? ' et al.' : ''} {p.year && `(${p.year})`}
                        </span>
                      </div>
                      {paperUrl ? (
                        <a className="shared-view-paper-action" href={paperUrl} target="_blank" rel="noopener noreferrer">
                          원문 보기 ↗
                        </a>
                      ) : p.title ? (
                        <button type="button" className="shared-view-paper-action" onClick={() => {
                          copyToClipboard(p.title!).then(() => {
                            setCopy({ index: i, failed: false });
                            window.setTimeout(() => setCopy(current => current?.index === i ? null : current), 1800);
                          }).catch(() => setCopy({ index: i, failed: true }));
                        }}>
                          <span aria-live="polite">
                            {copy?.index === i ? copy.failed ? '복사 실패 · 재시도' : '제목 복사됨' : '제목 복사'}
                          </span>
                        </button>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {data.notes && (
            <section className="shared-view-notes" id="shared-notes" tabIndex={-1}>
              <h2 className="shared-view-section-title">연구 메모</h2>
              <p>{data.notes}</p>
            </section>
          )}

          {/* ── Highlights section ── */}
          {sortedHighlights.length > 0 && (
            <section className="shared-view-highlights" id="shared-highlights" tabIndex={-1}>
              <h2 className="shared-view-section-title">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="14" height="14">
                  <path d="M12 2L2 7l10 5 10-5-10-5z" />
                  <path d="M2 17l10 5 10-5" /><path d="M2 12l10 5 10-5" />
                </svg>
                하이라이트 {sortedHighlights.length}개
              </h2>
              <div className="shared-view-highlights-list">
                {sortedHighlights.map((hl) => (
                  <div key={hl.id} className="shared-view-hl-item">
                    <div className="shared-view-hl-bar" style={hl.color && hl.color !== '#a5b4fc' ? { background: hl.color } : undefined} />
                    <div className="shared-view-hl-body">
                      <div className="shared-view-hl-text">
                        {hl.text}
                      </div>
                      <div className="shared-view-hl-tags">
                        {hl.section && <span className="shared-view-hl-tag section">{hl.section}</span>}
                        {hl.strength_or_weakness && (
                          <span className={`shared-view-hl-tag ${hl.strength_or_weakness}`}>
                            {hl.strength_or_weakness === 'strength' ? '강점' : '한계'}
                          </span>
                        )}
                        {hl.confidence_level && (
                          <span className="shared-view-hl-tag confidence" title={`확신도 ${hl.confidence_level}/5`}>
                            확신도 {hl.confidence_level}/5
                          </span>
                        )}
                      </div>
                      {hl.memo && <div className="shared-view-hl-memo">{hl.memo}</div>}
                      {hl.question_for_authors && (
                        <div className="shared-view-hl-extra">
                          <span className="shared-view-hl-extra-label">저자에게 묻고 싶은 점</span>
                          {hl.question_for_authors}
                        </div>
                      )}
                      {hl.implication && (
                        <div className="shared-view-hl-extra">
                          <span className="shared-view-hl-extra-label">시사점</span>
                          {hl.implication}
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      </div>
    </>
  );
}
