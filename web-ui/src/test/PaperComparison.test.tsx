import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Paper } from '../types';
import PaperComparison from '../components/conversation/PaperComparison';
import { bibliography, findPassage } from '../components/conversation/comparisonData';

const papers: Paper[] = [
  { doc_id: 'p1', title: 'Graph & RAG', authors: ['A Kim', 'B Lee'], year: 2026, doi: '10.1111/test',
    abstract: 'We propose a graph retriever. We evaluate on the HotpotQA dataset. Latency is high.' },
  { doc_id: 'p2', title: '연구 결과', authors: ['최연구'], abstract: '실험 결과 정확도는 85.3%였다.' },
  { doc_id: 'p3', title: 'Third', authors: [] },
];
describe('comparison evidence', () => {
  it('does not invent absent findings or infer method from a title', () => {
    expect(findPassage(papers[2], 'method')).toBeUndefined();
    expect(findPassage(papers[0], 'data')).toBe('We evaluate on the HotpotQA dataset.');
    expect(findPassage(papers[1], 'evaluation')).toContain('85.3%');
    expect(findPassage(papers[1], 'limits')).toBeUndefined();
  });

  it('offers a verifiable passage, supports changing the set and drafts without auto-submit', () => {
    const insert = vi.fn();
    render(<PaperComparison papers={papers} cited={[2, 1]} onInsert={insert} />);
    const table = screen.getByRole('table');
    expect(table).toHaveTextContent('연구 결과');
    fireEvent.click(within(table).getByRole('button', { name: /1번.*데이터/ }));
    expect(screen.getByRole('dialog').querySelector('mark')).toHaveTextContent('HotpotQA');
    fireEvent.click(screen.getByRole('button', { name: '근거 닫기' }));
    fireEvent.click(screen.getByRole('button', { name: '논문 변경' }));
    fireEvent.click(screen.getByRole('checkbox', { name: /3번/ }));
    fireEvent.click(screen.getByRole('button', { name: '3편 비교' }));
    expect(insert).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '비교 질문 작성' }));
    expect(insert).toHaveBeenCalledWith([2, 1, 3]);
  });

  it('exports only selected public metadata, escapes TeX and does not inject extra RIS records', () => {
    const refs = [{ ...papers[0], title: 'Graph & RAG\nER  -', notes: 'private' }, papers[1]];
    const ris = bibliography(refs, 'ris');
    expect(ris.match(/^ER {2}-/gm)).toHaveLength(2);
    expect(ris).toContain('DO  - 10.1111/test');
    const bib = bibliography(refs, 'bib');
    expect(bib).toContain('Graph \\& RAG');
    expect(bib).toContain('A Kim and B Lee');
    expect(bib + ris).not.toMatch(/private|HotpotQA/);
  });
});
