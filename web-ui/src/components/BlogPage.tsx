import { paperQuestion } from '../utils/blogPaperReference';
import { useState, useEffect, useLayoutEffect, useCallback, useMemo, useRef } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import ReactMarkdown, { type Options as MarkdownOptions } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeRaw from 'rehype-raw';
import rehypeSlug from 'rehype-slug';
import rehypeKatex from 'rehype-katex';
import 'katex/dist/katex.min.css';
import rehypeKoreanStrong from '../utils/rehypeKoreanStrong';
import rehypeFigureSizes from '../utils/rehypeFigureSizes';
import './BlogPage.css';
import SEOHead from './SEOHead';
import { blogOrigin, onAnalyticsGrant, trackBlogEvent } from '../analytics/events';
import BlogTableOfContents from './BlogTableOfContents';
import { BODY_TOC_HEADINGS } from './blogToc';
import ThemeToggle from './ThemeToggle';
import { useOptionalAuth } from '../contexts/AuthContext';
import {
  SITE_URL,
  BLOG_TITLE,
  BLOG_DESCRIPTION,
  CATEGORY_SEO,
  blogCanonical,
  blogReadingCanonical,
  blogPostingGraph,
  blogIndexGraph,
  detectLang,
  localeFor,
  OG_DEFAULT_IMAGE,
  videoUrl,
} from '../seo/structuredData';
import {
  fetchBlogPosts,
  fetchBlogPost,
  createBlogPost,
  updateBlogPost,
  deleteBlogPost,
} from '../api/client';
import { blogSeoMeta, buildPaperViewerHref, extractPrimaryPaperReference } from '../utils/blogPaperReference';
import { BLOG_SERIES, seriesOf } from '../seo/series';
import { GEO_COMPARISONS } from '../seo/geoComparisons.generated';
import {
  getBlogBootstrapPost,
  invalidateBlogBootstrap,
  isBlogPostDetail,
  type BlogPostDetail,
  type BlogPostVideo,
} from '../utils/blogBootstrap';

// ── Types ─────────────────────────────────────────────────────────────

interface BlogPost extends BlogPostDetail {
  /** Body excerpt around the match — set by the API only for `?q=` body hits. */
  snippet?: string | null;
}

interface BlogPageProps {
  isAdmin: boolean;
  slug?: string;
  /** Set by the /blog/category/:category route to open the list pre-filtered. */
  initialCategory?: 'paper-review' | 'engineering';
}

type BlogView = 'list' | 'detail' | 'editor';

// ── Categories ────────────────────────────────────────────────────────

type CategoryKey = 'paper-review' | 'engineering';

/** Posts per list page, and how many page numbers the pager shows at once. */
const PAGE_SIZE = 5;
const PAGE_WINDOW = 5;

/** Only one search overlay is ever mounted, so these ids stay unique. They are
    what aria-activedescendant/aria-controls point at. */
const SEARCH_LISTBOX_ID = 'blog-search-listbox';
const searchOptionId = (index: number) => `blog-search-option-${index}`;

/** The visible slice of page numbers, sliding to keep `page` in the middle. */
function pageWindow(page: number, pageCount: number): number[] {
  const start = Math.max(1, Math.min(page - Math.floor(PAGE_WINDOW / 2), pageCount - PAGE_WINDOW + 1));
  return Array.from({ length: Math.min(PAGE_WINDOW, pageCount) }, (_, i) => start + i);
}

/** The one pager, shared by the article list and the search overlay. Renders
    nothing for a single page so neither caller repeats that guard. */
function renderPager(page: number, pageCount: number, onGo: (next: number) => void) {
  if (pageCount <= 1) return null;
  return (
    <nav className="blog-pager" aria-label="페이지">
      <button
        type="button"
        className="blog-page-btn"
        aria-label="이전 페이지"
        disabled={page <= 1}
        onClick={() => onGo(page - 1)}
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="16" height="16" aria-hidden="true">
          <polyline points="15 18 9 12 15 6" />
        </svg>
      </button>
      {pageWindow(page, pageCount).map((n) => (
        <button
          key={n}
          type="button"
          className={`blog-page-btn${n === page ? ' active' : ''}`}
          aria-label={`${n}페이지`}
          aria-current={n === page ? 'page' : undefined}
          onClick={() => onGo(n)}
        >
          {n}
        </button>
      ))}
      <button
        type="button"
        className="blog-page-btn"
        aria-label="다음 페이지"
        disabled={page >= pageCount}
        onClick={() => onGo(page + 1)}
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="16" height="16" aria-hidden="true">
          <polyline points="9 18 15 12 9 6" />
        </svg>
      </button>
    </nav>
  );
}

/** Series shelf columns per breakpoint — mirrors .blog-series-grid's CSS. */
const SERIES_BREAKPOINTS: [string, number][] = [
  ['(max-width: 640px)', 1],
  ['(max-width: 1099px)', 2],
];
const SERIES_COLUMNS = 4;

function seriesColumns(): number {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return SERIES_COLUMNS;
  const hit = SERIES_BREAKPOINTS.find(([query]) => window.matchMedia(query).matches);
  return hit ? hit[1] : SERIES_COLUMNS;
}

/** The sticky table of contents only renders above this width. */
const TOC_VIEWPORT_QUERY = '(min-width: 1200px)';

const CATEGORY_META: Record<CategoryKey, { label: string; badge: string }> = {
  'paper-review': { label: 'Paper Reviews', badge: 'Paper Review' },
  engineering: { label: 'Engineering', badge: 'Engineering' },
};

/** Coerce any stored/legacy value to a known category (defaults to engineering). */
function normalizeCategory(category?: string): CategoryKey {
  return category === 'paper-review' ? 'paper-review' : 'engineering';
}

// Drop a leading top-level "# " heading so the rendered body doesn't duplicate
// the post title <h1>. Mirrors routers/seo.py::_strip_leading_h1.
const LEADING_H1_RE = /^\s*#[ \t]+[^\n]*\n+/;
function stripLeadingH1(content: string): string {
  return content.replace(LEADING_H1_RE, '');
}

// The stripped leading H1 is a Korean subtitle ("SDNE 심층 분석: … 논문 해설").
// Surface it as a Korean <h2> dek. Mirrors routers/seo.py::_leading_h1_text.
function leadingH1Text(content: string): string {
  const m = (content || '').match(/^\s*#[ \t]+([^\n]+)/);
  return m ? m[1].trim() : '';
}

// Blog paper reviews have historically used LaTeX delimiters from source
// notes (\(...\) and \[...\]). remark-math/KaTeX expects dollar
// delimiters, while Markdown parsers treat the backslashes as escapes and can
// render broken text like `(\tilde A)` instead of math. Normalize before
// handing content to ReactMarkdown so both new and legacy posts render math.
function repairCorruptedLatexEscapes(content: string): string {
  // Repair JSON escape damage where LaTeX `\tilde` was stored as tab + `ilde`.
  return content.replaceAll('\t' + 'ilde', '\\tilde');
}

function normalizeDisplayMathFences(content: string): string {
  // remark-math parses display math most reliably when both $$ fences start at
  // column zero. PaperWiki often indents \[...\] inside list items; after the
  // delimiter conversion that used to leave only the opening $$ indented, so
  // remark-math paired the closing fence with a later equation and swallowed
  // whole sections of the post as one KaTeX error.
  return content.replace(
    /^[ \t]*\$\$([\s\S]*?)\$\$[ \t]*$/gm,
    (_match, expr: string) => `$$\n${expr.trim()}\n$$`,
  );
}

function normalizeLatexDelimiters(content: string): string {
  return content
    .replace(/\\\[([\s\S]*?)\\\]/g, (_match, expr: string) => `$$${expr.trim()}$$`)
    .replace(/\\\(([^\n]*?)\\\)/g, (_match, expr: string) => `$${expr.trim()}$`);
}


/**
 * Korean reviews write numeric ranges as `8~48` or `0.98~0.99`. remark-gfm's
 * default single-tilde strikethrough pairs those tildes and strikes out the
 * text between them, so only `~~double~~` tildes may mark a deletion.
 */
const BLOG_REMARK_PLUGINS = [[remarkGfm, { singleTilde: false }], remarkMath] satisfies NonNullable<MarkdownOptions['remarkPlugins']>;

function normalizeBlogMarkdown(content: string): string {
  return normalizeDisplayMathFences(normalizeLatexDelimiters(stripLeadingH1(repairCorruptedLatexEscapes(content))));
}

/** The post's 영상으로 보기 block. Markup mirrors routers/seo.py::_videos_html;
 *  BlogVideos.test.tsx compares both against one fixture. */
export function BlogVideos({ videos }: { videos?: BlogPostVideo[] }) {
  if (!videos?.length) return null;
  return (
    <section className="blog-videos">
      <h2 className="blog-videos-title">영상으로 보기</h2>
      <ul className="blog-videos-list">
        {videos.map((video, i) => (
          <li key={i}>
            <a className="blog-video-card" href={videoUrl(video)} target="_blank" rel="noopener noreferrer">
              <img
                className="blog-video-thumb"
                src={`https://i.ytimg.com/vi/${video.id}/hqdefault.jpg`}
                alt=""
                width={320}
                height={240}
                loading="lazy"
              />
              {/* The space keeps the link text from reading "ShortsTitle…". */}
              {video.kind === 'short' && <><span className="blog-video-badge">Shorts</span>{' '}</>}
              <span className="blog-video-title">{video.title}</span>
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}

function CategoryBadge({ category }: { category?: string }) {
  const key = normalizeCategory(category);
  return (
    <span className={`blog-cat-badge blog-cat-${key}`}>
      {key === 'paper-review' ? (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="11" height="11" aria-hidden="true">
          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
          <polyline points="14 2 14 8 20 8" />
          <line x1="16" y1="13" x2="8" y2="13" />
          <line x1="16" y1="17" x2="8" y2="17" />
        </svg>
      ) : (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="11" height="11" aria-hidden="true">
          <polyline points="16 18 22 12 16 6" />
          <polyline points="8 6 2 12 8 18" />
        </svg>
      )}
      {CATEGORY_META[key].badge}
    </span>
  );
}

// renderMarkdown replaced by ReactMarkdown component (XSS-safe)

// ── Helpers ───────────────────────────────────────────────────────────

function formatDate(isoString: string): string {
  try {
    return new Date(isoString).toLocaleDateString('ko-KR', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    });
  } catch {
    return isoString;
  }
}

/** Ask the figure endpoint for a resized copy; leave any other URL alone. */
function figureSrc(url: string, width: number): string {
  if (!url.includes('/api/blog/figures/')) return url;
  return `${url}${url.includes('?') ? '&' : '?'}w=${width}`;
}

/** Tag counts over the already-fetched posts, merged across casing.
 *  Mirrors routers/blog.py::_merged_tag_counts — most-used casing wins, ties
 *  by the lexicographically first — so a chip here and one on /blog/tags are
 *  the same chip, pointing at the same case-insensitive ?tag=. */
function mergedTagCounts(posts: BlogPost[]): { tag: string; count: number }[] {
  const variants = new Map<string, Map<string, number>>();
  for (const post of posts) {
    for (const tag of post.tags) {
      const key = tag.toLowerCase();
      const bucket = variants.get(key) ?? new Map<string, number>();
      bucket.set(tag, (bucket.get(tag) ?? 0) + 1);
      variants.set(key, bucket);
    }
  }
  return [...variants.values()]
    .map((bucket) => {
      const casings = [...bucket.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
      return { tag: casings[0][0], count: casings.reduce((sum, [, n]) => sum + n, 0) };
    })
    .sort((a, b) => b.count - a.count || a.tag.toLowerCase().localeCompare(b.tag.toLowerCase()));
}

function buildSlug(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .slice(0, 80);
}

// Mirrors _estimate_reading_time in routers/blog.py — keep the two in sync.
const CJK_RE = /[가-힣぀-ヿ一-鿿]/g;

function estimateReadingTime(content: string): number {
  const cjkCount = (content.match(CJK_RE) || []).length;
  const words = content.replace(CJK_RE, ' ').trim().split(/\s+/).filter(Boolean).length;
  return Math.max(1, Math.ceil((words + cjkCount / 2.5) / 200));
}

function getErrorMessage(err: unknown, fallback: string): string {
  const maybe = err as { response?: { data?: { detail?: string } }; message?: string };
  return maybe.response?.data?.detail ?? maybe.message ?? fallback;
}

// ── Loading Skeleton ──────────────────────────────────────────────────

function BlogSkeletonCard() {
  return (
    <div className="blog-skeleton-card">
      <div className="blog-skeleton-body">
        <div className="blog-skeleton-line chips" />
        <div className="blog-skeleton-line title" />
        <div className="blog-skeleton-line full" />
        <div className="blog-skeleton-line excerpt" />
      </div>
      <div className="blog-skeleton-thumb" />
    </div>
  );
}

// ── Empty editor form state ───────────────────────────────────────────

interface EditorForm {
  title: string;
  excerpt: string;
  content: string;
  deep_content: string;
  author: string;
  tags: string;
  category: CategoryKey;
  thumbnail_url: string;
}

const EMPTY_FORM: EditorForm = {
  title: '',
  excerpt: '',
  content: '',
  deep_content: '',
  author: '',
  tags: '',
  category: 'engineering',
  thumbnail_url: '',
};

// ── Main Component ────────────────────────────────────────────────────

// Remember only viewport coordinates and local pagination per history entry.
// Search terms and filters stay in the list URL, never in the article URL.
interface BlogPosition {
  scroll: number;
  overlayScroll: number;
  searchOpen: boolean;
  searchPage: number;
  activeIndex: number;
  heroIndex: number;
  seriesPage: number;
}
const listPositions = new Map<string, BlogPosition>();

function BlogPage({ isAdmin, slug, initialCategory }: BlogPageProps) {
  const navigate = useNavigate();
  const auth = useOptionalAuth();
  const isAuthenticated = auth?.isAuthenticated ?? false;
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const positionKey = location.key + '|' + location.pathname + location.search + location.hash;
  const [position] = useState(() => slug ? undefined : listPositions.get(positionKey));
  const restored = useRef(false);
  const overlay = useRef<HTMLDivElement>(null);
  const origin = location.state?.blogFrom;
  const depth = Number(location.state?.blogDepth);
  const hasOrigin = ['list', 'search', 'series'].includes(origin) && Number.isSafeInteger(depth) && depth > 0;
  const backLabel = hasOrigin && origin === 'search' ? '검색 결과로 돌아가기'
    : hasOrigin && origin === 'series' ? '시리즈로 돌아가기' : '글 목록으로 돌아가기';

  const initialSeed = slug ? getBlogBootstrapPost(slug) as BlogPost | null : null;
  const [view, setView] = useState<BlogView>(slug ? 'detail' : 'list');
  const [posts, setPosts] = useState<BlogPost[]>([]);
  const [nextChapter, setNextChapter] = useState<{ slug: string; title: string } | null>(null);
  const [storedSelectedPost, setSelectedPost] = useState<BlogPost | null>(initialSeed);
  // Route props update during SPA navigation before effects run. Guarding the
  // projection synchronously prevents article A from painting under URL B.
  const selectedPost = !slug || storedSelectedPost?.slug === slug ? storedSelectedPost : null;
  const editorRequestRef = useRef(0);
  const hasDeepContent = Boolean(selectedPost?.deep_content?.trim());
  const isDeepReading = searchParams.get('view') === 'deep' && hasDeepContent;
  const articleSlug = view === 'detail' && selectedPost?.category === 'paper-review'
    && selectedPost.published !== false ? selectedPost.slug : undefined;
  const readingOrigin = useMemo(() => articleSlug
    ? blogOrigin(articleSlug, isDeepReading ? 'deep' : 'easy') : undefined, [articleSlug, isDeepReading]);
  const lastReading = useRef<string | null>(null);
  useEffect(() => {
    // One exposure per displayed mode, including direct deep entries and mode switches.
    // Revalidation of the same bootstrap post must not generate a second event.
    if (!readingOrigin) {
      lastReading.current = null;
      return;
    }
    const key = readingOrigin.blog_slug + '/' + readingOrigin.reading_mode;
    const expose = () => {
      if (lastReading.current !== key && trackBlogEvent('blog_read', readingOrigin)) {
        lastReading.current = key;
      }
    };
    expose();
    return onAnalyticsGrant(expose);
  }, [readingOrigin]);
  // Keep selectedPost as the stored/default document for editing. Only the
  // reader-facing projection changes when the URL selects the detailed view.
  const readingPost = useMemo(() => (
    selectedPost && isDeepReading
      ? {
        ...selectedPost,
        content: selectedPost.deep_content!,
        // Old cached responses may not yet carry the server's derived time.
        // Use the existing matching estimator for that transitional case.
        reading_time_min: selectedPost.deep_reading_time_min
          ?? estimateReadingTime(selectedPost.deep_content!),
      }
      : selectedPost
  ), [selectedPost, isDeepReading]);
  useEffect(() => () => { editorRequestRef.current += 1; }, [location.key]);
  const [loading, setLoading] = useState(!initialSeed);
  // False while only the newest page is on screen; tag counts wait for the rest.
  const [listComplete, setListComplete] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // True only when the API definitively said the post is gone (404/410).
  const [postNotFound, setPostNotFound] = useState(false);
  const [retryPost, setRetryPost] = useState(0);

  // Editor state (admin only)
  const [editingPost, setEditingPost] = useState<BlogPost | null>(null);
  const [form, setForm] = useState<EditorForm>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  // Search lives entirely in an overlay: `searchInput` is what the user typed,
  // `query` is the debounced value that is actually fetched and mirrored to ?q=.
  // Landing on /blog?q=foo opens the overlay pre-filled so a shared search link
  // still works — a reach we keep over bigvalue, which has no searchable URL.
  // The search overlay owns only q. The list below keeps its page and filters.
  const tagFilter = searchParams.get('tag') ?? '';

  const initialQuery = searchParams.get('q') ?? '';
  const [searchOpen, setSearchOpen] = useState((Boolean(initialQuery) || !!position?.searchOpen) && !slug);
  const [searchInput, setSearchInput] = useState(initialQuery);
  const [query, setQuery] = useState(initialQuery.trim());
  const [searchResults, setSearchResults] = useState<BlogPost[] | null>(null);
  const [searching, setSearching] = useState(Boolean(initialQuery.trim()));
  // Hero carousel position. Manual only — no autoplay, so there is no timer to
  // pause for prefers-reduced-motion and nothing moves under a reader's focus.
  const [heroIndex, setHeroIndex] = useState(position?.heroIndex ?? 0);
  // Series shelf paging. Same manual-only treatment as the hero.
  const [seriesPage, setSeriesPage] = useState(position?.seriesPage ?? 0);
  const [seriesCols, setSeriesCols] = useState(seriesColumns);

  // The sticky table of contents is a wide-screen affordance only: below
  // 1200px the article gets the full column and the body's own 목차 stands in.
  const [isWideViewport, setIsWideViewport] = useState(
    () => typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia(TOC_VIEWPORT_QUERY).matches
      : false,
  );
  // Focus returns here when the overlay closes.
  const searchTriggerRef = useRef<HTMLButtonElement>(null);
  // Kept separate from `error`: sharing one slot let a failed search leave a
  // permanent banner after clearing, and let a load-all failure make a
  // successful empty search read as "검색을 완료하지 못했습니다".
  const [searchError, setSearchError] = useState<string | null>(null);
  // The search results page lives in component state, never in ?page=: the list
  // underneath reads that param, so one shared value would page both at once
  // and a deep link to /blog?page=3 would open search already on page 3.
  const [searchPage, setSearchPage] = useState(position?.searchPage ?? 1);
  // Arrow-key selection over the rows on screen. -1 is "nothing active", the
  // state every reset returns to: an index pointing at a row that a new query
  // or a page change swapped out must never stay selectable.
  const [activeIndex, setActiveIndex] = useState(position?.activeIndex ?? -1);
  // ── Data fetching ──────────────────────────────────────────────────

  const listRequestId = useRef(0);
  // Read when the first response lands, not tracked: paging must not refetch.
  const requested = useRef({ page: 1, hash: '' });
  useEffect(() => {
    requested.current = { page: Math.max(1, Number(searchParams.get('page')) || 1), hash: location.hash };
  }, [searchParams, location.hash]);
  const loadPosts = useCallback(async () => {
    const requestId = ++listRequestId.current;
    setLoading(true);
    setListComplete(false);
    setError(null);
    let shown = false;
    // Fetch the full set (both categories): series covers and tag counts read
    // every post. With ?tag= the server narrows it first.
    const fetchPage = async (page: number) => {
      const { data } = await fetchBlogPosts(tagFilter || undefined, undefined, page, 100);
      if (!Array.isArray(data?.posts) || data.page !== page
        || !Number.isInteger(data.pages) || data.pages < page) {
        throw new Error('Invalid blog pagination response.');
      }
      return data as { posts: BlogPost[]; pages: number };
    };
    try {
      const first = await fetchPage(1);
      if (requestId !== listRequestId.current) return;
      // Paint now only if the older posts cannot change what is on screen: the
      // hub has its rows and a full pager window from these alone. Otherwise a
      // sparse category would flash "no posts" and ?page=40 the wrong page.
      // A #fragment is scrolled to once, so its target must not move afterwards;
      // on narrow screens the tag card still to come sits above the series shelf.
      const inHub = initialCategory
        ? first.posts.filter((p) => normalizeCategory(p.category) === initialCategory)
        : first.posts;
      const { page, hash } = requested.current;
      if (!hash && inHub.length >= (page + PAGE_WINDOW) * PAGE_SIZE) {
        shown = true;
        setPosts(first.posts);
        setLoading(false);
      }
      const older = (await Promise.all(
        Array.from({ length: first.pages - 1 }, (_, i) => fetchPage(i + 2)),
      )).flatMap((data) => data.posts);
      if (requestId !== listRequestId.current) return;
      // Append rather than replace: an admin may have edited the painted rows.
      setPosts((prev) => {
        const base = shown ? prev : first.posts;
        const seen = new Set(base.map((p) => p.id));
        return [...base, ...older.filter((p) => !seen.has(p.id))];
      });
      setListComplete(true);
    } catch {
      if (requestId !== listRequestId.current) return;
      setError(shown ? '이전 글 목록을 불러오지 못했습니다. 지금까지 받은 글만 표시합니다.' : '글 목록을 불러오지 못했습니다. 다시 시도해 주세요.');
      // Never present a truncated list as the whole one, but do not take away
      // rows a reader already has either.
      if (!shown) setPosts([]);
    } finally {
      if (requestId === listRequestId.current) setLoading(false);
    }
  }, [tagFilter, initialCategory]);

  const publishQuery = useCallback((value: string) => {
    setSearchParams(previous => {
      const next = new URLSearchParams(previous);
      if (value) next.set('q', value);
      else next.delete('q');
      return next;
    }, { replace: true });
  }, [setSearchParams]);

  // Debounce typing, then publish the query and mirror it to ?q=. Replace rather
  // than push so the back button doesn't step through every keystroke.
  useEffect(() => {
    const next = searchInput.trim();
    if (next === query) return;
    const timer = setTimeout(() => {
      setSearchPage(1);
      setActiveIndex(-1);
      setSearchResults(null);
      setSearchError(null);
      setSearching(Boolean(next));
      setQuery(next);
      publishQuery(next);
    }, 300);
    return () => clearTimeout(timer);
  }, [searchInput, query, publishQuery]);

  // Closing drops the query synchronously rather than letting the debounce do
  // it, so ?q= and the results clear the instant the overlay goes away.
  const closeSearch = useCallback(() => {
    setSearchOpen(false);
    setSearchInput('');
    setQuery('');
    setSearchResults(null);
    setSearching(false);
    setSearchError(null);
    setSearchPage(1);
    // Reopening starts with nothing selected even when the query was already
    // empty and no debounced query transition will run.
    setActiveIndex(-1);
    publishQuery('');
    searchTriggerRef.current?.focus({ preventScroll: true });
  }, [publishQuery]);

  // Escape-to-close and body scroll lock, both only while the overlay is up.
  useEffect(() => {
    if (!searchOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        closeSearch();
        return;
      }
      if (e.key !== 'Tab') return;
      const stops = overlay.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input, a[href]');
      if (!stops?.length) return;
      const first = stops[0];
      const last = stops[stops.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, [searchOpen, closeSearch]);

  // Cmd+K / Ctrl+K from anywhere on the page — the one shortcut the trigger
  // pill advertises. Its search dialog is available on list routes.
  useEffect(() => {
    if (view !== 'list') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'k' && e.key !== 'K') return;
      if (!e.metaKey && !e.ctrlKey) return;
      // Never steal the keystroke from someone typing — the editor's fields,
      // the tag box, or any other input on the page owns it first.
      const el = e.target as HTMLElement | null;
      const tag = el?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el?.isContentEditable) return;
      // Chrome/Firefox bind Ctrl+K to the address bar; without this the
      // overlay opens behind a focused omnibox.
      e.preventDefault();
      setSearchOpen(true);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [view]);

  // Body matches can't be done client-side (the list response carries no
  // content), so an active query is always a server round-trip.
  useEffect(() => {
    if (slug) return;
    if (!query) return;
    // `cancelled` also drops a stale response that resolves after a newer one.
    let cancelled = false;
    fetchBlogPosts(tagFilter || undefined, initialCategory, 1, 20, query)
      .then((response) => {
        if (cancelled) return;
        setSearchResults((response.data?.posts ?? response.data) as BlogPost[]);
        setSearchError(null);
      })
      .catch(() => {
        if (cancelled) return;
        // A failed request must not masquerade as "no results" — an over-long
        // query (422) or a network error would otherwise tell the user their
        // search simply matched nothing.
        setSearchResults([]);
        setSearchError('검색에 실패했습니다. 잠시 후 다시 시도해주세요.');
      })
      .finally(() => {
        if (!cancelled) setSearching(false);
      });
    return () => {
      cancelled = true;
    };
  }, [query, slug, tagFilter, initialCategory]);

  // ── Category filtering ─────────────────────────────────────────────

  // /blog is one unified stream. Only the indexed /blog/category/:category
  // hubs narrow it, which is why this reads the route prop and nothing else.
  const visiblePosts = useMemo(
    () => (initialCategory ? posts.filter((p) => normalizeCategory(p.category) === initialCategory) : posts),
    [posts, initialCategory],
  );

  // Paging lives in ?page= alone, so a tag chip — which navigates to a bare
  // path — resets to page 1 for free.
  const pageCount = Math.max(1, Math.ceil(visiblePosts.length / PAGE_SIZE));
  // Out of range clamps to the last page: ?page=9 on a 2-post category shows
  // posts, not an empty column.
  const page = Math.min(Math.max(1, Number(searchParams.get('page')) || 1), pageCount);
  const pagePosts = visiblePosts.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  // Newest first. Array.sort is stable, so posts sharing a created_at keep the
  // server's own publication tie-break instead of being reshuffled here.
  const recentPosts = useMemo(
    () => [...visiblePosts].sort((a, b) => b.created_at.localeCompare(a.created_at)),
    [visiblePosts],
  );
  // A three-slide carousel needs three slides; below that the whole list is
  // already on screen and the hero would just repeat it.
  const heroPosts = useMemo(
    () => (recentPosts.length >= 3 ? recentPosts.slice(0, 3) : []),
    [recentPosts],
  );
  // Slicing the *same* sorted array from 3 is what keeps the rail from
  // repeating the hero — the two can never overlap by construction.
  const railPosts = useMemo(
    () => (heroPosts.length ? recentPosts.slice(3, 8) : []),
    [heroPosts, recentPosts],
  );
  const topTags = useMemo(() => (listComplete ? mergedTagCounts(posts).slice(0, 8) : []), [posts, listComplete]);

  useEffect(() => {
    if (slug) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) void loadPosts();
    });
    return () => {
      cancelled = true;
      listRequestId.current += 1;
    };
  }, [loadPosts, slug]);

  // A deep link into a chapter never runs the list fetch, so the end-of-article
  // nav asks for the next chapter itself. On failure the generic label stays.
  const nextChapterSlug = useMemo(() => {
    const seriesId = slug ? seriesOf(slug) : null;
    if (!seriesId) return null;
    const slugs = BLOG_SERIES[seriesId].slugs;
    const at = slugs.indexOf(slug!);
    return at >= 0 && at + 1 < slugs.length ? slugs[at + 1] : null;
  }, [slug]);
  const knownNextTitle = nextChapterSlug ? posts.find((p) => p.slug === nextChapterSlug)?.title : undefined;
  useEffect(() => {
    // The article itself comes first; the lookup starts once it has settled.
    if (!nextChapterSlug || knownNextTitle || loading) return;
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetchBlogPost(nextChapterSlug, { signal: controller.signal });
        const title = (response.data as { title?: unknown } | undefined)?.title;
        if (typeof title === 'string' && !controller.signal.aborted) {
          setNextChapter({ slug: nextChapterSlug, title });
        }
      } catch {
        // Navigation still works without the title.
      }
    })();
    return () => controller.abort();
  }, [nextChapterSlug, knownNextTitle, loading]);

  useEffect(() => {
    if (!slug) return;

    const controller = new AbortController();
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      const seed = getBlogBootstrapPost(slug) as BlogPost | null;
      setLoading(!seed);
      setError(null);
      setSelectedPost(seed);
      setPostNotFound(false);
      setView('detail');

      fetchBlogPost(slug, { signal: controller.signal })
        .then((response) => {
          if (cancelled) return;
          if (!isBlogPostDetail(response.data, slug)) throw new Error('Failed to load post.');
          setSelectedPost(response.data as BlogPost);
          setError(null);
        })
        .catch((err: unknown) => {
          if (cancelled) return;
          const status = (err as { response?: { status?: number } }).response?.status;
          // Only a definitive 404/410 means the post is gone. Anything else
          // (network failure, robots-blocked XHR in Google's renderer, 5xx)
          // must NOT flip the page to noindex — the server-rendered HTML is
          // the source of truth and already indexes real posts.
          const gone = status === 404 || status === 410;
          setPostNotFound(gone);
          if (gone) {
            invalidateBlogBootstrap(slug);
            setSelectedPost(null);
          }
          // A readable snapshot is the useful state during transient failures;
          // exposing transport details above it only adds product-internal noise.
          if (gone || !seed) setError(gone ? '이 글은 공개되지 않았거나 삭제되었습니다.' : '글을 불러오지 못했습니다. 다시 시도해 주세요.');
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [slug, retryPost]);

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return undefined;
    const queries = SERIES_BREAKPOINTS.map(([q]) => window.matchMedia(q));
    const sync = () => { setSeriesCols(seriesColumns()); setSeriesPage(0); };
    queries.forEach((q) => q.addEventListener('change', sync));
    return () => queries.forEach((q) => q.removeEventListener('change', sync));
  }, []);

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return undefined;
    const mediaQuery = window.matchMedia(TOC_VIEWPORT_QUERY);
    const handleChange = (event: MediaQueryListEvent) => setIsWideViewport(event.matches);
    mediaQuery.addEventListener('change', handleChange);
    return () => mediaQuery.removeEventListener('change', handleChange);
  }, []);

  // Tag the body's own table-of-contents heading and its list so CSS can hide
  // them on wide
  // screens, where the sticky index says the same thing. Done on the rendered
  // DOM rather than the markdown so no post content is rewritten; 목차-less
  // posts simply find nothing. Classes are cleared first because React reuses
  // heading nodes across posts.
  useLayoutEffect(() => {
    document
      .querySelectorAll('.body-toc-heading, .body-toc-list')
      .forEach((node) => node.classList.remove('body-toc-heading', 'body-toc-list'));
    if (view !== 'detail' || !readingPost) return;
    const headings = document.querySelectorAll<HTMLElement>('.blog-detail-content h2');
    for (const heading of headings) {
      if (!BODY_TOC_HEADINGS.has(heading.textContent?.trim() ?? '')) continue;
      heading.classList.add('body-toc-heading');
      heading.nextElementSibling?.classList.add('body-toc-list');
      break;
    }
  }, [view, readingPost]);

  useEffect(() => {
    if (view !== 'detail' || !readingPost || !hasDeepContent) return;
    let fragment = location.hash.slice(1);
    try { fragment = decodeURIComponent(fragment); } catch { /* Preserve a malformed fragment verbatim. */ }
    const target = fragment ? document.getElementById(fragment) : null;
    if (target) target.scrollIntoView?.({ block: 'start' });
    else window.scrollTo({ top: 0, behavior: 'auto' });
  }, [view, readingPost, hasDeepContent, location.hash]);

  // ── Detail view ────────────────────────────────────────────────────

  // React Router does not act on a URL fragment, so /blog#series-index — the
  // footer's 아티클 시리즈 link — landed at the top of the list with the shelf
  // 2,000px below it. Scroll once the target exists: the list is fetched, so
  // arriving from another page there is nothing to find on the first pass.
  useEffect(() => {
    const id = location.hash.slice(1);
    if (!id || view !== 'list' || loading || position) return;
    document.getElementById(id)?.scrollIntoView({ block: 'start' });
  }, [location.hash, view, loading, position]);

  useLayoutEffect(() => {
    if (!position || restored.current || loading || (searchOpen && searching) || view !== 'list') return;
    restored.current = true;
    listPositions.delete(positionKey);
    window.scrollTo({ top: position.scroll, behavior: 'auto' });
    if (overlay.current) overlay.current.scrollTop = position.overlayScroll;
  }, [position, positionKey, loading, searchOpen, searching, view]);

  const openPost = (post: BlogPost) => {
    editorRequestRef.current += 1;
    if (listPositions.size >= 24) listPositions.delete(listPositions.keys().next().value!);
    listPositions.set(positionKey, {
      scroll: window.scrollY, overlayScroll: overlay.current?.scrollTop ?? 0,
      searchOpen, searchPage, activeIndex, heroIndex, seriesPage,
    });
    // Keep the existing history entry intact. The detail route owns the single
    // detail fetch and is responsible for unavailable or withdrawn articles.
    setSearchOpen(false);
    navigate('/blog/' + post.slug, { state: { blogFrom: searchOpen ? 'search' : 'list', blogDepth: 1 } });
    window.scrollTo({ top: 0, behavior: 'auto' });
  };

  const closeDetail = () => {
    editorRequestRef.current += 1;
    if (hasOrigin) navigate(-depth);
    else navigate('/blog');
  };

  // ── Admin actions ──────────────────────────────────────────────────

  const openNewEditor = () => {
    editorRequestRef.current += 1;
    setEditingPost(null);
    setForm(EMPTY_FORM);
    setSaveError(null);
    setView('editor');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const openEditEditor = async (post: BlogPost, e: React.MouseEvent) => {
    e.stopPropagation();
    const request = ++editorRequestRef.current;
    // List responses intentionally omit both bodies. Fetch the complete
    // document before opening an editor that could otherwise clear one.
    let full = post;
    if (typeof post.content !== 'string') {
      try {
        full = (await fetchBlogPost(post.slug)).data as BlogPost;
      } catch (err: unknown) {
        if (request === editorRequestRef.current) {
          setError(getErrorMessage(err, '수정할 본문을 불러오지 못했습니다.'));
        }
        return;
      }
    }
    if (request !== editorRequestRef.current) return;
    setEditingPost(full);
    setForm({
      title: full.title,
      excerpt: full.excerpt,
      content: full.content,
      deep_content: full.deep_content ?? '',
      author: full.author,
      tags: full.tags.join(', '),
      category: normalizeCategory(full.category),
      thumbnail_url: full.thumbnail_url ?? '',
    });
    setSaveError(null);
    setView('editor');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleDelete = async (post: BlogPost, e: React.MouseEvent) => {
    e.stopPropagation();
    if (!window.confirm(`"${post.title}" 포스트를 삭제하시겠습니까?`)) return;
    try {
      await deleteBlogPost(post.id);
      setPosts((prev) => prev.filter((p) => p.id !== post.id));
      if (selectedPost?.id === post.id) {
        setSelectedPost(null);
        setView('list');
      }
    } catch (err: unknown) {
      alert(getErrorMessage(err, '삭제 중 오류가 발생했습니다.'));
    }
  };

  const handleSave = async () => {
    if (!form.title.trim()) { setSaveError('제목을 입력해주세요.'); return; }
    if (!form.content.trim()) { setSaveError('본문을 입력해주세요.'); return; }

    setSaving(true);
    setSaveError(null);

    const payload = {
      title: form.title.trim(),
      slug: editingPost?.slug ?? buildSlug(form.title),
      excerpt: form.excerpt.trim() || form.content.trim().slice(0, 160),
      content: form.content.trim(),
      deep_content: form.deep_content.trim() || null,
      author: form.author.trim() || '집현전 팀',
      tags: form.tags
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean),
      category: form.category,
      thumbnail_url: form.thumbnail_url.trim() || undefined,
      reading_time_min: estimateReadingTime(form.content),
    };

    try {
      if (editingPost) {
        const response = await updateBlogPost(editingPost.id, payload);
        const updated = response.data as BlogPost;
        setPosts((prev) => prev.map((p) => (p.id === editingPost.id ? updated : p)));
        setSelectedPost(updated);
        setView('detail');
      } else {
        const response = await createBlogPost(payload);
        const created = response.data as BlogPost;
        setPosts((prev) => [created, ...prev]);
        setSelectedPost(created);
        setView('detail');
      }
      // Refresh tags in the background
    } catch (err: unknown) {
      setSaveError(getErrorMessage(err, '저장 중 오류가 발생했습니다.'));
    } finally {
      setSaving(false);
    }
  };

  // ── Header shared by all views ─────────────────────────────────────

  const renderHeader = () => (
    <div className="blog-app-header">
      <div className="blog-header-nav">
        <Link className="blog-logo" to="/" aria-label="집현전 홈">
          <picture>
            <source srcSet="/Jiphyeonjeon_llama.webp" type="image/webp" />
            <img
              src="/Jiphyeonjeon_llama.png"
              alt="Jiphyeonjeon"
              className="blog-logo-icon"
              width={128}
              height={128}
              loading="eager"
              fetchPriority="high"
              onError={(e) => { e.currentTarget.style.display = 'none'; }}
            />
          </picture>
          <span className="blog-brand-name">Jiphyeonjeon</span>
        </Link>
        <div className="blog-header-actions">
          {view === 'list' && (
            <button
              ref={searchTriggerRef}
              className="blog-search-trigger"
              aria-label="블로그 글 검색"
              onClick={() => setSearchOpen(true)}
            >
              글 검색
              {/* The shortcut is advertised, not just implemented — a pill with
                  no hint is an icon button that got wider. Reads "Ctrl K" on
                  every platform: Cmd+K works too, but a second string means a
                  platform sniff, and Ctrl+K is the one both keyboards have. */}
              <kbd className="blog-search-kbd" aria-hidden="true">Ctrl K</kbd>
            </button>
          )}
          <Link className="blog-nav-btn blog-nav-btn-active" to="/blog" aria-current={view === 'list' ? 'page' : undefined}>블로그</Link>
          <button className="blog-nav-btn" onClick={() => navigate('/')}>논문 찾기</button>
          {isAuthenticated ? (
            <button className="blog-nav-btn" onClick={() => navigate('/mypage?library=history')}>내 연구</button>
          ) : (
            <button className="blog-nav-btn" onClick={() => auth?.setShowLoginModal(true)}>로그인</button>
          )}
          <ThemeToggle />
        </div>
      </div>
    </div>
  );

  // ── Search overlay ─────────────────────────────────────────────────

  // The one way a result opens — a click and Enter on the active row take it,
  // so the two can never drift apart.
  const openResult = (post: BlogPost) => openPost(post);

  // `index` arrives free from .map(). role="option" on the anchor keeps the
  // href, so middle-click and copy-link still work.
  const searchResultRow = (post: BlogPost, index: number) => (
    <a
      key={post.id}
      id={searchOptionId(index)}
      role="option"
      aria-selected={index === activeIndex}
      className={`blog-search-result${index === activeIndex ? ' active' : ''}`}
      href={`/blog/${post.slug}`}
      onClick={(e) => {
        if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || e.button !== 0) return;
        e.preventDefault();
        openResult(post);
      }}
    >
      <span className="blog-search-result-text">
        <span className="blog-search-result-title">{post.title}</span>
        <span className="blog-search-result-snippet">{post.snippet ?? post.excerpt}</span>
      </span>

      {/* Same w=456 asset the list rows request, so a post visible in the list
          underneath costs nothing to show here. No thumbnail is a layout case,
          not a missing image: min-height holds the row and the text spreads. */}
      {post.thumbnail_url && (
        <span className="blog-search-result-thumb">
          <img
            src={figureSrc(post.thumbnail_url, 456)}
            alt=""
            width={164}
            height={92}
            loading="lazy"
            decoding="async"
            onError={(e) => { e.currentTarget.parentElement!.style.display = 'none'; }}
          />
        </span>
      )}
    </a>
  );

  // The rows and only the rows: the pager and the empty states are siblings of
  // this box, not options inside a listbox.
  const optionList = (rows: BlogPost[]) => (
    <div className="blog-search-options" role="listbox" id={SEARCH_LISTBOX_ID} aria-label="검색 결과 목록">
      {rows.map(searchResultRow)}
    </div>
  );

  const renderSearchOverlay = () => {
    const results = searchResults ?? [];
    // A response is settled only after the active query has landed.
    const settled = searchResults !== null && !searching;
    const searchPageCount = Math.max(1, Math.ceil(results.length / PAGE_SIZE));
    // Clamped, not trusted: a stale page 4 against a 2-result response would
    // otherwise slice past the end and render an empty results column.
    const currentPage = Math.min(searchPage, searchPageCount);
    const pageResults = results.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
    // Exactly the rows on screen, in render order — the suggestions while the
    // query is empty, this page's results otherwise, nothing on a failure.
    const navRows = searchError ? [] : !query ? posts.slice(0, 3) : pageResults;

    const onSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (e.nativeEvent.isComposing) return;
      if (e.key === 'Enter') {
        // No active row means nothing to open — guessing the first result would
        // send a reader somewhere they never selected.
        const active = navRows[activeIndex];
        if (!active) return;
        e.preventDefault();
        openResult(active);
        return;
      }
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      if (navRows.length === 0) return;
      e.preventDefault();
      // Clamped at both ends: no wrap, and no crossing into the next page. The
      // pager is right there, and page-crossing would fight its scroll reset.
      // ArrowLeft/ArrowRight stay unbound — the input is a focused text field
      // and those move the caret.
      const next = e.key === 'ArrowDown'
        ? Math.min(activeIndex + 1, navRows.length - 1)
        : Math.max(activeIndex - 1, 0);
      setActiveIndex(next);
      // block:'nearest' so it only scrolls when the row is actually off-screen.
      // The scrolling box is .blog-search-overlay, which this finds on its own —
      // and no smooth path moves that element at all (see goToSearchPage).
      // jsdom has no scrollIntoView, hence the optional call.
      document.getElementById(searchOptionId(next))?.scrollIntoView?.({ block: 'nearest' });
    };

    const goToSearchPage = (next: number) => {
      setSearchPage(next);
      // The rows under the selection are about to be replaced.
      setActiveIndex(-1);
      // Put the reader back on row 1, not on the pager they clicked — the
      // overlay's equivalent of the list's scroll to #all-articles.
      //
      // Assignment, not scrollTo({behavior:'smooth'}): measured in Chrome, no
      // smooth path moves this element at all — not the option, not CSS
      // scroll-behavior, not scrollTo({top:0}) under it — while a plain
      // scrollTop assignment lands every time. Instant is the better feel here
      // anyway; the page's contents swap under you, so animating the gap
      // between them only draws out a jump you cannot follow.
      const box = document.querySelector<HTMLElement>('.blog-search-overlay');
      if (box) box.scrollTop = 0;
    };
    return (
      // Deliberately rendered inside .blog-container: every --wov-*/--indigo*
      // token is scoped to that element (and its light-mode override), so a
      // portal to <body> would strip the palette. position:fixed still escapes.
      // No click-to-close on the backdrop: the overlay is an opaque full-screen
      // takeover, so every stray click lands on it. That handler is why a shared
      // /blog?q=… link looked like it never opened — one click closed it and
      // wiped ?q= from the URL. Escape and the × button are the ways out.
      <div ref={overlay} className="blog-search-overlay">
        <div className="blog-search-panel" role="dialog" aria-modal="true" aria-label="글 검색 창">
          <div className="blog-search-topbar">
            <span className="blog-search-brand">
              <picture>
                <source srcSet="/Jiphyeonjeon_llama.webp" type="image/webp" />
                <img
                  src="/Jiphyeonjeon_llama.png"
                  alt="Jiphyeonjeon"
                  className="blog-search-logo"
                  width={22}
                  height={22}
                  onError={(e) => { e.currentTarget.style.display = 'none'; }}
                />
              </picture>
              집현전 블로그
            </span>
            <button type="button" className="blog-search-close" aria-label="검색 닫기" onClick={closeSearch}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="18" height="18" aria-hidden="true">
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          </div>

          {/* The magnifier lives inside the field (the input reserves it with
              padding-left) rather than beside it — one 880px control, not two. */}
          {(tagFilter || initialCategory) && (
            <p className="blog-search-scope">{[initialCategory && CATEGORY_META[initialCategory].label, tagFilter && '#' + tagFilter].filter(Boolean).join(' · ')} 안에서 검색</p>
          )}
          <div className="blog-search-field">
            <svg className="blog-search-field-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="20" height="20" aria-hidden="true">
              <circle cx="11" cy="11" r="8" />
              <line x1="21" y1="21" x2="16.65" y2="16.65" />
            </svg>
            {/* Combobox, not roving focus: the input keeps focus at all times so
                typing never breaks, and aria-activedescendant is what points a
                screen reader at the row the arrow keys selected. */}
            <input
              className="blog-search-input"
              type="search"
              autoFocus
              value={searchInput}
              placeholder="주제, 시리즈 검색"
              aria-label="검색어"
              role="combobox"
              aria-autocomplete="list"
              aria-expanded={navRows.length > 0}
              aria-controls={SEARCH_LISTBOX_ID}
              aria-activedescendant={navRows[activeIndex] ? searchOptionId(activeIndex) : undefined}
              onChange={(e) => setSearchInput(e.target.value)}
              onKeyDown={onSearchKeyDown}
            />
          </div>

          {/* aria-hidden: the live region below already states this in words
              tuned for speech, so exposing both would say the count twice. */}
          <div className="blog-search-section" aria-hidden="true">
            {query ? (
              <>
                검색 결과
                {settled && !searchError && (
                  <span className="blog-search-count">총 {results.length}개</span>
                )}
              </>
            ) : (
              '최근 아티클'
            )}
          </div>

          {/* The count reaches a screen reader here and only here: a sighted
              reader watches the list change, a reader needs it announced. */}
          <div className="blog-sr-only" role="status" aria-live="polite">
            {query && settled && !searchError ? `검색 결과 ${results.length}개` : ''}
          </div>

          <div className="blog-search-results" aria-busy={searching}>
            {searchError ? (
              // A failed request must never read as "nothing matched".
              <div className="blog-search-empty">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" width="40" height="40" aria-hidden="true">
                  <circle cx="11" cy="11" r="8" />
                  <line x1="21" y1="21" x2="16.65" y2="16.65" />
                </svg>
                <div className="blog-search-empty-title">검색을 완료하지 못했습니다</div>
                <div className="blog-search-empty-sub">검색어를 줄이거나 잠시 후 다시 시도해보세요.</div>
              </div>
            ) : !query ? (
              <>
                {/* The visible 최근 아티클 label above is aria-hidden, so the
                    suggestion list still needs a name of its own here. */}
                <div className="blog-sr-only">최근 글</div>
                {optionList(navRows)}
              </>
            ) : settled && results.length === 0 ? (
              <div className="blog-search-empty">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" width="40" height="40" aria-hidden="true">
                  <circle cx="11" cy="11" r="8" />
                  <line x1="21" y1="21" x2="16.65" y2="16.65" />
                </svg>
                <div className="blog-search-empty-title">검색 결과가 없어요</div>
              </div>
            ) : (
              <>
                {optionList(navRows)}
                {renderPager(currentPage, searchPageCount, goToSearchPage)}
              </>
            )}
          </div>
        </div>
      </div>
    );
  };

  const goToPage = (next: number) => {
    const params = new URLSearchParams(searchParams);
    if (next <= 1) params.delete('page');
    else params.set('page', String(next));
    setSearchParams(params);
    // Back to the top of the list, not to the pager the click came from.
    // jsdom has no scrollIntoView, hence the optional call.
    document.getElementById('all-articles')?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
  };

  // ── Right rail (list view) ──────────────────────────────────────────

  const railLink = (href: string) => (e: React.MouseEvent) => {
    if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    navigate(href);
  };

  const renderRail = () => (
    <aside className="blog-rail">
      {railPosts.length > 0 && (
        <section className="blog-rail-card" aria-labelledby="rail-recent">
          <h2 className="blog-rail-title" id="rail-recent">최근 글</h2>
          <ol className="blog-rail-list">
            {railPosts.map((post, i) => (
              <li key={post.id} className="blog-rail-item">
                <span className="blog-rail-rank" aria-hidden="true">{i + 1}</span>
                <a
                  className="blog-rail-link"
                  href={`/blog/${post.slug}`}
                  onClick={(e) => { e.preventDefault(); void openPost(post); }}
                >
                  {post.title}
                </a>
              </li>
            ))}
          </ol>
        </section>
      )}

      {topTags.length > 0 && (
        <section className="blog-rail-card" aria-labelledby="rail-tags">
          <h2 className="blog-rail-title" id="rail-tags">인기 태그</h2>
          <div className="blog-rail-tags">
            {topTags.map(({ tag, count }) => (
              <a
                key={tag}
                className="blog-rail-tag"
                href={`/blog?tag=${encodeURIComponent(tag)}`}
                onClick={railLink(`/blog?tag=${encodeURIComponent(tag)}`)}
              >
                {tag}
                <span className="blog-rail-count">{count}</span>
              </a>
            ))}
          </div>
          <a className="blog-rail-more" href="/blog/tags" onClick={railLink('/blog/tags')}>
            태그 전체 보기
          </a>
        </section>
      )}
    </aside>
  );

  // ── End-of-article series nav (post detail, after body content) ─────

  const renderSeriesNextNav = (currentPost: BlogPost) => {
    const seriesId = seriesOf(currentPost.slug);
    if (!seriesId) return null;
    const series = BLOG_SERIES[seriesId];
    const position = series.slugs.indexOf(currentPost.slug) + 1;
    const total = series.slugs.length;
    const prevSlug = position > 1 ? series.slugs[position - 2] : null;
    const nextSlug = position < total ? series.slugs[position] : null;
    const comparison = GEO_COMPARISONS[seriesId as keyof typeof GEO_COMPARISONS];
    const stage = comparison?.reading_guide?.find((step) => step.slugs.includes(currentPost.slug));
    const nextTitle = nextSlug
      ? posts.find((p) => p.slug === nextSlug)?.title
        ?? (nextChapter?.slug === nextSlug ? nextChapter.title : null)
      : null;
    return (
      <nav className="blog-series-next" aria-label="시리즈 이어 읽기">
        <div className="blog-series-next-meta">
          <a href={`/blog/series/${seriesId}`}>{series.title}</a>
          <span className="blog-series-next-sep" aria-hidden="true">·</span>
          <span>{`${position}/${total}편`}</span>
          {stage && <span className="blog-series-next-stage">{stage.title}</span>}
        </div>
        {nextSlug ? (
          <a className="blog-series-next-primary" rel="next" href={`/blog/${nextSlug}`}>
            {`다음: ${nextTitle ?? '시리즈 다음 글'}\u00a0→`}
          </a>
        ) : (
          <div className="blog-series-next-done">
            <span>{'시리즈의 마지막 글입니다'}</span>
            <a href={`/blog/series/${seriesId}#series-reading-title`}>{'시리즈 목차로 돌아가기'}</a>
          </div>
        )}
        {prevSlug && (
          <a className="blog-series-next-prev" rel="prev" href={`/blog/${prevSlug}`}>
            {'← 시리즈 이전 글'}
          </a>
        )}
      </nav>
    );
  };

  // ── Series index (page bottom, full container width) ────────────────

  const seriesPages = Math.ceil(Object.keys(BLOG_SERIES).length / seriesCols);

  const renderSeriesIndex = () => (
    <section className="blog-series-index" aria-labelledby="series-index">
      <div className="blog-series-head">
        <h2 className="blog-section-heading" id="series-index">아티클 시리즈</h2>
        {/* Only when there is something off-screen: at 4 series on desktop the
            shelf is a plain static grid, exactly as before. */}
        {seriesPages > 1 && (
          <div className="blog-series-controls">
            <button
              type="button"
              className="blog-hero-arrow"
              aria-label="이전 시리즈"
              disabled={seriesPage === 0}
              onClick={() => setSeriesPage((i) => Math.max(0, i - 1))}
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="18" height="18" aria-hidden="true">
                <polyline points="15 18 9 12 15 6" />
              </svg>
            </button>
            <button
              type="button"
              className="blog-hero-arrow"
              aria-label="다음 시리즈"
              disabled={seriesPage >= seriesPages - 1}
              onClick={() => setSeriesPage((i) => Math.min(seriesPages - 1, i + 1))}
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="18" height="18" aria-hidden="true">
                <polyline points="9 18 15 12 9 6" />
              </svg>
            </button>
          </div>
        )}
      </div>
      <div className="blog-series-window">
      <div
        className="blog-series-grid"
        style={{ transform: `translateX(calc(${-seriesPage} * (100% + 24px)))` }}
      >
        {Object.entries(BLOG_SERIES).map(([sid, series]) => {
          // Cover = the series' own hero when it declares one, else the first
          // chapter's thumbnail, looked up in the whole post list: a series
          // living in the other category still gets its image.
          const thumb = posts.find((p) => p.slug === series.slugs[0])?.thumbnail_url;
          const cover = series.hero ? series.hero.src : thumb && figureSrc(thumb, 456);
          return (
            <a
              key={sid}
              className="blog-series-card"
              href={`/blog/series/${sid}`}
              onClick={railLink(`/blog/series/${sid}`)}
            >
              {/* The ground is painted by the wrapper either way, so a missing
                  or failed cover costs no height. */}
              <div className={series.hero ? 'blog-series-cover blog-series-cover--hero' : 'blog-series-cover'}>
                {cover && (
                  <img
                    src={cover}
                    alt=""
                    width={190}
                    height={190}
                    loading="lazy"
                    decoding="async"
                    onError={(e) => { e.currentTarget.style.display = 'none'; }}
                  />
                )}
              </div>
              <h3 className="blog-series-title">{series.title}</h3>
              <p className="blog-series-desc">{series.description}</p>
              <span className="blog-series-count">아티클 {series.slugs.length}개</span>
            </a>
          );
        })}
      </div>
      </div>
    </section>
  );

  // ── Hero carousel (3 newest, manual only) ───────────────────────────

  const renderHero = () => {
    const step = (delta: number) =>
      setHeroIndex((i) => (i + delta + heroPosts.length) % heroPosts.length);
    return (
      // All slides occupy one grid cell, so the hero is always as tall as its
      // tallest slide and paging moves nothing below it. Manual advance only,
      // so polite is enough: the new slide is announced when it is asked for.
      <section
        className="blog-hero"
        aria-roledescription="carousel"
        aria-label="주요 글"
        aria-live="polite"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'ArrowLeft') step(-1);
          else if (e.key === 'ArrowRight') step(1);
        }}
      >
        {heroPosts.map((post, i) => {
          const cat = normalizeCategory(post.category);
          return (
            // visibility: hidden also takes the inactive slides out of the tab
            // order and the accessibility tree, so their links are unreachable.
            <div
              key={post.id}
              className={`blog-hero-slide${i === heroIndex ? '' : ' is-hidden'}`}
            >
              <div className="blog-hero-text">
                <span className="blog-row-cat" data-cat={cat}>{CATEGORY_META[cat].badge}</span>
                <h2 className="blog-hero-title">
                  <a
                    className="blog-hero-link"
                    href={`/blog/${post.slug}`}
                    onClick={(e) => { e.preventDefault(); void openPost(post); }}
                  >
                    {post.title}
                  </a>
                </h2>
                <p className="blog-hero-excerpt">{post.excerpt}</p>
                <div className="blog-hero-controls">
                  <button type="button" className="blog-hero-arrow" aria-label="이전 글" onClick={() => step(-1)}>
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="18" height="18" aria-hidden="true">
                      <polyline points="15 18 9 12 15 6" />
                    </svg>
                  </button>
                  <button type="button" className="blog-hero-arrow" aria-label="다음 글" onClick={() => step(1)}>
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="18" height="18" aria-hidden="true">
                      <polyline points="9 18 15 12 9 6" />
                    </svg>
                  </button>
                  <span className="blog-hero-counter" aria-hidden="true">
                    {i + 1} / {heroPosts.length}
                  </span>
                </div>
              </div>
              {post.thumbnail_url && (
                // Same destination as the title above it — hidden from AT so the
                // slide offers one link, not two, one of them unnamed.
                <a
                  className="blog-hero-media"
                  href={`/blog/${post.slug}`}
                  tabIndex={-1}
                  aria-hidden="true"
                  onClick={(e) => { e.preventDefault(); void openPost(post); }}
                >
                  <img
                    src={figureSrc(post.thumbnail_url, 640)}
                    alt=""
                    width={520}
                    height={280}
                    // Only the first slide is on screen at load; the server
                    // preloads this same URL (routers/seo.py::_hero_preload).
                    loading={i === 0 ? 'eager' : 'lazy'}
                    fetchPriority={i === 0 ? 'high' : 'auto'}
                    decoding="async"
                    onError={(e) => { e.currentTarget.parentElement!.style.display = 'none'; }}
                  />
                </a>
              )}
            </div>
          );
        })}
      </section>
    );
  };

  // ── List view ──────────────────────────────────────────────────────

  const renderList = () => (
    <>
      {/* The hero leads the page, so the masthead is gone visually. The h1
          stays for assistive tech and for crawlers that render the SPA — the
          SSR copy in routers/seo.py has its own, and dropping this one would
          leave the rendered DOM with no heading at all. */}
      <header className="blog-header">
        <h1 className="blog-sr-only">집현전 블로그</h1>
        {isAdmin && (
          <div className="blog-admin-bar">
            <button className="blog-new-post-btn" onClick={openNewEditor}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="14" height="14">
                <line x1="12" y1="5" x2="12" y2="19" />
                <line x1="5" y1="12" x2="19" y2="12" />
              </svg>
              New Post
            </button>
          </div>
        )}
      </header>

      {initialCategory && (
        <div className="blog-tag-filter">
          <span className="blog-tag-filter-label">{CATEGORY_META[initialCategory].label}</span>
          <a className="blog-tag-filter-clear" href="/blog" aria-label="전체 글 보기" onClick={railLink('/blog')}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="14" height="14" aria-hidden="true">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </a>
        </div>
      )}

      {tagFilter && (
        <div className="blog-tag-filter">
          <span className="blog-tag-filter-label">태그: {tagFilter}</span>
          <button
            type="button"
            className="blog-tag-filter-clear"
            aria-label="태그 필터 해제"
            onClick={() => navigate('/blog')}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="14" height="14" aria-hidden="true">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>
      )}

      {error && <div className="blog-error" role="alert">{error} <button className="blog-retry" onClick={loadPosts}>다시 불러오기</button></div>}

      {error && !posts.length ? null : loading ? (
        <div className="blog-skeleton-grid">
          {[0, 1, 2, 3].map((i) => <BlogSkeletonCard key={i} />)}
        </div>
      ) : posts.length === 0 ? (
        <div className="blog-empty">
          <div className="blog-empty-icon">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" width="48" height="48" style={{ opacity: 0.3 }}>
              <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
              <polyline points="14 2 14 8 20 8" />
              <line x1="16" y1="13" x2="8" y2="13" />
              <line x1="16" y1="17" x2="8" y2="17" />
              <polyline points="10 9 9 9 8 9" />
            </svg>
          </div>
          <div className="blog-empty-title">
            게시물이 없습니다
          </div>
          <div className="blog-empty-subtitle">
            {isAdmin ? '첫 번째 블로그 포스트를 작성해보세요.' : '곧 새로운 글이 올라올 예정입니다.'}
          </div>
        </div>
      ) : (
        <>
          {heroPosts.length > 0 && renderHero()}

          <div className="blog-layout">
            <section className="blog-main" aria-labelledby="all-articles">
              <h2 className="blog-section-heading" id="all-articles">전체 아티클</h2>
              {visiblePosts.length === 0 ? (
                <div className="blog-empty">
                  <div className="blog-empty-icon">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" width="48" height="48" style={{ opacity: 0.3 }}>
                      <circle cx="11" cy="11" r="8" />
                      <line x1="21" y1="21" x2="16.65" y2="16.65" />
                    </svg>
                  </div>
                  <div className="blog-empty-title">
                    {initialCategory === 'paper-review' ? '논문 리뷰 글이 아직 없습니다' : '개발 노트가 아직 없습니다'}
                  </div>
                  <div className="blog-empty-subtitle">
                    {initialCategory === 'paper-review'
                      ? '딥리뷰를 블로그 초안으로 정리하면 이곳에 모입니다.'
                      : '집현전 개발·제품 이야기가 곧 올라올 예정입니다.'}
                  </div>
                </div>
              ) : (
                <div className="blog-grid">
                  {pagePosts.map((post) => {
                    const cat = normalizeCategory(post.category);
                    return (
                      // The admin buttons are siblings of the row, not children:
                      // a <button> inside an <a> is invalid, folds into the link's
                      // accessible name, and could never be reached with Enter.
                      <div key={post.id} className="blog-row-wrap">
                        <a
                          className="blog-row"
                          href={`/blog/${post.slug}`}
                          aria-label={post.title}
                          onClick={(e) => {
                            e.preventDefault();
                            // This invalidates the pending editor only on a click, never during render.
                            // eslint-disable-next-line react-hooks/refs
                            void openPost(post);
                          }}
                        >
                          <div className="blog-row-text">
                            <div className="blog-row-chips">
                              <span className="blog-row-cat" data-cat={cat}>{CATEGORY_META[cat].badge}</span>
                              <span className="blog-row-author">{post.author}</span>
                            </div>

                            <h3 className="blog-row-title">{post.title}</h3>

                            <p className="blog-row-excerpt">{post.excerpt}</p>
                          </div>

                          {/* No thumbnail is a layout case, not a missing image: the
                              text column simply takes the whole row. */}
                          {post.thumbnail_url && (
                            <div className="blog-row-thumb">
                              <img
                                src={figureSrc(post.thumbnail_url, 456)}
                                alt=""
                                width={228}
                                height={128}
                                loading="lazy"
                                decoding="async"
                                onError={(e) => { e.currentTarget.parentElement!.style.display = 'none'; }}
                              />
                            </div>
                          )}
                        </a>

                        {isAdmin && (
                          <div className="blog-card-admin-actions">
                            <button
                              className="blog-card-edit-btn"
                              onClick={(e) => openEditEditor(post, e)}
                              aria-label="Edit post"
                            >
                              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="12" height="12">
                                <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
                                <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" />
                              </svg>
                              Edit
                            </button>
                            <button
                              className="blog-card-delete-btn"
                              onClick={(e) => handleDelete(post, e)}
                              aria-label="Delete post"
                            >
                              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="12" height="12">
                                <polyline points="3 6 5 6 21 6" />
                                <path d="M19 6l-1 14H6L5 6" />
                                <path d="M10 11v6M14 11v6" />
                                <path d="M9 6V4h6v2" />
                              </svg>
                              Delete
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {renderPager(page, pageCount, goToPage)}
            </section>

            {renderRail()}
          </div>

          {renderSeriesIndex()}
        </>
      )}
    </>
  );

  // ── Detail view ────────────────────────────────────────────────────

  const renderDetail = () => {
    if (!selectedPost) {
      return (
        <div className="blog-detail">
          <button type="button" className="blog-detail-back" onClick={closeDetail}>
            {backLabel}
          </button>
          {loading ? (
            <div className="blog-empty-title" role="status">글을 불러오는 중…</div>
          ) : (
            <div className="blog-error" role="alert">
              {error ?? '글을 찾을 수 없습니다.'}
              {!postNotFound && <button className="blog-retry" onClick={() => setRetryPost(value => value + 1)}>다시 불러오기</button>}
            </div>
          )}
        </div>
      );
    }

    const displayedPost = readingPost!;
    const paperReference = extractPrimaryPaperReference(selectedPost);
    const paperViewerHref = paperReference ? buildPaperViewerHref(paperReference) : null;
    const dek = leadingH1Text(displayedPost.content);

    return (
      <article className="blog-detail" data-reading-view={isDeepReading ? 'deep' : 'default'}>
        <button type="button" className="blog-detail-back" onClick={closeDetail}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="14" height="14" aria-hidden="true">
            <line x1="19" y1="12" x2="5" y2="12" />
            <polyline points="12 19 5 12 12 5" />
          </svg>
          {backLabel}
        </button>

        <header>
          <h1 className="blog-detail-title">{selectedPost.title}</h1>
          {dek && dek !== selectedPost.title && (
            <h2 className="blog-detail-dek">{dek}</h2>
          )}
          {selectedPost.excerpt && (
            <p className="blog-detail-lead">{selectedPost.excerpt}</p>
          )}

          <div className="blog-detail-meta">
            <div className="blog-detail-byline">
              <CategoryBadge category={selectedPost.category} />
              <span className="blog-detail-author">{selectedPost.author}</span>
              <time dateTime={selectedPost.created_at}>{formatDate(selectedPost.created_at)}</time>
              <span>읽는 시간 {displayedPost.reading_time_min}분</span>
            </div>
            {(hasDeepContent || paperViewerHref || paperReference?.title) && (
              <div className="blog-detail-actions">
                {hasDeepContent && (
                  <>
                    <span className="blog-detail-reading-mode" aria-live="polite">
                      {isDeepReading ? '상세 읽기' : '쉬운 읽기'}
                    </span>
                    <Link
                      className="blog-detail-pdf-link blog-detail-reading-link"
                      to={`/blog/${selectedPost.slug}${isDeepReading ? '' : '?view=deep'}`}
                      state={hasOrigin ? { blogFrom: origin, blogDepth: depth + 1 } : undefined}
                      aria-label={`${selectedPost.title} ${isDeepReading ? '쉬운 읽기' : '상세 읽기'}`}
                    >
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="14" height="14" aria-hidden="true">
                        <path d="M4 4h6a2 2 0 0 1 2 2v15a3 3 0 0 0-3-3H4z" />
                        <path d="M20 4h-6a2 2 0 0 0-2 2v15a3 3 0 0 1 3-3h5z" />
                      </svg>
                      {isDeepReading ? '쉬운 읽기' : '상세 읽기'}
                    </Link>
                  </>
                )}
                {paperViewerHref && (
                  <a className="blog-detail-pdf-link" href={paperViewerHref} aria-label={`${paperReference?.title ?? selectedPost.title} PDF 보기`}>
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="14" height="14" aria-hidden="true">
                      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                      <polyline points="14 2 14 8 20 8" />
                      <line x1="16" y1="13" x2="8" y2="13" />
                      <line x1="16" y1="17" x2="8" y2="17" />
                    </svg>
                    PDF 보기
                  </a>
                )}
                {paperReference?.title && (
                  <button
                    type="button"
                    className="blog-detail-pdf-link blog-detail-question-link"
                    onClick={() => {
                      if (readingOrigin) trackBlogEvent('blog_question_click', readingOrigin);
                      navigate('/', { state: {
                        researchDraft: paperQuestion(paperReference,
                          import.meta.env.VITE_BLOG_EVIDENCE_QUESTIONS === 'true' ? articleSlug : undefined),
                        blogOrigin: readingOrigin,
                      } });
                    }}
                  >
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="14" height="14" aria-hidden="true">
                      <path d="M4 19.5V4.5A2.5 2.5 0 0 1 6.5 2h11A2.5 2.5 0 0 1 20 4.5v10a2.5 2.5 0 0 1-2.5 2.5H9l-5 4z" />
                    </svg>
                    이 논문으로 질문 작성
                  </button>
                )}
              </div>
            )}
          </div>

          {selectedPost.tags.length > 0 && (
            <div className="blog-detail-tags">
              {selectedPost.tags.map((tag) => (
                <span key={tag} className="blog-tag">{tag}</span>
              ))}
            </div>
          )}
        </header>

        {(() => {
          const seriesId = seriesOf(selectedPost.slug);
          if (!seriesId) return null;
          const series = BLOG_SERIES[seriesId];
          const position = series.slugs.indexOf(selectedPost.slug) + 1;
          const prevSlug = position > 1 ? series.slugs[position - 2] : null;
          const nextSlug = position < series.slugs.length ? series.slugs[position] : null;
          return (
            <nav className="blog-series" aria-label="시리즈 탐색">
              <a href={`/blog/series/${seriesId}`}>{series.title}</a>
              {` · ${position}/${series.slugs.length}편`}
              {prevSlug && <a rel="prev" href={`/blog/${prevSlug}`}>← 시리즈 이전 글</a>}
              {nextSlug && <a rel="next" href={`/blog/${nextSlug}`}>시리즈 다음 글 →</a>}
            </nav>
          );
        })()}

        <div className="blog-detail-content">
          <ReactMarkdown
            remarkPlugins={BLOG_REMARK_PLUGINS}
            rehypePlugins={[rehypeRaw, [rehypeFigureSizes, selectedPost.figure_sizes], rehypeKoreanStrong, rehypeSlug, rehypeKatex]}
          >
            {normalizeBlogMarkdown(displayedPost.content)}
          </ReactMarkdown>
        </div>

        <BlogVideos videos={selectedPost.videos} />

        {renderSeriesNextNav(selectedPost)}

        {isAdmin && (
          <div className="blog-detail-admin-bar">
            <button
              className="blog-card-edit-btn"
              onClick={(e) => openEditEditor(selectedPost, e)}
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="13" height="13">
                <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
                <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" />
              </svg>
              Edit Post
            </button>
            <button
              className="blog-card-delete-btn"
              onClick={(e) => handleDelete(selectedPost, e)}
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="13" height="13">
                <polyline points="3 6 5 6 21 6" />
                <path d="M19 6l-1 14H6L5 6" />
                <path d="M10 11v6M14 11v6" />
                <path d="M9 6V4h6v2" />
              </svg>
              Delete Post
            </button>
          </div>
        )}
      </article>
    );
  };

  // ── Editor view (admin) ────────────────────────────────────────────

  const renderEditor = () => (
    <div className="blog-editor">
      <div className="blog-editor-header">
        <span className="blog-editor-title-text">
          {editingPost ? 'Edit Post' : 'New Post'}
        </span>
        <div className="blog-editor-actions">
          <button
            className="blog-editor-cancel-btn"
            onClick={() => {
              if (editingPost && selectedPost) {
                setView('detail');
              } else {
                setView('list');
              }
            }}
          >
            Cancel
          </button>
          <button
            className="blog-editor-save-btn"
            onClick={handleSave}
            disabled={saving}
          >
            {saving ? (
              <>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="14" height="14" style={{ animation: 'spin 1s linear infinite' }}>
                  <path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83" />
                </svg>
                Saving...
              </>
            ) : (
              <>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="14" height="14">
                  <path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z" />
                  <polyline points="17 21 17 13 7 13 7 21" />
                  <polyline points="7 3 7 8 15 8" />
                </svg>
                Save Post
              </>
            )}
          </button>
        </div>
      </div>

      {saveError && <div className="blog-error">{saveError}</div>}

      <div className="blog-editor-form">
        <div className="blog-editor-field">
          <label className="blog-editor-label" htmlFor="blog-field-title">Title</label>
          <input
            id="blog-field-title"
            className="blog-editor-input"
            type="text"
            placeholder="Post title..."
            value={form.title}
            onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))}
          />
        </div>

        <div className="blog-editor-field">
          <label className="blog-editor-label">Category</label>
          <div className="blog-editor-segments" role="radiogroup" aria-label="Post category">
            {(Object.keys(CATEGORY_META) as CategoryKey[]).map((key) => (
              <button
                key={key}
                type="button"
                role="radio"
                data-cat={key}
                aria-checked={form.category === key}
                className={`blog-editor-segment ${form.category === key ? 'active' : ''}`}
                onClick={() => setForm((f) => ({ ...f, category: key }))}
              >
                {CATEGORY_META[key].badge}
              </button>
            ))}
          </div>
          <span className="blog-editor-hint">
            'Paper Review'는 논문 리뷰 섹션, 'Engineering'은 개발·제품 노트 섹션으로 묶입니다.
          </span>
        </div>

        <div className="blog-editor-field">
          <label className="blog-editor-label" htmlFor="blog-field-excerpt">Excerpt</label>
          <input
            id="blog-field-excerpt"
            className="blog-editor-input"
            type="text"
            placeholder="Short description shown in the card list..."
            value={form.excerpt}
            onChange={(e) => setForm((f) => ({ ...f, excerpt: e.target.value }))}
          />
        </div>

        <div className="blog-editor-field">
          <label className="blog-editor-label" htmlFor="blog-field-author">Author</label>
          <input
            id="blog-field-author"
            className="blog-editor-input"
            type="text"
            placeholder="Author name (default: 집현전 팀)"
            value={form.author}
            onChange={(e) => setForm((f) => ({ ...f, author: e.target.value }))}
          />
        </div>

        <div className="blog-editor-field">
          <label className="blog-editor-label" htmlFor="blog-field-tags">Tags</label>
          <input
            id="blog-field-tags"
            className="blog-editor-input"
            type="text"
            placeholder="Comma-separated tags: AI, Research, NLP"
            value={form.tags}
            onChange={(e) => setForm((f) => ({ ...f, tags: e.target.value }))}
          />
        </div>

        <div className="blog-editor-field">
          <label className="blog-editor-label" htmlFor="blog-field-thumb">Thumbnail URL</label>
          <input
            id="blog-field-thumb"
            className="blog-editor-input"
            type="text"
            placeholder="https://... (leave blank for gradient placeholder)"
            value={form.thumbnail_url}
            onChange={(e) => setForm((f) => ({ ...f, thumbnail_url: e.target.value }))}
          />
        </div>

        <div className="blog-editor-field">
          <label className="blog-editor-label" htmlFor="blog-field-content">Content (Markdown)</label>
          <textarea
            id="blog-field-content"
            className="blog-editor-textarea"
            placeholder={`# Section Title\n\nWrite your post content in Markdown...\n\n## Sub-section\n\nParagraph text here.`}
            value={form.content}
            onChange={(e) => setForm((f) => ({ ...f, content: e.target.value }))}
          />
          <span className="blog-editor-hint">
            Supports: # headings, **bold**, *italic*, `code`, - lists, 1. ordered lists, {'>'} blockquote, ``` code blocks
          </span>
        </div>
        <div className="blog-editor-field">
          <label className="blog-editor-label" htmlFor="blog-field-deep-content">상세 본문 (Markdown, 선택)</label>
          <textarea
            id="blog-field-deep-content"
            className="blog-editor-textarea"
            value={form.deep_content}
            onChange={(e) => setForm((f) => ({ ...f, deep_content: e.target.value }))}
            placeholder="기본 본문에서 이어 읽을 상세 리뷰"
          />
          <span className="blog-editor-hint">내용이 있으면 글 상단에 ‘상세 읽기’ 링크가 표시됩니다.</span>
        </div>
      </div>
    </div>
  );

  // ── Render ─────────────────────────────────────────────────────────

  const seoPost = view === 'detail' ? readingPost : null;
  const seoStoredPost = selectedPost
    ? { ...selectedPost, updated_at: selectedPost.updated_at ?? undefined }
    : null;
  const normalizedSeoPost = seoPost
    ? { ...seoPost, updated_at: seoPost.updated_at ?? undefined }
    : null;
  const categoryView = view === 'list';
  const seoMeta = normalizedSeoPost && seoStoredPost ? blogSeoMeta(seoStoredPost) : null;
  const readingLabel = selectedPost?.index_deep_view && hasDeepContent
    ? ` · ${isDeepReading ? '상세 읽기' : '쉬운 읽기'}` : '';
  const seoTitle = seoMeta
    ? seoMeta.title + readingLabel
    : initialCategory
      ? CATEGORY_SEO[initialCategory].title
      : BLOG_TITLE;
  const seoDescription = seoMeta
    ? seoMeta.description
    : initialCategory ? CATEGORY_SEO[initialCategory].description : BLOG_DESCRIPTION;
  const hasSlugError = Boolean(slug && view === 'detail' && !loading && !seoPost && postNotFound);
  const seoRobots = hasSlugError || seoPost?.published === false || (categoryView && (query || tagFilter))
    ? 'noindex,nofollow'
    : seoPost ? 'index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1' : undefined;
  const listCanonical = initialCategory
    ? `${SITE_URL}/blog/category/${initialCategory}`
    : blogCanonical(hasSlugError ? undefined : slug);
  const seoCanonical = seoPost
    ? blogReadingCanonical(seoStoredPost ?? normalizedSeoPost!, isDeepReading)
    // Each page lists a different slice, so collapsing them to page 1 would
    // drop pages 2..n from the index.
    : categoryView && page > 1
      ? `${listCanonical}?page=${page}`
      : listCanonical;
  const seoLocale = seoPost
    ? localeFor(detectLang(`${seoPost.title} ${seoPost.content || seoPost.excerpt || ''}`))
    : 'ko_KR';

  // Preserve the server-rendered head until a requested article is resolved.
  // A pending/failed API call cannot determine a detailed URL's canonical.
  return (
    <div className="blog-container">
      {(!slug || seoPost?.slug === slug || hasSlugError) && <SEOHead
        title={seoTitle}
        description={seoDescription}
        canonical={seoCanonical}
        robots={seoRobots}
        type={seoPost ? 'article' : 'website'}
        image={seoPost ? seoPost.thumbnail_url || OG_DEFAULT_IMAGE : undefined}
        publishedTime={seoPost ? seoPost.created_at : undefined}
        modifiedTime={seoPost ? seoPost.updated_at || seoPost.created_at : undefined}
        locale={seoLocale}
        jsonLd={normalizedSeoPost ? blogPostingGraph(normalizedSeoPost, seoStoredPost ?? normalizedSeoPost, isDeepReading) : blogIndexGraph(posts)}
      />}
      {renderHeader()}
      {searchOpen && renderSearchOverlay()}
      <main id="main" tabIndex={-1} className={`blog-content${view === 'list' ? ' blog-content--list' : ''}`}>
        {view === 'list' && renderList()}
        {view === 'detail' && (
          <div className="blog-detail-layout">
            {renderDetail()}
            {isWideViewport && selectedPost && <BlogTableOfContents postKey={`${selectedPost.slug}:${isDeepReading ? 'deep' : 'default'}`} />}
          </div>
        )}
        {view === 'editor' && isAdmin && renderEditor()}
      </main>
    </div>
  );
}

export default BlogPage;
