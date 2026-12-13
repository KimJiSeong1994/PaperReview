import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { BlogVideos } from '../components/BlogPage';
import { blogPostingGraph, type BlogPostLike } from '../seo/structuredData';
import type { BlogPostVideo } from '../utils/blogBootstrap';

// Shared with tests/test_post_videos.py, which checks the SSR renderer and the
// Python BlogPosting builder against the same expected values.
const raw = Object.values(import.meta.glob('./fixtures/postVideos.json', { eager: true, import: 'default', query: '?raw' }))[0] as string;
const fixture = JSON.parse(raw) as {
  excerpt: string;
  videos: BlogPostVideo[];
  html: string;
  video_ld: Record<string, unknown>[];
};

const post: BlogPostLike = {
  slug: 'a-mem-review-2026',
  title: 'A-MEM: Agentic Memory for LLM Agents',
  excerpt: fixture.excerpt,
  content: '## 배경\n\n본문 문단입니다.',
  author: 'Jiphyeonjeon Team',
  tags: ['memory'],
  created_at: '2026-11-20T00:00:00',
};

function posting(p: BlogPostLike) {
  const graph = blogPostingGraph(p)['@graph'] as Record<string, unknown>[];
  return graph.find((node) => node['@type'] === 'BlogPosting')!;
}

describe('BlogVideos', () => {
  it('renders exactly the markup the SSR renderer emits', () => {
    expect(renderToStaticMarkup(<BlogVideos videos={fixture.videos} />)).toBe(fixture.html);
  });

  it('renders nothing for a post without videos', () => {
    expect(renderToStaticMarkup(<BlogVideos />)).toBe('');
    expect(renderToStaticMarkup(<BlogVideos videos={[]} />)).toBe('');
  });
});

describe('blogPostingGraph video', () => {
  it('matches the Python VideoObject nodes, key order included', () => {
    expect(JSON.stringify(posting({ ...post, videos: fixture.videos }).video)).toBe(JSON.stringify(fixture.video_ld));
  });

  it('omits video when the post has none', () => {
    expect(posting(post)).not.toHaveProperty('video');
    expect(posting({ ...post, videos: [] })).not.toHaveProperty('video');
  });

  it.each([[58, 'PT58S'], [180, 'PT3M'], [3600, 'PT1H'], [3661, 'PT1H1M1S'], [0, 'PT0S']])(
    'formats %i seconds as %s',
    (seconds, expected) => {
      const video = { ...fixture.videos[0], duration_s: seconds };
      const [node] = posting({ ...post, videos: [video] }).video as Record<string, unknown>[];
      expect(node.duration).toBe(expected);
    },
  );
});
