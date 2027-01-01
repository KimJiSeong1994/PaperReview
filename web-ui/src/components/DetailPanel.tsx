import { useState } from 'react';
import './DetailPanel.css';
import { KciCitations } from './GraphResearch';
import type { GraphData, Paper } from '../types';
import { generateApaCitation } from '../utils/citation';
import { copyToClipboard } from '../utils/clipboard';
import { describeEdgeMethod } from './graph/graphPresentation';

interface RelatedPaper {
  paper: Paper;
  weight: number;
  sharedTerms: string[];
}

interface DetailPanelProps {
  paper: Paper;
  onViewPaper?: (paper: Paper) => void;
  relatedPapers?: RelatedPaper[];
  edgeMeta?: GraphData['meta'];
  onSelectRelated?: (paper: Paper) => void;
}

function DetailPanel({
  paper,
  onViewPaper,
  relatedPapers = [],
  edgeMeta,
  onSelectRelated,
}: DetailPanelProps) {
  const [copied, setCopied] = useState(false);

  const formatAuthors = (authors: string[]): string => {
    if (!authors || authors.length === 0) return '저자 정보 없음';
    if (authors.length <= 3) return authors.join(', ');
    return `${authors.slice(0, 3).join(', ')} 외 ${authors.length - 3}명`;
  };

  const getSourceDisplay = (): string => {
    const sourceMap: Record<string, string> = {
      arxiv: 'arXiv',
      connected_papers: 'Connected Papers',
      google_scholar: 'Google Scholar',
      openalex: 'OpenAlex',
      dblp: 'DBLP',
      openalex_korean: '국내 학술지',
    };
    return sourceMap[paper.source || ''] || paper.source || '';
  };

  const edgeMethod = describeEdgeMethod(edgeMeta);

  const handleCopyCitation = () => {
    const citation = generateApaCitation(paper);
    copyToClipboard(citation).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }).catch(() => {
      console.error('Failed to copy citation');
    });
  };

  return (
    <div className="detail-panel">
      <h2 className="detail-title">{paper.title}</h2>

      <div className="detail-meta">
        {formatAuthors(paper.authors || [])}
        {paper.year && ` · ${paper.year}`}
        {paper.journal && ` · ${paper.journal}`}
        {paper.source && ` · ${getSourceDisplay()}`}
        {typeof paper.citations === 'number' && Number.isSafeInteger(paper.citations) && paper.citations >= 0 &&
          <span className="detail-citation-count"> · 피인용 {paper.citations.toLocaleString('ko-KR')}회</span>}
      </div>

      <div className="detail-actions">
        {onViewPaper ? (
          <button
            className="detail-button view-paper-button"
            onClick={() => onViewPaper(paper)}
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ marginRight: '4px', verticalAlign: '-1px' }}>
              <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
              <polyline points="14 2 14 8 20 8" />
            </svg>
            논문 보기
          </button>
        ) : (paper.pdf_url || paper.url || paper.doi) && (
          <a
            href={paper.pdf_url || paper.url || `https://doi.org/${paper.doi}`}
            target="_blank"
            rel="noopener noreferrer"
            className="detail-button view-paper-button"
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ marginRight: '4px', verticalAlign: '-1px' }}>
              <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
              <polyline points="14 2 14 8 20 8" />
            </svg>
            논문 보기
          </a>
        )}
        <button
          className={`detail-button cite-button ${copied ? 'copied' : ''}`}
          onClick={handleCopyCitation}
        >
          {copied ? '복사 완료' : '인용 복사'}
        </button>
      </div>

      <KciCitations kciId={paper.kci_id} />

      {relatedPapers.length > 0 && (
        <section className="detail-related-section" aria-label="다음에 읽을 논문">
          <h3>다음에 읽을 논문 · 그래프 유사도 기준</h3>
          <div className="detail-related-list">
            {relatedPapers.map(({ paper: relatedPaper, weight, sharedTerms }) => {
              const terms = sharedTerms.slice(0, 3);
              return (
                <button
                  key={String(relatedPaper.result_key ?? relatedPaper.doc_id)}
                  type="button"
                  className="detail-related-card"
                  onClick={() => onSelectRelated?.(relatedPaper)}
                >
                  <span className="detail-related-title">{relatedPaper.title}</span>
                  {relatedPaper.year && (
                    <span className="detail-related-year">{relatedPaper.year}</span>
                  )}
                  <span className="detail-related-similarity">
                    {edgeMethod.label} {Math.round(weight * 100)}%
                  </span>
                  <span className="detail-related-terms">
                    {terms.length > 0
                      ? `공통 단서: ${terms.join(' · ')}`
                      : '공통 용어 정보 없음'}
                  </span>
                </button>
              );
            })}
          </div>
          <p className="detail-related-footnote">{edgeMethod.explanation}</p>
        </section>
      )}

      <div className="detail-abstract">
        <h3>초록</h3>
        <p>{paper.abstract || '초록 정보가 없습니다.'}</p>
      </div>
    </div>
  );
}

export default DetailPanel;

