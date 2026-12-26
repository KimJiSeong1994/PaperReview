import { useCallback, useEffect, useState } from 'react';
import type { MouseEvent as ReactMouseEvent } from 'react';
import { BODY_TOC_HEADINGS, chooseActiveId } from './blogToc';

/** Scroll-spy line, in px from the viewport top. Also the sticky offset. */
const SPY_OFFSET = 80;

/**
 * H2s that are structural, not sections a reader would navigate to. Posts are
 * written in both Korean and English, and the same section carries either
 * label — skipping only one variant would list the summary on the 12 posts
 * that open with 핵심 요약 and omit it on the 50 that open with Executive
 * Summary.
 */
const SKIP_HEADINGS = new Set([
  'Executive Summary',
  '핵심 요약',
  'References',
  '참고문헌',
  ...BODY_TOC_HEADINGS,
]);

interface TocItem {
  heading: HTMLHeadingElement;
  id: string;
  text: string;
  /** 2 or 3 — drives the indent, and nothing else. */
  level: number;
}

const EMPTY_ITEMS: TocItem[] = [];

interface TableOfContentsProps {
  /** Re-extracts when the reader moves to another post or report. */
  postKey: string;
  /** Where the rendered markdown lives. */
  containerSelector?: string;
  /** 2 collects h2 only (the blog is flat); 3 adds h3 (reports nest 1.1 under 1). */
  depth?: 2 | 3;
  /**
   * Selector for the element that scrolls, when it is not the window. The blog
   * scrolls the page; the report scrolls inside a div, which changes both what
   * the observer watches and what offsets are measured against. A selector
   * rather than a ref, because a ref is still null on the first render and the
   * effect that needs this runs after mount, when the query just works.
   */
  scrollRootSelector?: string;
  /** Class stem, so the two surfaces can look different without forking logic. */
  classPrefix?: string;
}

/**
 * Sticky section index, built from the rendered markdown rather than the source
 * (rehype-slug has already assigned the ids we link to). `postKey` re-extracts
 * when the reader moves to another post or report.
 */
function BlogTableOfContents({
  postKey,
  containerSelector = '.blog-detail-content',
  depth = 2,
  scrollRootSelector,
  classPrefix = 'blog-toc',
}: TableOfContentsProps) {
  const [itemState, setItemState] = useState<{ postKey: string; items: TocItem[] }>({
    postKey: '',
    items: [],
  });
  const [activeState, setActiveState] = useState<{ postKey: string; id: string | null }>({
    postKey: '',
    id: null,
  });
  const items = itemState.postKey === postKey ? itemState.items : EMPTY_ITEMS;
  const activeId = activeState.postKey === postKey ? activeState.id : null;

  // Inside a scroll container the line sits just below its top edge; on the page
  // it clears the sticky header.
  const spyOffset = scrollRootSelector ? 8 : SPY_OFFSET;
  const findScroller = useCallback(
    () => (scrollRootSelector ? document.querySelector<HTMLElement>(scrollRootSelector) : null),
    [scrollRootSelector],
  );

  // The markdown renderer owns these DOM nodes. Reconnect the scroll spy
  // if it replaces headings while the same post stays open.
  useEffect(() => {
    const container = document.querySelector(containerSelector);
    if (!container) return;
    const selector = depth >= 3 ? 'h2, h3' : 'h2';
    const readHeadings = () => {
      const items = Array.from(container.querySelectorAll<HTMLHeadingElement>(selector))
        .filter(heading => heading.id && !SKIP_HEADINGS.has(heading.textContent?.trim() ?? ''))
        .map(heading => ({
          heading,
          id: heading.id,
          text: heading.textContent?.trim() ?? '',
          level: heading.tagName === 'H3' ? 3 : 2,
        }));
      setItemState(prev => prev.postKey === postKey && prev.items.length === items.length
        && items.every((item, i) => item.heading === prev.items[i].heading
          && item.id === prev.items[i].id && item.text === prev.items[i].text)
        ? prev : { postKey, items });
    };
    readHeadings();
    const observer = new MutationObserver(readHeadings);
    observer.observe(container, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['id'] });
    return () => observer.disconnect();
  }, [postKey, containerSelector, depth]);

  useEffect(() => {
    const headings = items.map(item => item.heading);
    if (headings.length === 0) return undefined;

    const scroller = findScroller();

    // Positions are measured against whatever is scrolling: the viewport for the
    // page, the container's own top edge for a panel.
    const topsRelativeToScroller = () => {
      const origin = scroller ? scroller.getBoundingClientRect().top : 0;
      return headings.map((heading) => ({
        id: heading.id,
        top: heading.getBoundingClientRect().top - origin,
      }));
    };

    // Only ever replace: scrolling above the first heading should leave the
    // index highlighted where the reader last was, not blank.
    const update = () => {
      const next = chooseActiveId(topsRelativeToScroller(), spyOffset);
      if (next) setActiveState(prev => prev.postKey === postKey && prev.id === next ? prev : { postKey, id: next });
    };

    if (scroller) {
      /**
       * A scroll listener rather than an IntersectionObserver, because the
       * observer does not fire for elements inside this panel — measured in
       * production: zero callbacks for a connected heading whose ancestor is
       * the scroller, with `root` set to the scroller or to the viewport, with
       * and without a rootMargin, while a plain div on the same page fired
       * normally. The scroll event always fires, and the position maths is
       * unchanged. Coalesced to one read per frame: `update` measures every
       * heading, and a long report has dozens.
       */
      let frame = 0;
      const onScroll = () => {
        if (frame) return;
        frame = requestAnimationFrame(() => { frame = 0; update(); });
      };
      update();
      scroller.addEventListener('scroll', onScroll, { passive: true });
      return () => {
        scroller.removeEventListener('scroll', onScroll);
        if (frame) cancelAnimationFrame(frame);
      };
    }

    // The page-scrolling blog keeps the observer, which works there and is
    // cheaper than measuring on every scroll.
    const observer = new IntersectionObserver(
      update,
      { root: null, rootMargin: `-${spyOffset}px 0px 0px 0px` },
    );
    headings.forEach((heading) => observer.observe(heading));
    return () => observer.disconnect();
  }, [postKey, items, spyOffset, findScroller]);

  if (items.length === 0) return null;

  /**
   * Inside a container, assign `scrollTop` directly. Neither the native hash
   * jump nor `scrollIntoView({behavior:'smooth'})` can be relied on to move an
   * `overflow-y` element — verified elsewhere in this codebase — and a hash
   * would also write to a URL that carries state of its own. The page-scrolling
   * blog keeps the native behaviour it has always had.
   */
  const handleClick = (event: ReactMouseEvent<HTMLAnchorElement>, id: string) => {
    const scroller = findScroller();
    if (!scroller) return;
    event.preventDefault();
    const heading = document.getElementById(id);
    if (!heading) return;
    const delta = heading.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    scroller.scrollTop += delta - spyOffset;
    setActiveState({ postKey, id });
  };

  return (
    <nav className={classPrefix} aria-label="목차">
      <div className={`${classPrefix}-label`}>목차</div>
      <ul className={`${classPrefix}-list`}>
        {items.map((item) => (
          <li key={item.id}>
            <a
              className={`${classPrefix}-link${item.id === activeId ? ' is-active' : ''}`}
              href={`#${item.id}`}
              data-level={item.level}
              onClick={(event) => handleClick(event, item.id)}
              aria-current={item.id === activeId ? 'location' : undefined}
            >
              {item.text}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}

export default BlogTableOfContents;
