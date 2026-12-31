export interface BlogPaperPostLike {
  title: string;
  content: string;
  category?: string;
}

export interface BlogPaperReference {
  title: string;
  authors: string[];
  year?: number;
  arxiv_id?: string;
  doi?: string;
  openalex_id?: string;
  semantic_scholar_id?: string;
  pmid?: string;
  url?: string;
  pdf_url?: string;
}

const PAPER_BLOCK_RE = /\*\*Paper:\*\*\s*([\s\S]*?)(?=\n\s*\*\*Abstract:\*\*|\n\s*---|\n\s*##\s|$)/i;
const ARXIV_RE = /arXiv:?\s*([0-9]{4}\.[0-9]{4,5}(?:v\d+)?)/i;
const DOI_URL_RE = /https:\/\/doi\.org\/([^\s)]+)/i;
const DOI_TEXT_RE = /\b(?:doi|DOI):\s*(10\.\d{4,9}\/[^\s)]+)/i;
const DIRECT_PDF_LINK_RE = /\[PDF\]\((https:\/\/[^\s)]+\.pdf(?:\?[^\s)]*)?)\)/i;
const QUOTED_TITLE_RE = /"([^"]+)"/;
const YEAR_RE = /\b((?:19|20)\d{2})\b/;

function stripTrailingPunctuation(value: string): string {
  return value.replace(/[.,;:]+$/g, '');
}

function cleanArxivId(value: string): string {
  return value.trim().replace(/[.,;:]+$/g, '');
}

function arxivBaseId(value: string): string {
  return cleanArxivId(value).replace(/v\d+$/i, '');
}

function parseAuthors(block: string): string[] {
  const beforeTitle = block.split('"')[0]?.trim();
  if (!beforeTitle) return [];
  const withoutYear = beforeTitle.replace(/\([^)]*\d{4}[^)]*\)\.?\s*$/g, '').trim();
  return withoutYear
    .split(';')
    .map((author) => author.trim())
    .filter(Boolean);
}

export function extractPrimaryPaperReference(post: BlogPaperPostLike): BlogPaperReference | null {
  const match = post.content.match(PAPER_BLOCK_RE);
  // Match SSR: a program/source collection does not name one primary paper.
  if (!match && /^\*\*Sources:\*\*/im.test(post.content)) return null;
  if (!match && post.category !== 'paper-review') return null;

  const block = (match?.[1] ?? post.content.slice(0, 1000)).trim();
  if (!block) return null;

  const arxivMatch = block.match(ARXIV_RE);
  const arxivId = arxivMatch ? cleanArxivId(arxivMatch[1]) : undefined;
  const doiMatch = block.match(DOI_URL_RE) ?? block.match(DOI_TEXT_RE);
  const doi = doiMatch ? stripTrailingPunctuation(doiMatch[1]) : undefined;
  const directPdfUrl = block.match(DIRECT_PDF_LINK_RE)?.[1];
  const title = (block.match(QUOTED_TITLE_RE)?.[1]?.trim() || post.title).replace(/\.$/, '');
  const yearText = block.match(YEAR_RE)?.[1];
  const year = yearText ? Number(yearText) : undefined;
  const authors = parseAuthors(block);

  if (!arxivId && !doi && !title) return null;

  const ref: BlogPaperReference = { title, authors };
  if (year) ref.year = year;
  if (arxivId) {
    ref.arxiv_id = arxivId;
    ref.url = `https://arxiv.org/abs/${arxivId}`;
    ref.pdf_url = `https://arxiv.org/pdf/${arxivBaseId(arxivId)}.pdf`;
  } else if (doi) {
    ref.url = `https://doi.org/${doi}`;
    if (directPdfUrl) ref.pdf_url = directPdfUrl;
  } else if (directPdfUrl) {
    ref.url = directPdfUrl;
    ref.pdf_url = directPdfUrl;
  }
  if (doi) ref.doi = doi;
  return ref;
}

/**
 * SEO <title> + meta description for a blog post. Paper reviews get the
 * reviewed paper's arXiv id and a Korean "논문 리뷰" cue so the page matches how
 * people actually search; the reader-facing article headline is untouched.
 * Mirrors ``_blog_seo_meta`` in routers/seo.py so SSR and client render agree.
 */
export function blogSeoMeta(
  post: BlogPaperPostLike & { excerpt?: string },
): { title: string; description: string } {
  const base = post.title;
  const excerpt = (post.excerpt || base).trim();
  const ref = extractPrimaryPaperReference(post);
  const arxivId = ref?.arxiv_id;
  if (arxivId) {
    return {
      title: `${base} — arXiv:${arxivId} 논문 리뷰 · 집현전`,
      description: `arXiv:${arxivId} · ${excerpt}`.slice(0, 300),
    };
  }
  if (ref) {
    return { title: `${base} 논문 리뷰 · 집현전`, description: excerpt };
  }
  return { title: `${base} | Jiphyeonjeon Blog`, description: excerpt };
}

export type PaperViewerSource = 'blog-reference' | 'search' | 'recommendation' | 'curriculum' | 'bookmark';

export function buildPaperViewerHref(ref: BlogPaperReference, source: PaperViewerSource = 'blog-reference'): string {
  const params = new URLSearchParams();
  params.set('title', ref.title);
  if (ref.authors.length > 0) params.set('authors', ref.authors.join(';'));
  if (ref.year) params.set('year', String(ref.year));
  if (ref.pdf_url) params.set('pdf_url', ref.pdf_url);
  if (ref.doi) params.set('doi', ref.doi);
  if (ref.arxiv_id) params.set('arxiv_id', ref.arxiv_id);
  if (ref.openalex_id) params.set('openalex_id', ref.openalex_id);
  if (ref.semantic_scholar_id) params.set('semantic_scholar_id', ref.semantic_scholar_id);
  if (ref.pmid) params.set('pmid', ref.pmid);
  if (ref.url) params.set('url', ref.url);
  params.set('source', source);
  return `/paper-viewer?${params.toString()}`;
}

/**
 * The viewer route opens in its own tab: search results, a curriculum's open
 * course and MyPage's selection all live in component state, and navigating
 * away would throw them out.
 */
export function openPaperViewer(href: string): void {
  window.open(href, '_blank', 'noopener,noreferrer');
}

/**
 * Search results, recommendations and curriculum papers carry looser shapes
 * (year as a string, optional authors); this narrows them to the viewer's.
 */
export function viewerHrefForPaper(
  paper: { title: string; authors?: string[]; year?: number | string | null; arxiv_id?: string | null; doi?: string | null; openalex_id?: string | null; semantic_scholar_id?: string | null; pmid?: string | null; url?: string | null; pdf_url?: string | null },
  source: PaperViewerSource,
  bookmarkId?: string,
): string {
  const year = paper.year == null || paper.year === '' ? undefined : Number(paper.year);
  const href = buildPaperViewerHref({
    title: paper.title,
    authors: paper.authors ?? [],
    year: Number.isFinite(year) ? year : undefined,
    arxiv_id: paper.arxiv_id || undefined,
    doi: paper.doi || undefined,
    openalex_id: paper.openalex_id || undefined,
    semantic_scholar_id: paper.semantic_scholar_id || undefined,
    pmid: paper.pmid || undefined,
    url: paper.url || undefined,
    pdf_url: paper.pdf_url || undefined,
  }, source);
  return source === 'bookmark' && bookmarkId ? href + '&bookmarkId=' + encodeURIComponent(bookmarkId) : href;
}

// An explicit opt-in keeps the question experiment independent of the evidence-table pilot.
const evidenceQuestions = new Map([
  ['hipporag-neurobiologically-inspired-long-term-memory', '표 2에서 HippoRAG와 ColBERTv2의 Recall@5를 2Wiki와 HotpotQA로 나눠 비교해 줘.'],
  ['hipporag2-from-rag-to-memory', '표 2에서 2Wiki와 전체 평균의 F1 개선 폭을 비교하고, 검색 회수율과 구분해서 설명해 줘.'],
  ['causalrag-causal-graph-retrieval', '그림 3에서 CausalRAG와 HippoRAG2의 문맥 정밀도와 재현율을 비교해 줘. 검색 조건은 어떻게 달라?'],
  ['causalrag2-hugrag-hierarchical-causal-gating', '부록 표 6에서 게이트 수를 맞춘 세 방식의 F1과 문맥 재현율을 비교해 줘.'],
  ['rag-vs-graphrag-systematic-evaluation', '표 32에서 입력 토큰 수를 맞춘 RAG와 GraphRAG의 전체 정확도와 시간 관계 질문 정확도를 비교해 줘.'],
]);

/** Identifiers travel in the editable text even for a paper that has not yet been saved. */
export function paperQuestion(
  paper: { title: string; doi?: string | null; arxiv_id?: string | null },
  evidenceSlug?: string,
) {
  const identity = paper.doi ? 'DOI ' + paper.doi : paper.arxiv_id ? 'arXiv ' + paper.arxiv_id : '';
  const name = `「${paper.title}」${identity ? ' (' + identity + ')' : ''}`;
  const question = evidenceSlug && evidenceQuestions.get(evidenceSlug);
  return question ? `${name}의 ${question}` : `${name}의 연구 방법과 한계를 정리해 줘.`;
}
