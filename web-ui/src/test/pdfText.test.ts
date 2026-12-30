import type { PDFDocumentProxy } from 'pdfjs-dist';
import { describe, expect, it } from 'vitest';
import { documentTitle, extractPageTexts } from '../utils/pdfText';

const item = (str: string, x: number, y: number, width = str.length * 5) => ({ str, width, transform: [10, 0, 0, 10, x, y] });
const pdf = (...pages: ReturnType<typeof item>[][]) => ({
  numPages: pages.length,
  getPage: async (n: number) => ({ getTextContent: async () => ({ items: pages[n - 1] }) }),
}) as unknown as Pick<PDFDocumentProxy, 'numPages' | 'getPage'>;

describe('extractPageTexts', () => {
  it('rebuilds spaces and line breaks from positions', async () => {
    expect(await extractPageTexts(pdf([item('Deep', 0, 100), item('learn', 30, 100), item('ing', 55, 100), item('Next', 0, 80)])))
      .toEqual(['Deep learning\nNext']);
  });

  it('keeps empty pages so page numbers still match the PDF', async () => {
    expect(await extractPageTexts(pdf([item('a', 0, 0)], [], [item('c', 0, 0)]))).toEqual(['a', '', 'c']);
  });

  it('cuts an oversized page and stops before the page that passes the total', async () => {
    const page = [item('x'.repeat(30), 0, 0)];
    expect((await extractPageTexts(pdf(page, page, page), { maxPageChars: 20, maxTotalChars: 45 })).map(text => text.length))
      .toEqual([20, 20]);
    expect(await extractPageTexts(pdf(page, page, page), { maxPages: 1 })).toHaveLength(1);
  });
});

describe('documentTitle', () => {
  it.each([
    ['Attention Is All You Need', 'x.pdf', 'Attention Is All You Need'],
    ['Microsoft Word - 최종.docx', '학위논문.PDF', '학위논문'],
    ['untitled', 'draft v2.pdf', 'draft v2'],
    ['제목 없음', '원고.pdf', '원고'],
    ['paper.tex', 'mine.pdf', 'mine'],
    [undefined, '.pdf', 'PDF'],
    ['a'.repeat(299) + '😀', 'x.pdf', 'a'.repeat(299)],
    ['A\u0000 title\n here', 'x.pdf', 'A title here'],
  ])('%s / %s → %s', (metadata, file, expected) => expect(documentTitle(metadata, file)).toBe(expected));
});
