import type { HighlightItem } from './api/base';

export interface Paper {
  doc_id: string;
  /** Server identity for selection; doc_id remains the storage reference. */
  result_key?: string;
  title: string;
  authors: string[];
  year?: string | number;
  journal?: string;
  abstract?: string;
  url?: string;
  pdf_url?: string;
  doi?: string;
  arxiv_id?: string;
  kci_id?: string;
  openalex_id?: string;
  semantic_scholar_id?: string;
  pmid?: string;
  publication?: string;
  published?: number | string;
  published_date?: string;
  journal_ref?: string;
  comment?: string;
  venue?: string;
  paper_url?: string;
  citations?: number;
  source?: string;
  /**
   * Global position assigned by the backend ranker, ascending. The API groups
   * papers by source, so this is the only place the cross-source ranking
   * survives — render in this order, not in bucket order.
   */
  _rank?: number;
  [key: string]: unknown;
}

export interface GraphNode {
  id: string;
  doc_id?: string;
  x: number;
  y: number;
  title: string;
  year?: string | number;
  citations?: number;
  authors?: string[];
  weight?: number;
  /** null when the backend could not place the paper in any topic community. */
  community_id?: number | null;
  community_label?: string;
  hop_distance?: number;
}

export interface GraphEdge {
  source: string;
  target: string;
  weight?: number;
  shared_terms?: string[];
}

export interface GraphCommunity {
  community_id: number;
  label: string;
  nodes: string[];
  size: number;
}

export interface GraphData {
  nodes: GraphNode[];
  edges: GraphEdge[];
  meta?: {
    edge_method: 'semantic_cosine' | 'title_keyword_jaccard' | 'unavailable';
    edge_label: string;
    edge_threshold?: number;
    directed: boolean;
    communities?: GraphCommunity[];
    /** Tokens shared by most titles (search-query echo); excluded from labels and shared terms. */
    common_terms?: string[];
    /** Edge count before top-k/spanning-tree sparsification. */
    edge_total?: number;
  };
}

export interface SearchRequest {
  query: string;
  max_results?: number;
  sources?: string[];
  sort_by?: string;
  year_start?: number;
  year_end?: number;
  author?: string;
  category?: string;
  use_llm_search?: boolean;
  fast_mode?: boolean;
  include_related?: boolean;
  strict_sources?: boolean;
}

export interface QueryAnalysis {
  intent: string;
  keywords: string[];
  improved_query: string;
  search_filters: Record<string, unknown>;
  confidence: number;
  original_query: string;
  analysis_details?: string;
  analysis_status?: 'low_confidence_original_query' | 'unavailable_original_query';
  is_academic?: boolean;
}

export interface SearchResponse {
  results: Record<string, Paper[]>;
  total: number;
  query_analysis?: QueryAnalysis;
  stage_timings?: Record<string, number>;
  stage_modes?: Record<string, unknown>;
  source_timings?: Record<string, number>;
  source_timeouts?: Record<string, boolean>;
  cache_hit?: boolean;
  quality_mode?: 'standard' | 'fast' | 'cache_fast_path' | string;
  degraded?: string[] | null;
  metadata?: {
    executed_query?: string | null;
    executed_queries?: Record<string, string | string[]>;
    partial?: boolean;
    source_errors?: Record<string, { reason?: string; http_status?: number }>;
    effective_filters?: { sort_by?: string; year_start?: number | null; year_end?: number | null };
    degraded?: string[];
    stage_modes?: Record<string, unknown>;
    save_status?: 'accepted' | 'not_admitted_capacity' | 'not_requested' | 'skipped_cache' | 'no_results' | 'not_admitted_shutdown' | 'not_admitted_disconnect';
    [key: string]: unknown;
  };
  /** Echoed back on POST /api/search/click to join a click to its search. */
  query_hash?: string;
}

// ── Conversations (home → /c/:id) ─────────────────────────────────────

export interface ConversationSummary {
  /** Only requested by the research library. */
  last_question?: string | null;
  bookmark_ids?: string[];
  review_links?: { session_id: string; bookmark_id?: string | null; paper_key?: string | null }[];
  id: string;
  title: string;
  updated_at: string;
  turn_count: number;
  last_intent: string | null;
}

export interface ResearchRef {
  /** Only present together when comparing with explicitly selected search results. */
  search_seq?: number;
  paper_indices?: number[];
  kind: 'review' | 'bookmark' | 'document' | 'results';
  id: string;
  /** Documents only: search for related papers instead of answering from the text. */
  search?: boolean;
}

export interface ResearchSource extends ResearchRef {
  title: string;
}

export interface SearchResultsBlock {
  summary_paper_indices?: number[];
  fit_requirements?: string[];
  fit_verdicts?: Record<string, 'yes' | 'partial' | 'no'>;
  type: 'search_results';
  allow_graph_followup?: boolean;
  query: string;
  executed_query?: string | null;
  year_start?: number | null;
  year_end?: number | null;
  total: number;
  query_hash: string;
  partial: boolean;
  degraded: string[];
  papers: Paper[];
}

export interface GraphBlock {
  type: 'graph';
  query_hash: string;
  graph: GraphData;
}

/** A deep review the assistant started for one paper; progress is polled by session. */
/** Set on paper blocks whose paper came from one of the user's bookmarks. */
export interface BookmarkSourced {
  source?: 'bookmark';
  bookmark_id?: string;
}

export interface ReviewStartedBlock extends BookmarkSourced {
  type: 'review_started';
  /** fast: no claim verification (the chat default); full: verified claims. */
  mode?: 'fast' | 'full';
  session_id: string;
  paper_index: number | null;
  paper_title: string;
  paper_key: string;
}

/** A paper the assistant opened as a PDF (or found highlights in). */
export interface PaperPdfBlock extends BookmarkSourced {
  type: 'paper_pdf';
  paper_index: number | null;
  paper_title: string;
  paper_key: string;
  pdf_url: string | null;
  proxy_url: string | null;
  /** The standalone /paper-viewer link for "새 창에서 열기". */
  viewer_url: string;
  authors: string[];
  year?: number | string | null;
}

export interface PdfHighlightsBlock extends Omit<PaperPdfBlock, 'type'> {
  type: 'pdf_highlights';
  /** As POST /api/pdf-highlights returns them, at most 20. */
  highlights: HighlightItem[];
}

export interface BookmarkRef {
  id: string;
  title: string;
  query: string;
  num_papers: number;
  has_report: boolean;
  /** /mypage?bookmark=<id> */
  url: string;
  /** The deep-review session behind the report, when there is one. */
  session_id?: string | null;
}

/** The bookmarks an answer_from_bookmarks turn draws on; `[B1]` cites the first. */
export interface BookmarkRefsBlock {
  type: 'bookmark_refs';
  bookmarks: BookmarkRef[];
}

export interface ReviewRefBlock {
  type: 'review_ref';
  session_id: string;
  title: string;
}

/** An answer from the user's own PDF; `[P3]` cites its third page. */
export interface DocumentRefBlock {
  type: 'document_ref';
  id: string;
  title: string;
  page_count: number;
  /** Reading stopped here when the PDF is too long. */
  read_pages: number;
  partial_page?: number;
}

export interface EvidenceScopeBlock {
  type: 'evidence_scope';
  scope: 'all' | 'selection' | 'summary';
  total: number;
  paper_indices: number[];
  abstract_indices: number[];
  full_text_indices: number[];
  /** Verbatim sentences from the public abstracts supplied for this answer. */
  condition_excerpts?: { rank: number; text: string }[];
  inherited?: boolean;
}

export type TurnBlock =
  | { type: 'project_thread'; project_id: string; mode: 'auto' | 'search' | 'discuss' }
  | EvidenceScopeBlock
  | DocumentRefBlock
  | ReviewRefBlock
  | (ResearchRef & { type: 'research_ref' })
  | SearchResultsBlock
  | GraphBlock
  | ReviewStartedBlock
  | PaperPdfBlock
  | PdfHighlightsBlock
  | BookmarkRefsBlock;

export interface ConversationTurn {
  id: string;
  seq: number;
  role: 'user' | 'assistant';
  content: string;
  blocks: TurnBlock[];
  intent: string | null;
  status: 'done' | 'running' | 'error';
  created_at: string;
}

export interface Conversation {
  project?: { id: string; name: string; revision: number };
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
  turns: ConversationTurn[];
}

// ── Public sample conversations (/api/samples, no sign-in) ─────────────

export interface SampleSummary {
  id: string;
  slug: string;
  title: string;
  /** The question the sample opens with; also what "이어서 물어보기" asks. */
  question: string;
  /** The date the sample's answers were made, e.g. "2026-10-25". */
  asof: string;
  turn_count: number;
}

export interface SampleTurn {
  seq: number;
  role: 'user' | 'assistant';
  content: string;
  blocks: TurnBlock[];
  intent: string | null;
}

export interface SampleConversation {
  id: string;
  slug: string;
  title: string;
  /** The sample's opening question (the live API sends it; older payloads may not). */
  question?: string;
  asof: string;
  turns: SampleTurn[];
}

// LightRAG types
export interface LightRAGQueryRequest {
  query: string;
  mode: string;
  top_k: number;
  temperature: number;
}

export interface LightRAGEntity {
  name: string;
  type: string;
  description: string;
  relevance: number;
}

export interface LightRAGRelation {
  source: string;
  target: string;
  description: string;
  keywords: string[];
}

export interface LightRAGQueryResponse {
  answer: string;
  query: string;
  mode: string;
  keywords: { low_level: string[]; high_level: string[] };
  retrieval: {
    entities: LightRAGEntity[];
    relationships: LightRAGRelation[];
    paper_count: number;
  };
  source_papers: {
    title: string;
    authors: string[];
    published_date: string;
    url: string;
    source: string;
  }[];
  statistics: {
    entities_found: number;
    relationships_found: number;
    papers_found: number;
    chunks_found: number;
    kg_total_nodes: number;
    kg_total_edges: number;
  };
}

export interface KnowledgeGraphStats {
  status: string;
  stats?: {
    kg_nodes: number;
    kg_edges: number;
    entity_types: Record<string, number>;
    storage: {
      entities: number;
      relations: number;
      chunks: number;
    };
  };
  error?: string;
}

// ── Topology Analysis types (Phase 3) ─────────────────────────────────

export interface TopologyAnalysis {
  centrality: Record<string, { betweenness: number; pagerank: number }>;
  hubs: Array<{ node_id: string; betweenness: number; pagerank: number }>;
  communities: Array<{ community_id: number; nodes: string[]; size: number }>;
}

export interface TemporalSnapshot {
  year: number;
  communities: Array<{ community_id: number; nodes: string[]; size: number }>;
}

export interface LifecycleEvent {
  year: number;
  event: 'creation' | 'growth' | 'shrink' | 'dissolution';
  community_id: number;
  details: Record<string, unknown>;
}

export interface TemporalAnalysis {
  snapshots: TemporalSnapshot[];
  events: LifecycleEvent[];
}
