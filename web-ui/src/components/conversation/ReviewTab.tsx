import { useEffect, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  classifyPosterError,
  classifyPosterResponse,
  downloadPosterPdf,
  generatePoster,
  generatePosterDirect, getReviewReport, getReviewStatus,
  getVerificationDetail,
  retryDeepReview,
  type ClassifiedPosterResponse,
  type ReviewReportResponse,
  type VerificationDetailResponse,
  type VerificationClaim,
} from '../../api/review';
import ReportTabs, { type ReportTab } from '../mypage/ReportTabs';
import { usePosterPreview } from './usePosterPreview';
import { claimEvidence, verificationStatusLabel } from './conversationBlocks';
import { viewerHrefForPaper } from '../../utils/blogPaperReference';

interface ReviewTabProps {
  sessionId: string;
  title: string;
  standalone?: boolean;
  section?: 'verification' | 'poster';
  savedReport?: ReviewReportResponse;
  posterPreview?: ReturnType<typeof usePosterPreview>;
  onReplacement?: (sessionId: string) => void;
}

type LoadState = 'loading' | 'ready' | 'gone' | 'pending' | 'failed' | 'interrupted' | 'error';

const httpStatusOf = (error: unknown): number | undefined => (error as { response?: { status?: number } })?.response?.status;

const saveBlob = (blob: Blob, filename: string) => {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
};

const verificationMethodLabel = (method?: string) => ({
  model: '모델 판정', verbatim: '원문 문장 일치', table_cell: '표의 행·열 대조',
  exact_match: '이전 수치 매칭', similarity_exact: '고유사도 일치',
  similarity_fallback: '유사도 기반 보조 판정', legacy_unknown: '이전 형식 판정',
}[method ?? ''] ?? '판정 방식 미상');

const conditionLabels = {
  dataset: '데이터셋', split: '분할', model: '모델', budget: '예산', protocol: '평가 절차',
};

function claimStatus(claim: VerificationClaim) {
  const stored = claim.verification_status ?? claim.evidences?.[0]?.verification_status;
  if (stored !== 'verified') return stored;
  const src = claim.evidence_source;
  if (!src?.paper_id || src.paper_id !== claim.source_paper_id || src.scope !== 'full_text' || !claim.evidence) return 'unverified';
  if (claim.verification_method === 'model') return 'partially_verified';
  if (claim.verification_method === 'table_cell' && src.table && src.row && src.column && src.value
    && [src.row, src.column, src.value].join(' | ') === claim.evidence) return 'verified';
  const normalize = (s: string) => s.trim().replace(/\s+/g, ' ').replace(/\.$/, '');
  if (claim.verification_method === 'verbatim' && normalize(claim.text) === normalize(claim.evidence)) return 'verified';
  return 'unverified';
}

const normalizePaperIdentity = (value: unknown): string => {
  const raw = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (!raw) return '';
  const doi = raw.replace(/^(?:doi:\s*|https?:\/\/(?:dx\.)?doi\.org\/)/, '');
  if (/^10\.\d{4,9}\//.test(doi)) return `doi:${doi}`;
  const arxiv = raw.match(/(?:arxiv:\s*|arxiv\.org\/(?:abs|pdf)\/)?(\d{4}\.\d{4,5})(?:v\d+)?(?:\.pdf)?$/)?.[1];
  if (arxiv) return `arxiv:${arxiv}`;
  return raw.startsWith('provider:') ? raw : raw;
};

const paperIdentity = (paper: Record<string, unknown>): string[] => [
  paper.result_key, paper.doc_id, paper.id, paper.doi,
  paper.arxiv_id && `arxiv:${paper.arxiv_id}`,
  paper.openalex_id && `provider:openalex:${paper.openalex_id}`,
  paper.semantic_scholar_id && `provider:semantic_scholar:${paper.semantic_scholar_id}`,
  paper.pmid && `provider:pubmed:${paper.pmid}`,
].map(normalizePaperIdentity).filter(Boolean);

/**
 * The conversation's one place for a deep review: report, claim-level
 * verification, poster and export. Mount with `key={sessionId}`.
 */
function ReviewTab({ sessionId, title, section, standalone, savedReport, posterPreview, onReplacement }: ReviewTabProps) {
  const [activeTab, setActiveTab] = useState<ReportTab>('report');
  const [activeSessionId, setActiveSessionId] = useState(sessionId);
  const [loadState, setLoadState] = useState<LoadState>('loading');
  const [report, setReport] = useState<ReviewReportResponse | null>(null);
  const [verification, setVerification] = useState<VerificationDetailResponse | null>(null);
  const [verificationFailed, setVerificationFailed] = useState(false);
  const localPreview = usePosterPreview(activeSessionId);
  const { poster, busy: posterBusy, error: posterError, update } =
    posterPreview?.sessionId === activeSessionId ? posterPreview : localPreview;
  const [usingSaved, setUsingSaved] = useState(false);
  const [verificationAttempt, setVerificationAttempt] = useState(0);
  const [pdfBusy, setPdfBusy] = useState(false);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [loadMessage, setLoadMessage] = useState('');
  const [retrying, setRetrying] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let polls = 0;
    const loadReport = async () => {
      try {
        const data = await getReviewReport(activeSessionId);
        if (cancelled) return;
        setReport(data);
        setUsingSaved(false);
        setLoadState('ready');
      } catch (error) {
        if (cancelled) return;
        const http = httpStatusOf(error);
        if (savedReport?.report_markdown && http !== 401 && http !== 403) {
          setReport(savedReport);
          setUsingSaved(true);
          setLoadState('ready');
          return;
        }
        if (http === 404) { setLoadState('gone'); return; }
        if (http !== 400) { setLoadState('error'); return; }
        try {
          const status = await getReviewStatus(activeSessionId);
          if (cancelled) return;
          setLoadMessage(status.progress || '');
          if (status.status === 'completed') {
            setLoadState('error');
            setLoadMessage('완료 상태지만 리포트를 아직 불러올 수 없습니다.');
            return;
          }
          if (status.status === 'processing' || status.status === 'analyzing') {
            setLoadState('pending');
            polls += 1;
            if (polls > 240) {
              setLoadState('error');
              setLoadMessage('상태 확인 시간이 길어지고 있습니다.');
              return;
            }
            timer = setTimeout(loadReport, 2500);
          } else if (status.status === 'interrupted' || status.status === 'cancelled') {
            setLoadState('interrupted');
          } else if (status.status === 'failed' || status.status === 'error') {
            setLoadState('failed');
          } else {
            setLoadState('error');
          }
        } catch { if (!cancelled) setLoadState('error'); }
      }
    };
    void loadReport();
    return () => { cancelled = true; if (timer) clearTimeout(timer); };
  }, [activeSessionId, attempt, savedReport]);

  useEffect(() => {
    if (section === 'poster' || loadState !== 'ready') return;
    let cancelled = false;
    getVerificationDetail(activeSessionId)
      .then(detail => { if (!cancelled) setVerification(detail); })
      .catch(() => { if (!cancelled) setVerificationFailed(true); });
    return () => { cancelled = true; };
  }, [activeSessionId, loadState, section, verificationAttempt]);

  const retryReview = async () => {
    if (retrying) return;
    if (!window.confirm('같은 논문으로 새 리뷰를 시작합니다. AI 사용량이 새로 발생할 수 있어요. 계속할까요?')) return;
    setRetrying(true);
    try {
      const result = await retryDeepReview(activeSessionId);
      setReport(null);
      setVerification(null);
      setVerificationFailed(false);
      setLoadMessage('');
      setRetrying(false);
      setLoadState('loading');
      setActiveSessionId(result.session_id);
      onReplacement?.(result.session_id);
    } catch {
      setLoadMessage('새 리뷰를 시작하지 못했습니다. 잠시 후 다시 시도해 주세요.');
      setRetrying(false);
    }
  };

  const makePoster = async () => {
    if (!report || posterBusy) return;
    update({ busy: true, error: null });
    const direct = async () => classifyPosterResponse(await generatePosterDirect(report.report_markdown, report.num_papers || 1));
    try {
      let result: ClassifiedPosterResponse;
      try {
        result = usingSaved ? await direct() : classifyPosterResponse(await generatePoster(activeSessionId));
        // The session's poster path can be unavailable while its report is not; the report is enough.
        if (!usingSaved && !result.canPreview && result.canUseDirectFallback) result = await direct();
      } catch (error) {
        if (usingSaved || !classifyPosterError(error).canUseDirectFallback) throw error;
        result = await direct();
      }
      if (result.canPreview) {
        update({ poster: {
          html: result.posterHtml,
          warning: result.status === 'degraded'
            ? result.warning || '포스터가 일부 제한된 상태로 만들어졌어요. 내용을 확인한 뒤 사용하세요.'
            : null,
        } });
      } else {
        update({ error: `포스터를 만들지 못했어요. ${result.error || ''}`.trim() });
      }
    } catch (error) {
      update({ error: `포스터를 만들지 못했어요. ${classifyPosterError(error).error || ''}`.trim() });
    } finally {
      update({ busy: false });
    }
  };

  const downloadPdf = async () => {
    if (!poster) return;
    setPdfBusy(true);
    setPdfError(null);
    try {
      const { blob, filename } = await downloadPosterPdf(poster.html);
      saveBlob(blob, filename);
    } catch (error) {
      const failure = classifyPosterError(error);
      setPdfError(failure.errorCode === 'poster_pdf_unavailable'
        ? '이 서버는 PDF 내보내기를 지원하지 않아요.'
        : `PDF를 만들지 못했어요. ${failure.error || ''}`.trim());
    } finally {
      setPdfBusy(false);
    }
  };

  const exportMarkdown = () => {
    if (!report) return;
    const safeTitle = title.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'review';
    saveBlob(new Blob([report.report_markdown], { type: 'text/markdown' }), `${safeTitle}.md`);
  };

  if (loadState === 'loading') return <p className="conv-artifact-empty" role="status">리뷰를 불러오는 중…</p>;
  if (loadState === 'gone') {
    return (
      <p className="conv-artifact-empty" role="status">
        <span className="home-chip">확인 불가</span> 리뷰 세션을 더 이상 찾을 수 없어요. 다시 요청하면 새로 시작합니다.
      </p>
    );
  }
  if (loadState === 'pending') return (
    <p className="conv-artifact-empty" role="status">리뷰가 진행 중입니다. {loadMessage || '완료되면 이 화면에 결과가 표시됩니다.'}</p>
  );
  if (loadState === 'failed' || loadState === 'interrupted') return (
    <div className="conv-artifact-empty" role="alert">
      <p>{loadState === 'failed' ? '리뷰가 실패했습니다.' : '리뷰 작업이 중단됐습니다.'} {loadMessage}</p>
      <button type="button" className="conv-btn" onClick={retryReview} disabled={retrying}>
        {retrying ? '새 리뷰 시작 중…' : '같은 논문으로 새 리뷰 시작'}
      </button>
    </div>
  );
  if (loadState === 'error' || !report) return (
    <div className="conv-artifact-empty" role="alert">
      <p>리뷰를 불러오지 못했습니다. {loadMessage}</p>
      <button type="button" className="conv-btn" onClick={() => { setLoadState('loading'); setAttempt(value => value + 1); }}>다시 불러오기</button>
    </div>
  );

  const stats = report.verification_stats ?? verification?.verification_stats ?? null;
  const claims = verification?.claims ?? [];
  const view = standalone ? activeTab : section;
  const readerTitle = report.papers?.[0]?.title || report.report_markdown.match(/^#\s+(.+)$/m)?.[1] || title;
  const hasLegacy = claims.some(c =>
    (c.verification_status ?? c.evidences?.[0]?.verification_status) === 'verified' && claimStatus(c) !== 'verified');

  return (
    <>
      {standalone && (
        <>
          <div className="mypage-review-heading">
            <p className="mypage-report-kicker">딥리뷰 · 논문 {report.num_papers || 1}편</p>
            <button type="button" className="mypage-export-btn" onClick={exportMarkdown}>.md 내보내기</button>
            <h1 className="mypage-report-title">{readerTitle}</h1>
          </div>
          <ReportTabs tabs={['report', 'verification', 'poster']} activeTab={activeTab} setActiveTab={setActiveTab} />
        </>
      )}
    <div className={standalone ? 'conv-report mypage-report-scroll' : 'conv-report'}
      role={standalone ? 'tabpanel' : undefined} tabIndex={standalone ? 0 : undefined}
      id={standalone ? `report-panel-${activeTab}` : undefined}
      aria-labelledby={standalone ? `report-tab-${activeTab}` : undefined}>
      {usingSaved && <p className="conv-note" role="status">원본 리뷰를 불러오지 못해 저장된 리포트를 사용합니다.</p>}
      {!view && <div className="conv-report-actions">
        <button type="button" className="conv-btn" onClick={exportMarkdown}>.md 내보내기</button>
      </div>}
      {view !== 'poster' && hasLegacy && <p>이전 판정 중 원문과 직접 대조할 수 없는 항목은 다시 확인해 주세요.</p>}
      {view !== 'poster' && verification && !hasLegacy && claims.length > 0 && stats && stats.total_claims > 0 && (
        <div className="conv-report-stats">
          <strong>완전 확인 {Math.round((stats.verified_rate ?? (stats.verifiable_claims ? stats.verified / stats.verifiable_claims : 0)) * 100)}%</strong>
          <span>검증 가능 주장 {stats.verifiable_claims}개 중 확인 {stats.verified} · 부분 확인 {stats.partially_verified} · 미확인 {stats.unverified}{stats.contradicted > 0 && ` · 원문 불일치 ${stats.contradicted}`}</span>
          {stats.verification_methods?.similarity_fallback ? (
            <small>유사도 기반 보조 판정 {stats.verification_methods.similarity_fallback}건 포함</small>
          ) : null}
        </div>
      )}
      {(!view || view === 'report') && <div className="conv-markdown">
        <ReactMarkdown remarkPlugins={[remarkGfm]}>{report.report_markdown}</ReactMarkdown>
      </div>}

      {(!view || view === 'verification') && <section className="conv-report-section" aria-labelledby={`verify-${activeSessionId}`}>
        <h3 id={`verify-${activeSessionId}`} className="conv-report-heading">검증 상세</h3>
        {verificationFailed ? (
          <div className="conv-note" role="alert">
            <p>검증 상세를 불러오지 못했어요.</p>
            <button type="button" className="conv-btn" onClick={() => {
              setVerificationFailed(false);
              setVerificationAttempt(value => value + 1);
            }}>검증 다시 불러오기</button>
          </div>
        ) : !verification ? (
          <p className="conv-note" role="status">검증 상세를 불러오는 중…</p>
        ) : claims.length === 0 && !stats && !usingSaved && report.mode !== 'full' ? (
          // Fast reviews (the chat default) skip claim verification entirely.
          <p className="conv-note">빠른 리뷰에는 주장 검증 단계가 없어요. &lsquo;정밀 리뷰 해줘&rsquo;라고 요청하면 주장 검증까지 수행합니다.</p>
        ) : claims.length === 0 ? (
          <p className="conv-note">검증한 주장이 없어요.</p>
        ) : (
          <table className="conv-claims">
            <thead>
              <tr><th scope="col">주장</th><th scope="col">상태</th><th scope="col">원문 근거</th></tr>
            </thead>
            <tbody>
              {claims.map(claim => {
                const effective = claimStatus(claim);
                const src = claim.evidence_source;
                const conditions = (Object.keys(conditionLabels) as Array<keyof typeof conditionLabels>)
                  .filter(key => src?.conditions?.[key])
                  .map(key => conditionLabels[key] + ' ' + src?.conditions?.[key]).join(' · ');
                const status = effective === 'verified' && conditions ? '조건부 확인' : verificationStatusLabel(effective);
                const location = [src?.scope === 'abstract' && '초록', src?.page && src.page + '쪽',
                  src?.table ?? src?.section, src?.row, src?.column].filter(Boolean).join(' · ');
                const paperId = claim.evidence_source?.paper_id;
                const normalizedPaperId = normalizePaperIdentity(paperId);
                const paper = report.papers?.find(item => normalizedPaperId && paperIdentity(item).includes(normalizedPaperId));
                return (
                  <tr key={claim.id}>
                    <td>{claim.text}</td>
                    <td>
                      {status ? <span className={`conv-claim-status is-${effective}`}>{status}</span> : '—'}
                      {status && <small className="conv-claim-method">{verificationMethodLabel(claim.verification_method)}</small>}
                    </td>
                    <td>
                      <p>{claimEvidence(claim) ?? '—'}</p>
                      {paperId && (
                        <div className="conv-claim-source">
                          <span>{paper?.title || paperId}{location && ` · ${location}`}</span>
                          {conditions && <small>{conditions}</small>}
                          {paper && <a href={viewerHrefForPaper(paper, 'bookmark')} target="_blank" rel="noopener noreferrer">원문 열기 ↗</a>}
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>}

      {(!view || view === 'poster') && <section className="conv-report-section" aria-labelledby={`poster-${activeSessionId}`}>
        <h3 id={`poster-${activeSessionId}`} className="conv-report-heading">포스터</h3>
        {!poster ? (
          <>
            <p className="conv-note">리포트의 핵심 내용을 한 장으로 정리하고 PDF로 내려받을 수 있어요. 생성 시 AI 사용량이 발생할 수 있습니다.</p>
            <button type="button" className="conv-btn conv-btn-primary" onClick={makePoster} disabled={posterBusy}>
              {posterBusy ? '포스터 만드는 중…' : '포스터 생성'}
            </button>
            {posterError && <p className="conv-error-text" role="alert">{posterError}</p>}
          </>
        ) : (
          <>
            {poster.warning && <p className="conv-note">{poster.warning}</p>}
            <div className="conv-report-actions">
              <button type="button" className="conv-btn" onClick={downloadPdf} disabled={pdfBusy}>
                {pdfBusy ? 'PDF 만드는 중…' : 'PDF 내려받기'}
              </button>
            </div>
            {pdfError && <p className="conv-error-text" role="alert">{pdfError}</p>}
            {/* Same sandboxed preview as the search page's poster modal. */}
            <iframe className="conv-poster" srcDoc={poster.html} sandbox="" title={`${title} 포스터 미리보기`} />
          </>
        )}
      </section>}
    </div>
    </>
  );
}

export default ReviewTab;
