// Centralized JSON-LD structured-data builders.
//
// Pure functions only — no DOM, no React. A parallel Python SSR builder must
// byte-match these shapes, so do not reorder keys or change values without
// coordinating both sides.

import {
  extractPrimaryPaperReference,
  type BlogPaperReference,
} from '../utils/blogPaperReference';
import type { BlogPostVideo } from '../utils/blogBootstrap';
import { BLOG_SERIES, seriesOf } from './series';
import { INTRODUCE_FAQ } from './introduceFaq';

export const SITE_URL = 'https://jiphyeonjeon.kr';
export const OG_DEFAULT_IMAGE = `${SITE_URL}/og-default.jpg`;
export const INTRODUCE_URL = `${SITE_URL}/introduce/`;
export const INTRODUCE_KO_URL = `${SITE_URL}/ko/introduce/`;

const ORG_ID = 'https://jiphyeonjeon.kr/#organization';

// Shared language-detection contract — a parallel Python builder implements the
// identical rule, so do not deviate. Korean if any Hangul char is present.
const HANGUL_RE = /[가-힣ᄀ-ᇿ㄰-㆏]/;

export function detectLang(text: string): 'ko' | 'en' {
  return HANGUL_RE.test(text) ? 'ko' : 'en';
}

export function localeFor(lang: string): string {
  return lang === 'ko' ? 'ko_KR' : 'en_US';
}

export interface BlogPostLike {
  slug: string;
  title: string;
  excerpt: string;
  content: string;
  deep_content?: string | null;
  index_deep_view?: boolean;
  author: string;
  tags: string[];
  category?: string;
  // Nullable: the list endpoint resolves an effective cover and returns null
  // when a post has none, rather than the /og-default.jpg placeholder.
  thumbnail_url?: string | null;
  created_at: string;
  updated_at?: string;
  videos?: BlogPostVideo[];
}

/** Human-readable section name for a post category (used in JSON-LD articleSection). */
export function categorySection(category?: string): string {
  return category === 'paper-review' ? 'Paper Reviews' : 'Engineering';
}

export function organizationNode(): Record<string, unknown> {
  return {
    '@type': 'Organization',
    '@id': ORG_ID,
    name: 'Jiphyeonjeon',
    alternateName: ['집현전', 'Jiphyeonjeon Team', '집현전 팀'],
    url: SITE_URL,
    description:
      'AI-powered academic paper search and multi-agent deep-review web app for '
      + 'researchers, covering arXiv, Google Scholar, OpenAlex, DBLP, '
      + 'Connected Papers, and Korean academic search.',
    disambiguatingDescription:
      'A modern AI research tool; not the 15th-century Joseon-dynasty royal '
      + 'research institute of the same name (the Hall of Worthies).',
    // Same in routers/seo.py and web-ui/index.html; tests compare all three.
    sameAs: [
      'https://github.com/KimJiSeong1994/PaperReview',
      'https://www.youtube.com/channel/UC_MT1i-VXfY9Mbocwd3qGSw',
    ],
    logo: {
      '@type': 'ImageObject',
      url: `${SITE_URL}/Jiphyeonjeon_llama.png`,
    },
    // The person who builds and runs the site, as shown on /introduce/#maker.
    // Their own profiles hang here, not on the Organization's sameAs.
    founder: {
      '@type': 'Person',
      '@id': `${INTRODUCE_URL}#maker`,
      name: 'Jiseong',
      jobTitle: 'AI Researcher',
      worksFor: { '@type': 'Organization', name: 'BIGVALUE' },
      sameAs: [
        'https://github.com/KimJiSeong1994',
        'https://www.linkedin.com/in/jiseong-kim-868218193/',
      ],
    },
  };
}

export function websiteNode(): Record<string, unknown> {
  return {
    '@type': 'WebSite',
    '@id': `${SITE_URL}/#website`,
    url: SITE_URL,
    name: 'Jiphyeonjeon',
    alternateName: '집현전',
    inLanguage: ['en', 'ko'],
    publisher: { '@id': ORG_ID },
    // Sitelinks searchbox — the ?q= target is read by SearchPage.
    potentialAction: {
      '@type': 'SearchAction',
      target: {
        '@type': 'EntryPoint',
        urlTemplate: `${SITE_URL}/?q={search_term_string}`,
      },
      'query-input': 'required name=search_term_string',
    },
  };
}

/** WebApplication node describing what the product actually does (GEO). */
/** Kept identical to the WebApplication node in web-ui/index.html (structuredData.test checks). */
export const APP_DESCRIPTION =
  'Conversational AI research assistant for academic papers: answers with numbered citations '
  + 'to papers found across scholarly sources, a fast deep review, and source-grounded claim '
  + 'verification in a full review.';

export const APP_FEATURES = [
  'Ask about papers in plain language, in a saved conversation',
  'Paper search across multiple scholarly sources, depending on the query and source availability',
  'Answers with numbered citations to the papers they draw on',
  'Cited papers, a full result list and a graph of available relationships',
  'PDF highlights on request when paper text is available',
  'Fast deep review, and full review with source-grounded claim verification',
  'Sample answers readable without sign-in',
  'Study curriculum builder and citation graph explorer',
];

/** The introduce pages' title and description, shared by App's SEOHead and the AboutPage node. */
export const INTRODUCE_META = {
  en: {
    title: 'AI Paper Search & Review | About Jiphyeonjeon',
    description:
      'Find relevant papers with Jiphyeonjeon, follow citations from an answer to its sources, and check claims against the text in a full review.',
  },
  ko: {
    title: 'AI 논문 검색·리뷰 도구 | 집현전 소개',
    description:
      '집현전은 관련 논문을 찾고 답변의 인용 근거를 확인할 수 있는 AI 연구 도우미입니다. 정밀 리뷰에서는 주요 주장을 원문과 대조합니다.',
  },
} as const;

/** FAQPage for the visible introduce FAQ; the text is the rendered text, word for word. */
export function faqPageNode(locale: 'en' | 'ko'): Record<string, unknown> {
  const url = locale === 'ko' ? INTRODUCE_KO_URL : INTRODUCE_URL;
  return {
    '@type': 'FAQPage',
    '@id': `${url}#faq`,
    url,
    inLanguage: locale,
    isPartOf: { '@id': `${url}#about` },
    mainEntity: INTRODUCE_FAQ[locale].map(item => ({
      '@type': 'Question',
      name: item.question,
      acceptedAnswer: { '@type': 'Answer', text: item.answer },
    })),
  };
}

export function softwareApplicationNode(): Record<string, unknown> {
  return {
    '@type': 'WebApplication',
    '@id': `${SITE_URL}/#app`,
    name: 'Jiphyeonjeon',
    url: SITE_URL,
    description: APP_DESCRIPTION,
    applicationCategory: 'EducationalApplication',
    operatingSystem: 'Web',
    browserRequirements: 'Requires JavaScript. Works in a modern web browser.',
    inLanguage: ['en', 'ko'],
    audience: {
      '@type': 'EducationalAudience',
      audienceType: ['Researchers', 'Graduate students', 'Research engineers'],
    },
    featureList: APP_FEATURES,
    offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
    publisher: { '@id': ORG_ID },
    sameAs: ['https://github.com/KimJiSeong1994/PaperReview'],
  };
}

export function homeGraph(): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@graph': [organizationNode(), websiteNode(), softwareApplicationNode()],
  };
}

/** About-page graph that connects the visible product explanation to the site entity. */
export function introduceGraph(locale: 'en' | 'ko' = 'en'): Record<string, unknown> {
  const isKorean = locale === 'ko';
  const url = isKorean ? INTRODUCE_KO_URL : INTRODUCE_URL;
  const { title, description } = INTRODUCE_META[locale];
  return {
    '@context': 'https://schema.org',
    '@graph': [
      organizationNode(),
      websiteNode(),
      softwareApplicationNode(),
      {
        '@type': 'AboutPage',
        '@id': `${url}#about`,
        url,
        name: title,
        description,
        inLanguage: locale,
        isPartOf: { '@id': `${SITE_URL}/#website` },
        about: { '@id': `${SITE_URL}/#app` },
        mainEntity: { '@id': `${SITE_URL}/#app` },
        publisher: { '@id': ORG_ID },
      },
      {
        '@type': 'BreadcrumbList',
        '@id': `${url}#breadcrumb`,
        itemListElement: [
          {
            '@type': 'ListItem',
            position: 1,
            name: isKorean ? '집현전' : 'Jiphyeonjeon',
            item: `${SITE_URL}/`,
          },
          {
            '@type': 'ListItem',
            position: 2,
            name: isKorean ? '소개' : 'About',
            item: url,
          },
        ],
      },
      faqPageNode(locale),
    ],
  };
}

export function blogCanonical(slug?: string): string {
  return slug ? `${SITE_URL}/blog/${slug}` : `${SITE_URL}/blog`;
}

/** Only separately indexed reading views get a distinct canonical URL. */
export function blogReadingCanonical(post: BlogPostLike, deepView = false): string {
  const suffix = deepView && post.index_deep_view && post.deep_content?.trim() ? '?view=deep' : '';
  return `${blogCanonical(post.slug)}${suffix}`;
}

export function blogBreadcrumb(title?: string, slug?: string): Record<string, unknown> {
  const itemListElement: Record<string, unknown>[] = [
    {
      '@type': 'ListItem',
      position: 1,
      name: 'Home',
      item: `${SITE_URL}/`,
    },
    {
      '@type': 'ListItem',
      position: 2,
      name: 'Blog',
      item: `${SITE_URL}/blog`,
    },
  ];

  if (title && slug) {
    itemListElement.push({
      '@type': 'ListItem',
      position: 3,
      name: title,
      item: blogCanonical(slug),
    });
  }

  return {
    '@type': 'BreadcrumbList',
    itemListElement,
  };
}

/** ScholarlyArticle node for the paper a review is about (keep in byte-sync with seo.py). */
function scholarlyArticleNode(ref: BlogPaperReference & { url: string }): Record<string, unknown> {
  const node: Record<string, unknown> = {
    '@type': 'ScholarlyArticle',
    '@id': ref.url,
    name: ref.title,
  };
  if (ref.authors.length > 0) {
    node.author = ref.authors.map((name) => ({ '@type': 'Person', name }));
  }
  const identifiers: Record<string, unknown>[] = [];
  if (ref.arxiv_id) {
    identifiers.push({ '@type': 'PropertyValue', propertyID: 'arXiv', value: ref.arxiv_id });
  }
  if (ref.doi) {
    identifiers.push({ '@type': 'PropertyValue', propertyID: 'DOI', value: ref.doi });
    if (ref.arxiv_id) {
      node.sameAs = [`https://doi.org/${ref.doi}`];
    }
  }
  if (identifiers.length > 0) {
    node.identifier = identifiers;
  }
  return node;
}

export function blogAuthorNode(byline?: string | null): Record<string, unknown> | null {
  const name = byline?.trim() ?? '';
  if (!name) return null;
  if (name.toLocaleLowerCase('en-US') === 'jiphyeonjeon team') {
    const organization = organizationNode();
    return {
      '@type': organization['@type'],
      '@id': organization['@id'],
      name: organization.name,
      alternateName: organization.alternateName,
      url: organization.url,
    };
  }
  return { '@type': 'Person', name };
}

/** YouTube page for a post video: the Shorts player for shorts. */
export function videoUrl(video: BlogPostVideo): string {
  return video.kind === 'short'
    ? `https://www.youtube.com/shorts/${video.id}`
    : `https://www.youtube.com/watch?v=${video.id}`;
}

/** ISO 8601 duration for a non-negative second count (187 -> PT3M7S). */
function isoDuration(seconds: number): string {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const secs = seconds % 60;
  return `PT${hours ? `${hours}H` : ''}${minutes ? `${minutes}M` : ''}${secs || !(hours || minutes) ? `${secs}S` : ''}`;
}

// Mirrors routers/seo.py::_video_object_node, key order included.
function videoObjectNode(video: BlogPostVideo, excerpt: string): Record<string, unknown> {
  const url = videoUrl(video);
  const node: Record<string, unknown> = {
    '@type': 'VideoObject',
    name: video.title,
    description: video.description || excerpt,
    thumbnailUrl: `https://i.ytimg.com/vi/${video.id}/hqdefault.jpg`,
  };
  if (video.published_at) node.uploadDate = video.published_at;
  if (video.duration_s != null) node.duration = isoDuration(video.duration_s);
  node.embedUrl = `https://www.youtube.com/embed/${video.id}`;
  node.contentUrl = url;
  node.url = url;
  return node;
}

// Parse a '## 자주 묻는 질문' section into Q/A pairs -> FAQPage. Empty until a
// post adds an FAQ section; mirrors routers/seo.py::_extract_faq.
// No /m flag: $ must mean end-of-string (mirrors Python's \Z). Line starts are
// anchored with (?:^|\n) instead, since /m would make $ match every line end
// and truncate the section/answer capture right after the heading.
const FAQ_SECTION_RE = /(?:^|\n)##[ \t]+(?:자주\s*묻는\s*질문|FAQ|Q\s*&\s*A)[^\n]*\n([\s\S]*?)(?=\n##[ \t]|$)/;
const FAQ_QA_RE = /(?:^|\n)###[ \t]+([^\n]+)\n([\s\S]*?)(?=\n###[ \t]|$)/g;

function faqNode(content: string, url: string): Record<string, unknown> | null {
  const section = (content || '').match(FAQ_SECTION_RE);
  if (!section) return null;
  const mainEntity: Record<string, unknown>[] = [];
  FAQ_QA_RE.lastIndex = 0;
  let qa: RegExpExecArray | null;
  while ((qa = FAQ_QA_RE.exec(section[1])) !== null) {
    const q = qa[1].trim();
    const a = qa[2].replace(/\s+/g, ' ').trim();
    if (q && a) {
      mainEntity.push({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } });
    }
  }
  return mainEntity.length ? { '@type': 'FAQPage', '@id': `${url}#faq`, mainEntity } : null;
}

export function blogPostingGraph(post: BlogPostLike, identityPost: BlogPostLike = post, deepView = false): Record<string, unknown> {
  const url = blogReadingCanonical(identityPost, deepView);
  const wordCount = post.content.trim().split(/\s+/).filter(Boolean).length;

  const posting: Record<string, unknown> = {
    '@type': 'BlogPosting',
    headline: post.title,
    description: post.excerpt,
    datePublished: post.created_at,
    dateModified: post.updated_at || post.created_at,
    keywords: post.tags,
    articleSection: categorySection(post.category),
    url,
    mainEntityOfPage: {
      '@type': 'WebPage',
      '@id': url,
    },
    publisher: { '@id': ORG_ID },
    inLanguage: detectLang(`${post.title} ${post.content || post.excerpt || ''}`),
    wordCount,
    image: post.thumbnail_url || OG_DEFAULT_IMAGE,
  };
  const author = blogAuthorNode(post.author);
  if (author) posting.author = author;

  if (post.deep_content?.trim()) {
    posting.articleBody = post.content;
  }

  const seriesId = seriesOf(post.slug);
  if (seriesId) {
    posting.isPartOf = { '@id': `${SITE_URL}/blog/series/${seriesId}#collection` };
  }
  if (post.videos?.length) {
    posting.video = post.videos.map((video) => videoObjectNode(video, post.excerpt));
  }

  const graph: Record<string, unknown>[] = [organizationNode(), posting];
  // Link the review to the paper it discusses so answer engines can connect
  // "what does <paper> propose?" queries to this post as a citable source.
  const ref = extractPrimaryPaperReference(identityPost);
  if (ref?.url) {
    posting.about = { '@id': ref.url };
    posting.citation = { '@id': ref.url };
    graph.push(scholarlyArticleNode(ref as BlogPaperReference & { url: string }));
  }
  graph.push(blogBreadcrumb(post.title, post.slug));
  const faq = faqNode(post.content, url);
  if (faq) graph.push(faq);

  return { '@context': 'https://schema.org', '@graph': graph };
}

/** @graph for a series pillar page (CollectionPage + ordered ItemList). */
export function seriesGraph(
  seriesId: string,
  posts: Pick<BlogPostLike, 'slug' | 'title'>[],
): Record<string, unknown> {
  const series = BLOG_SERIES[seriesId];
  const url = `${SITE_URL}/blog/series/${seriesId}`;
  return {
    '@context': 'https://schema.org',
    '@graph': [
      organizationNode(),
      {
        '@type': 'CollectionPage',
        '@id': `${url}#collection`,
        url,
        name: `${series.title} — Jiphyeonjeon Blog`,
        description: series.description,
        isPartOf: { '@id': `${SITE_URL}/blog#blog` },
        publisher: { '@id': ORG_ID },
        mainEntity: {
          '@type': 'ItemList',
          itemListOrder: 'https://schema.org/ItemListOrderAscending',
          numberOfItems: posts.length,
          itemListElement: posts.map((p, i) => ({
            '@type': 'ListItem',
            position: i + 1,
            name: p.title,
            url: blogCanonical(p.slug),
          })),
        },
      },
      {
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'Home', item: `${SITE_URL}/` },
          { '@type': 'ListItem', position: 2, name: 'Blog', item: `${SITE_URL}/blog` },
          { '@type': 'ListItem', position: 3, name: series.title, item: url },
        ],
      },
    ],
  };
}

/** Search-facing copy for the blog hubs. Mirrors BLOG_TITLE, BLOG_DESCRIPTION,
 *  CATEGORY_TITLES and BLOG_CATEGORIES in routers/seo.py. */
export const BLOG_TITLE = 'AI 논문 리뷰 블로그 | 집현전';
export const BLOG_DESCRIPTION =
  'GraphRAG, GNN, LLM 에이전트 등 AI 논문을 쉬운 읽기와 상세 읽기로 풀어 쓴 한국어 논문 리뷰와 집현전 개발 기록입니다.';
export const CATEGORY_SEO = {
  'paper-review': {
    title: 'AI 논문 리뷰 모음 | 집현전',
    description: 'AI 논문을 한 편씩 읽고 방법, 실험 결과, 한계를 한국어로 정리한 집현전의 논문 리뷰입니다.',
  },
  engineering: {
    title: 'AI 연구 도구 개발 기록 | 집현전',
    description: '논문 검색, 추천, 에이전트 기능을 만들며 남긴 집현전의 개발 기록입니다.',
  },
};

export function blogIndexGraph(
  posts: Pick<BlogPostLike, 'slug' | 'title'>[],
): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@graph': [
      organizationNode(),
      {
        '@type': 'Blog',
        '@id': `${SITE_URL}/blog#blog`,
        url: `${SITE_URL}/blog`,
        name: 'Jiphyeonjeon Blog',
        description: BLOG_DESCRIPTION,
        publisher: { '@id': ORG_ID },
        blogPost: posts.slice(0, 20).map((p) => ({
          '@type': 'BlogPosting',
          headline: p.title,
          url: blogCanonical(p.slug),
        })),
      },
      blogBreadcrumb(),
    ],
  };
}
