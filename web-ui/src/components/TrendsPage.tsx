import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { arxivUrl, dayLabel, fetchTrends, isStale, newSinceLastVisit, type TrendPaper, type Trends } from '../api/trends';
import SavePaperButton, { SavePaperProvider } from './conversation/SavePaperButton';
import HomeSidebar from './home/HomeSidebar';
import './home/HomeWorkspace.css';
import './home/Workspace.css';
import './home/Trends.css';

const PAGE = 30;
const question = (paper: TrendPaper) =>
  `「${paper.title}」(arXiv:${paper.arxiv_id})의 핵심 방법과 한계를 관련 연구와 비교해 줘`;

/** Public list of the newest arXiv papers, each one step from a question or a save. */
export default function TrendsPage() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [trends, setTrends] = useState<Trends>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [fresh, setFresh] = useState(new Set<string>());
  const [find, setFind] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const [openedAt] = useState(() => Date.now());

  useEffect(() => {
    const controller = new AbortController();
    fetchTrends(controller.signal)
      .then(data => { if (!controller.signal.aborted) { setTrends(data); setFresh(newSinceLastVisit(data)); } })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [attempt]);

  const ask = (researchDraft: string) => navigate('/', { state: { researchDraft } });
  const field = trends?.fields.find(item => item.code === params.get('field'))?.code;
  const words = find.toLowerCase().split(/\s+/).filter(Boolean);
  const items = trends?.items.filter(item => (!field || item.field === field)
    && words.every(word => `${item.title} ${item.abstract} ${item.summary_ko ?? ''}`.toLowerCase().includes(word))) ?? [];
  const added = items.filter(item => fresh.has(item.arxiv_id)).length;
  const at = trends?.generated_at ? new Date(trends.generated_at) : undefined;
  const label = (code: string) => trends?.fields.find(item => item.code === code)?.label ?? code;

  return (
    <div className="home-shell">
      <HomeSidebar onNew={() => navigate('/')} onAsk={ask} />
      <main id="main" tabIndex={-1} className="ws-page" aria-labelledby="trends-title">
        <div className="ws-page-top"><h1 id="trends-title">연구 동향</h1></div>
        <div className="trends" aria-busy={!trends && !failed}>
          <p className="trends-note">arXiv 새 논문을 최신순으로 보여 드려요. 인기나 품질 순위가 아닙니다.
            {trends?.items.some(item => item.summary_ko) && ' 한국어 설명은 AI가 초록만 읽고 썼으니 원문을 확인해 주세요.'}</p>
          {at && (isStale(at.toISOString(), openedAt)
            ? <p className="trends-stale" role="status">{at.toLocaleDateString('ko-KR', { month: 'long', day: 'numeric' })}에 모은 목록이에요. 그 뒤로 새 논문을 가져오지 못했어요.</p>
            : <p className="trends-note">{at.toLocaleString('ko-KR', { month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' })} 갱신</p>)}

          {failed ? (
            <div role="alert" className="trends-message">연구 동향을 불러오지 못했어요.{' '}
              <button type="button" onClick={() => { setFailed(false); setAttempt(n => n + 1); }}>다시 시도</button>
            </div>
          ) : !trends ? <p role="status" className="trends-message">새 논문을 불러오는 중…</p>
            : !trends.items.length ? <p className="trends-message">아직 모은 논문이 없어요.</p> : (
              <>
                <div className="trends-fields" role="group" aria-label="분야">
                  {[{ code: undefined, label: '전체' }, ...trends.fields].map(item => (
                    <button key={item.code ?? 'all'} type="button" aria-pressed={field === item.code}
                      onClick={() => { setLimit(PAGE); setParams(item.code ? { field: item.code } : {}, { replace: true }); }}>{item.label}</button>
                  ))}
                  <input type="search" aria-label="목록에서 찾기" placeholder="제목·초록에서 찾기" value={find}
                    onChange={event => { setLimit(PAGE); setFind(event.target.value); }} />
                  <span role="status">{items.length}편{added > 0 && ` · 새 논문 ${added}편`}</span>
                </div>
                {!items.length && <p className="trends-message">이 목록에는 맞는 논문이 없어요.{' '}
                  {words.length > 0 && <button type="button" onClick={() => ask(find.trim())}>집현전에서 찾아보기</button>}</p>}
                <SavePaperProvider onLogin={() => {}}>
                  <ol className="trends-list">
                    {items.slice(0, limit).map(paper => (
                      <li key={paper.arxiv_id}>
                        <h2 lang="en"><a href={arxivUrl(paper.arxiv_id)} target="_blank" rel="noopener noreferrer">{paper.title}</a></h2>
                        {paper.summary_ko ? <p>{paper.summary_ko}</p> : <p className="trends-abstract" lang="en">{paper.abstract}</p>}
                        <details><summary>초록 보기</summary><p lang="en">{paper.abstract}</p></details>
                        <div>
                          <span>{fresh.has(paper.arxiv_id) && <b>새 논문</b>}{[label(paper.field), paper.authors[0] && paper.authors[0] + (paper.authors.length > 1 ? ' 외' : ''),
                            `${dayLabel(paper.published_date)} 제출`].filter(Boolean).join(' · ')}</span>
                          <button type="button" className="trends-ask" aria-label={`질문 작성 · ${paper.title}`}
                            onClick={() => ask(question(paper))}>질문 작성</button>
                          <SavePaperButton paper={{
                            doc_id: paper.arxiv_id, title: paper.title, authors: paper.authors, arxiv_id: paper.arxiv_id,
                            year: paper.published_date.slice(0, 4), venue: 'arXiv', url: arxivUrl(paper.arxiv_id),
                            pdf_url: `https://arxiv.org/pdf/${paper.arxiv_id}`,
                          }} />
                        </div>
                      </li>
                    ))}
                  </ol>
                </SavePaperProvider>
                {items.length > limit && <button type="button" className="trends-more" onClick={() => setLimit(n => n + PAGE)}>
                  더 보기 · {items.length - limit}편 남음</button>}
                <p className="trends-note" lang="en">Thank you to arXiv for use of its open access interoperability.</p>
              </>
            )}
        </div>
      </main>
    </div>
  );
}
