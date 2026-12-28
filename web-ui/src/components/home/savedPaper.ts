import { viewerHrefForPaper } from '../../utils/blogPaperReference';
import type { Bookmark, SavedPaper } from '../mypage/types';

export type SavedFilter = 'all' | 'marked' | 'reviewed';
export interface SavedOptions {
  filter: SavedFilter;
  topic: string;
  order: 'newest' | 'oldest' | 'title';
}
export const initialSavedOptions: SavedOptions = { filter: 'all', topic: '', order: 'newest' };

export const topicOf = (item: Bookmark) => !item.topic || item.topic === 'General' ? '미분류' : item.topic;
export const marked = (item: Bookmark) => Boolean(item.has_memo || item.highlight_count || item.has_notes);

export function noteSummary(item: Bookmark) {
  const parts = [item.has_memo && '메모', item.highlight_count && `하이라이트 ${item.highlight_count}개`];
  return parts.filter(Boolean).join(' · ') || (item.has_notes ? '메모 또는 표시' : '');
}

export function savedKeywords(item: Bookmark): string[] {
  const paper = item.paper_summary;
  return [
    ...(item.tags ?? []).map(tag => '#' + tag), item.query, paper?.title, ...(paper?.authors ?? []),
    paper?.year && String(paper.year), paper?.venue, paper?.doi, paper?.arxiv_id,
    ...(item.collection_index ?? []).flatMap(p => [p.title, ...(p.authors ?? []), p.venue,
      p.year && String(p.year), p.doi, p.arxiv_id].filter(Boolean).map(value => `${p.rank}번 · ${value}`)),
  ].filter((x): x is string => Boolean(x));
}

// The full bookmark endpoint also contains older records with less uniform author shapes.
export function collectionPaper(value: unknown): SavedPaper | null {
  if (!value || typeof value !== 'object') return null;
  const source = value as Record<string, unknown>;
  const text = (v: unknown) => typeof v === 'string' ? v.trim() : '';
  const authors = Array.isArray(source.authors) ? source.authors : [source.authors ?? source.author];
  return {
    title: text(source.title) || text(source.paper_title) || '제목 정보 없음',
    authors: authors.map(author => {
      if (!author || typeof author !== 'object') return text(author);
      return text(author.name) || text(author.display_name) || text(author.author_name);
    }).filter(Boolean),
    year: typeof source.year === 'number' ? source.year : text(source.year),
    venue: text(source.venue) || text(source.journal),
    doi: text(source.doi) || text(source.DOI),
    arxiv_id: text(source.arxiv_id) || text(source.arxivId),
    url: text(source.url) || text(source.landing_page_url),
    pdf_url: text(source.pdf_url) || text(source.pdfUrl),
  };
}

function httpsUrl(value: string | undefined) {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password) return url.href;
  } catch { /* An older bookmark may have no usable URL. */ }
}

export function readingLink(paper: SavedPaper, bookmarkId?: string) {
  const url = httpsUrl(paper.url);
  const pdf = httpsUrl(paper.pdf_url);
  const doi = paper.doi?.trim().replace(/^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*)/i, '');
  const arxiv = paper.arxiv_id?.trim().replace(/^arxiv:\s*/i, '');
  const validDoi = doi && /^10\.\d{4,9}\/\S+$/i.test(doi) ? doi : undefined;
  const validArxiv = arxiv && /^\d{4}\.\d{4,5}(?:v\d+)?$/.test(arxiv) ? arxiv : undefined;
  if (pdf || validArxiv) {
    const href = viewerHrefForPaper({
      title: paper.title, authors: paper.authors, year: paper.year, doi: validDoi,
      url, pdf_url: pdf, arxiv_id: validArxiv,
    }, 'bookmark', bookmarkId);
    return { href, label: 'PDF 보기' };
  }
  const source = validDoi ? 'https://doi.org/' + validDoi : url;
  return source ? { href: source, label: '출처 열기' } : null;
}
