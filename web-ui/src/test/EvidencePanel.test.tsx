import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import EvidencePanel from '../components/conversation/EvidencePanel';
import type { GraphData, Paper, SearchResultsBlock } from '../types';

const papers: Paper[] = [
  { doc_id: 'd1', result_key: '1', title: 'Paper one', authors: ['Haoyu Han'], year: 2026, source: 'OpenAlex', venue: 'KDD', abstract: 'First abstract.', doi: '10.1/one' },
  { doc_id: 'd2', result_key: '2', title: 'Paper two', authors: ['Nimet Aksoy'], year: 2025, source: 'OpenAlex', venue: 'Research Square', abstract: 'Second abstract.' },
  { doc_id: 'd3', result_key: '3', title: 'Paper three', authors: [], year: 2024, source: 'arxiv' },
];

vi.mock('../components/conversation/ReadingMap', () => ({ default: ({ graph, onSelect }: { graph: GraphData; onSelect: (paper: Paper) => void }) => (
  <button type="button" aria-label="관계 그래프 미리보기" onClick={() => onSelect(papers[0])}>{graph.nodes.length}개 노드</button>
) }));
vi.mock('../components/conversation/SavePaperButton', () => ({ default: ({ paper }: { paper: Paper }) => <button type="button">{paper.title} 저장</button> }));
vi.mock('../utils/blogPaperReference', () => ({ viewerHrefForPaper: vi.fn(() => '/paper-viewer'), openPaperViewer: vi.fn() }));
vi.mock('../utils/clipboard', () => ({ copyToClipboard: vi.fn().mockResolvedValue(undefined) }));

const search: SearchResultsBlock = { type: 'search_results', query: 'q', total: 3, query_hash: 'h', partial: true, degraded: ['source_incomplete'], papers };
const graph: GraphData = { nodes: papers.slice(0, 2).map((p, i) => ({ id: p.result_key!, title: p.title, x: i, y: 0 })), edges: [{ source: '1', target: '2', weight: .3 }] };
const base = { search, graph, context: { question: 'q', cited: [2, 1] }, selectedPaper: null, onSelect: vi.fn(), onShowGraph: vi.fn(), onSelectGraph: vi.fn(), onShowList: vi.fn() };

describe('EvidencePanel', () => {
  it('orders evidence by the answer and renders an interactive graph preview', () => {
    render(<EvidencePanel {...base} />);
    const rows = within(screen.getByRole('list', { name: '답변 근거 2편' })).getAllByRole('listitem');
    expect(rows[0]).toHaveTextContent('Paper two');
    expect(rows[1]).toHaveTextContent('Paper one');
    fireEvent.click(screen.getByRole('button', { name: '관계 그래프 미리보기' }));
    expect(base.onSelectGraph).toHaveBeenCalledWith(papers[0]);
  });

  it('shows a cited isolated paper with venue separate from index source', () => {
    const onInsertNumber = vi.fn();
    render(<EvidencePanel {...base} selectedPaper={papers[1]} onInsertNumber={onInsertNumber} />);
    expect(screen.getByRole('heading', { name: 'Paper two' })).toBeVisible();
    expect(screen.getByText(/Nimet Aksoy · 2025 · Research Square/)).toBeVisible();
    expect(screen.getByText('색인 · OpenAlex')).toBeVisible();
    expect(screen.getByText('Second abstract.')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '질문에 2번 넣기' }));
    expect(onInsertNumber).toHaveBeenCalledWith(2);
  });

  it('does not imply a relationship when cited papers are outside connected graph nodes', () => {
    const disconnected: GraphData = { nodes: [...graph.nodes, { id: '3', title: 'Paper three', x: 2, y: 0 }], edges: [{ source: '2', target: '3', weight: .3 }] };
    render(<EvidencePanel {...base} graph={disconnected} context={{ question: 'q', cited: [1] }} />);
    expect(screen.queryByRole('button', { name: '관계 그래프 미리보기' })).not.toBeInTheDocument();
    expect(screen.queryByText(/연결되지/)).toBeNull();
    expect(screen.getByRole('list', { name: '답변 근거 1편' })).toBeVisible();
  });
});
