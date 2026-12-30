import type { HighlightItem } from '../../api/client';

export interface SavedPaper {
  title: string;
  authors: string[];
  year?: number | string | null;
  venue?: string;
  doi?: string;
  arxiv_id?: string;
  url?: string;
  pdf_url?: string;
}

export interface Bookmark {
  id: string;
  title: string;
  session_id: string;
  query: string;
  num_papers: number;
  created_at: string;
  tags: string[];
  topic: string;
  source_conversation_ids?: string[];
  manual_conversation_id?: string | null;
  paper_key?: string | null;
  paper_summary?: SavedPaper | null;
  collection_index?: (Partial<SavedPaper> & { rank: number })[];
  curriculum_origin?: { course: string; module?: string | null; paper?: string | null } | null;
  has_memo?: boolean;
  highlight_count?: number;
  has_notes?: boolean;
  has_citation_tree?: boolean;
  has_share?: boolean;
}

// ── Citation Tree types ──────────────────────────────────────────────

export interface CitationNode {
  id: string;
  title: string;
  authors: string[];
  year: number | null;
  citations: number;
  depth: number;
  direction: 'root' | 'forward' | 'backward';
  url?: string;
  abstract?: string;
  x: number;
  y: number;
}

export interface CitationEdge {
  source: string;
  target: string;
  weight: number;
  contexts?: string[];
  intents?: string[];
  is_influential?: boolean;
}

export interface CitationTreeData {
  nodes: CitationNode[];
  edges: CitationEdge[];
  root_paper_ids: string[];
  generated_at: string;
  skipped_papers?: string[];
}

export type { HighlightItem };
