import type { GraphData, Paper } from '../../types';
import { graphEdgeKey, rankedSubgraph, strongestPathToOrigin, type GraphNodeLimit } from '../graph/graphPresentation';
import { citationOrder, paperYear, type TurnResults } from './conversationBlocks';
import type { ViewTurn } from '../../hooks/useConversation';

export const paperKey = (paper: Paper) => String(paper.result_key ?? paper.doc_id);

export interface ReadingContext {
  question: string;
  cited: number[];
}

/** Link a graph to the question that produced the viewed answer, not to
 * another result set that happens to use the same ranks or query string. */
export function readingContext(turns: ViewTurn[], sources: Map<string, TurnResults>, seq: number, answerSeq?: number): ReadingContext {
  let question = '';
  let context: ReadingContext = { question, cited: [] };
  for (const turn of turns) {
    if (turn.role === 'user') {
      question = turn.content;
      continue;
    }
    const source = sources.get(turn.id);
    if (source?.seq !== seq) continue;
    const cited = citationOrder(turn.content).filter(n => n > 0 && n <= source.search.papers.length);
    const comparison = cited.length > 0 && (turn.intent === 'answer_from_bookmarks' || turn.intent === 'answer_from_review' || turn.intent === 'answer_from_document');
    if (turn.seq !== seq && turn.intent !== 'answer' && !comparison) continue;
    context = { question, cited };
    if (turn.seq === answerSeq) break;
  }
  return context;
}

export interface ReadingSettings {
  limit: GraphNodeLimit;
  minCitations: number;
  from: string;
  to: string;
  opacity: number;
  labels: boolean;
  hops: boolean;
  path: boolean;
}
export const initialSettings: ReadingSettings = {
  limit: 50, minCitations: 0, from: '', to: '', opacity: 65, labels: true, hops: false, path: false,
};

/** Snapshot exactly what can be opened from this result set. A truncated
 * sample can still have original community metadata or a dangling edge. */
export function readingGraph(
  graph: GraphData, papers: Paper[],
  settings: Pick<ReadingSettings, 'from' | 'to' | 'minCitations' | 'limit'>,
  selected: string | null,
) {
  const byId = new Map(papers.map((paper, i) => [paperKey(paper), { paper, rank: i + 1 }]));
  const { from, to, minCitations, limit } = settings;
  const allowed = new Set<string>();
  const nodes = graph.nodes.filter(node => {
    const id = String(node.id);
    const item = byId.get(id);
    if (!item || allowed.has(id)) return false;
    const year = Number(paperYear(item.paper.year ?? node.year));
    if (minCitations && (item.paper.citations ?? node.citations ?? 0) < minCitations) return false;
    if ((from || to) && (!year || (from && year < Number(from)) || (to && year > Number(to)))) return false;
    allowed.add(id);
    return true;
  });
  const edges = new Map<string, GraphData['edges'][number]>();
  for (const edge of graph.edges) {
    const a = String(edge.source), b = String(edge.target);
    if (a === b || !allowed.has(a) || !allowed.has(b)) continue;
    const key = graphEdgeKey(a, b);
    const weight = edge.weight;
    if (typeof weight !== 'number' || !Number.isFinite(weight) || weight <= 0) continue;
    if (weight > (edges.get(key)?.weight ?? 0)) edges.set(key, edge);
  }
  const origin = papers.length ? paperKey(papers[0]) : '';
  const filtered = { nodes, edges: [...edges.values()], meta: graph.meta };
  const pinned = [origin, ...(selected ? [selected] : [])];
  if (selected && nodes.length > limit) {
    const route = strongestPathToOrigin(filtered, selected, origin);
    if (route.length <= limit) pinned.push(...route);
  }
  const visible = rankedSubgraph(filtered, limit, pinned);
  const visibleIds = new Set(visible.nodes.map(node => String(node.id)));
  const linked = new Set(visible.edges.flatMap(edge => [String(edge.source), String(edge.target)]));
  const connected = { ...visible, nodes: visible.nodes.filter(node => linked.has(String(node.id))) };
  const isolated = papers.filter(paper => visibleIds.has(paperKey(paper)) && !linked.has(paperKey(paper)));
  return { byId, origin, connected, linked, isolated, visibleIds, capped: visibleIds.size < nodes.length };
}
