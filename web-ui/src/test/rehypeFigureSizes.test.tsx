import { render } from '@testing-library/react';
import ReactMarkdown from 'react-markdown';
import rehypeRaw from 'rehype-raw';
import { expect, it } from 'vitest';
import rehypeFigureSizes from '../utils/rehypeFigureSizes';

const FIGURE = '/api/blog/figures/a.png';

function images(markdown: string) {
  const { container } = render(
    <ReactMarkdown rehypePlugins={[rehypeRaw, [rehypeFigureSizes, { [FIGURE]: [800, 600] }]]}>
      {markdown}
    </ReactMarkdown>,
  );
  return [...container.querySelectorAll('img')].map((img) => [img.getAttribute('width'), img.getAttribute('height')]);
}

it('reserves space for known figures, linked or raw', () => {
  expect(images(`![a](${FIGURE})\n\n[![a](${FIGURE})](${FIGURE})\n\n<figure><img src="${FIGURE}"></figure>`))
    .toEqual([['800', '600'], ['800', '600'], ['800', '600']]);
});

it('leaves unknown images and author-sized images alone', () => {
  expect(images(`![b](https://example.com/b.png)\n\n<img src="${FIGURE}" width="300">`))
    .toEqual([[null, null], ['300', null]]);
});
