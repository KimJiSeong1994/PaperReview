import { describe, expect, it, vi } from 'vitest';
import { blogOrigin, trackConversationStart } from './events';
import { trackEvent } from './ga4';

vi.mock('./ga4', () => ({ trackEvent: vi.fn() }));

describe('blog attribution', () => {
  it('forwards only the public origin and source', () => {
    trackConversationStart(blogOrigin('gqa', 'deep')!);
    expect(trackEvent).toHaveBeenCalledExactlyOnceWith('conversation_start', {
      source: 'blog_cta', blog_slug: 'gqa', reading_mode: 'deep',
    });
  });

  it('drops private paths, raw queries, and unknown reading modes', () => {
    expect(blogOrigin('/admin/1', 'easy')).toBeUndefined();
    expect(blogOrigin('gqa?q=private', 'easy')).toBeUndefined();
    expect(blogOrigin('gqa', 'private')).toBeUndefined();
  });
});
