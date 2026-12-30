import type { Element, Root } from 'hast';
import type { Plugin } from 'unified';

/** Pixel dimensions by figure URL, derived by the blog API from the files. */
export type FigureSizes = Record<string, [number, number]>;

/**
 * Put known dimensions on article figures so the browser reserves their space
 * before they load. Mirrors ``_size_figures`` in routers/seo.py: an author's
 * own width or height wins.
 */
const rehypeFigureSizes: Plugin<[FigureSizes?], Root> = (sizes = {}) => (tree) => {
  const visit = (node: Root | Element) => {
    for (const child of node.children) {
      if (child.type !== 'element') continue;
      const { tagName, properties } = child;
      if (tagName === 'img' && properties.width === undefined && properties.height === undefined) {
        const src = String(properties.src);
        if (Object.hasOwn(sizes, src)) [properties.width, properties.height] = sizes[src];
      }
      visit(child);
    }
  };
  visit(tree);
};

export default rehypeFigureSizes;
