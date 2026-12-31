import { describe, expect, it } from 'vitest';
import type { GraphData, Paper, SearchResultsBlock } from '../types';
import type { ViewTurn } from '../hooks/useConversation';
import { citationSources } from '../components/conversation/conversationBlocks';
import { initialSettings, readingContext, readingGraph } from '../components/conversation/readingGraphData';

const papers: Paper[] = Array.from({ length: 24 }, (_, i) => ({
  doc_id: 'shared', result_key: String(i + 1), authors: [], title: `Paper ${i + 1}`, citations: i, year: 2000 + i,
}));
const nodes = papers.map((p, i) => ({ id: p.result_key!, title: p.title, x: i, y: 0 }));
const search: SearchResultsBlock = {
  type: 'search_results', query: 'memory', total: 24, query_hash: 'same', partial: false, degraded: [], papers,
};
const turn = (seq: number, content: string, intent: ViewTurn['intent'] = null): ViewTurn => ({
  seq, content, intent, id: String(seq), status: 'done', created_at: '',
  role: intent ? 'assistant' : 'user', blocks: intent === 'search' ? [search] : [],
});

describe('the conversation behind the reading graph', () => {
  it('uses the numeric citations in a saved-source comparison without losing prior context on a pure review', () => {
    const turns = [
      turn(1, '논문 검색'), turn(2, '요약 [3]', 'search'),
      turn(3, '리뷰와 비교'), turn(4, '리뷰 [R1] 와 논문 [2]', 'answer_from_review'),
      turn(5, '저장한 내용만'), turn(6, '메모 [B1]', 'answer_from_bookmarks'),
    ];
    expect(readingContext(turns, citationSources(turns), 2)).toEqual({ question: '리뷰와 비교', cited: [2] });
  });

  it('keeps each citation with its own question through follow-ups, failed turns and repeated searches', () => {
    const turns = [
      turn(1, '기억 논문'), turn(2, '읽기 [1][5][1][80]', 'search'),
      turn(3, '평가 기준은?'), turn(4, '평가 [7]', 'answer'),
      turn(5, '중단'), { ...turn(6, '다음 [8]', 'answer'), stopped: true },
      turn(7, '다시 찾아 줘'), turn(8, '읽기 [3]', 'search'),
      turn(9, '비용은?'), { ...turn(10, '오류 [9]', 'answer'), status: 'error' as const },
    ];
    const sources = citationSources(turns);
    expect(readingContext(turns, sources, 2)).toEqual({ question: '평가 기준은?', cited: [7] });
    expect(readingContext(turns, sources, 2, 2)).toEqual({ question: '기억 논문', cited: [1, 5] });
    expect(readingContext(turns, sources, 8)).toEqual({ question: '다시 찾아 줘', cited: [3] });
  });
});

describe('readingGraph', () => {
  it('matches result keys, drops invalid links and keeps only the strongest duplicate', () => {
    const graph = {
      nodes: [...nodes.slice(0, 3), nodes[1], { ...nodes[0], id: 'shared' }],
      edges: [
        { source: '1', target: '2', weight: .2 },
        { source: '2', target: '1', weight: .6 },
        { source: 'shared', target: '3', weight: .8 },
        { source: '3', target: '3', weight: 1 },
        { source: '1', target: '3', weight: 0 },
        { source: '1', target: '3', weight: NaN },
        { source: '3', target: 'missing', weight: .9 },
      ],
    };
    const view = readingGraph(graph, papers, initialSettings, null);
    expect(view.connected.nodes).toEqual(nodes.slice(0, 2));
    expect(view.connected.edges).toEqual([graph.edges[1]]);
    expect(view.isolated).toEqual([papers[2]]);
    expect(view.byId.get('3')?.rank).toBe(3);
  });

  it('removes filtered links without silently renumbering or replacing the search origin', () => {
    const graph = { nodes, edges: [{ source: '1', target: '3', weight: .5 }] };
    const view = readingGraph(graph, papers, { ...initialSettings, minCitations: 2, from: '2001', to: '2003' }, '1');
    expect(view.origin).toBe('1');
    expect(view.visibleIds).toEqual(new Set(['3', '4']));
    expect(view.connected.edges).toHaveLength(0);
    expect(view.isolated).toEqual(papers.slice(2, 4));
  });

  it('keeps the bridge to the first result under a display cap', () => {
    const graph: GraphData = { nodes, edges: [
      ...nodes.slice(2, 22).map(({ id }) => ({ source: '2', target: id, weight: .9 })),
      { source: '1', target: '23', weight: .1 }, { source: '23', target: '24', weight: .1 },
    ] };
    const view = readingGraph(graph, papers, { ...initialSettings, limit: 20 }, '24');
    expect(view.visibleIds.size).toBe(20);
    expect([...view.linked]).toEqual(expect.arrayContaining(['1', '23', '24']));
  });
});
