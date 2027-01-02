import type { PDFDocumentProxy } from 'pdfjs-dist';

// routers/documents.py checks the same limits. 200k Hangul characters are about
// 600 KB, inside the proxy's 1 MB request limit.
const MAX_PAGES = 999;
const MAX_PAGE_CHARS = 20_000; // one real paper hid 108k characters behind a figure
const MAX_TOTAL_CHARS = 200_000;
const MIN_TEXT_CHARS = 200;

/** Page texts, with line breaks and word spaces rebuilt from item positions. */
export async function extractPageTexts(
  pdfDoc: Pick<PDFDocumentProxy, 'numPages' | 'getPage'>,
  { maxPages = MAX_PAGES, maxPageChars = Infinity, maxTotalChars = Infinity } = {},
): Promise<string[]> {
  const pages: string[] = [];
  let total = 0;
  for (let i = 1; i <= Math.min(pdfDoc.numPages, maxPages); i++) {
    const page = await pdfDoc.getPage(i);
    const { items } = await page.getTextContent();
    let text = '';
    let lastY: number | null = null;
    let lastRight = 0;
    for (const item of items) {
      if (!('str' in item) || !item.str) continue;
      const [, , , , tx, ty] = item.transform;
      const fontSize = Math.abs(item.transform[0]) || 12;
      if (lastY !== null) {
        if (Math.abs(ty - lastY) > fontSize * 0.5) {
          text += '\n';
          lastRight = 0;
        } else if (tx - lastRight > fontSize * 0.3) {
          text += ' ';
        }
      }
      text += item.str;
      lastY = ty;
      lastRight = tx + (item.width || item.str.length * fontSize * 0.5);
      if (text.length >= maxPageChars) break;
    }
    text = text.slice(0, maxPageChars);
    if (total + text.length > maxTotalChars) break;
    total += text.length;
    pages.push(text);
  }
  return pages;
}

// Control characters and lone surrogates cannot be stored as text.
// eslint-disable-next-line no-control-regex
const UNSTORABLE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f]|\p{Surrogate}/gu;
// What a converter writes when the author set no title.
const NOT_A_TITLE = /^(?:untitled|제목\s*없음|microsoft word\b.*|.*\.(?:docx?|hwpx?|tex|dvi|pdf|indd|rtf))$/i;

export function documentTitle(metadataTitle: unknown, fileName: string): string {
  const clean = (value: string) => value.replace(UNSTORABLE, '').replace(/\s+/g, ' ').trim()
    .slice(0, 300).replace(UNSTORABLE, ''); // the cut can split an emoji
  const title = typeof metadataTitle === 'string' ? clean(metadataTitle) : '';
  return title.length > 3 && !NOT_A_TITLE.test(title) ? title : clean(fileName.replace(/\.pdf$/i, '')) || 'PDF';
}

/** A failure whose message is for the reader; callers that load this module lazily check the name. */
export class PdfTextError extends Error {
  name = 'PdfTextError';
}

export interface LocalPdfText {
  title: string;
  /** Text of the pages read, from the first; fewer than page_count when the PDF is too long. */
  pages: string[];
  page_count: number;
}

// Korean PDFs may name a predefined character map instead of embedding one.
const CMAPS = import.meta.glob<string>(
  ['../../node_modules/pdfjs-dist/cmaps/KSC*.bcmap', '../../node_modules/pdfjs-dist/cmaps/UniKS*.bcmap',
    '../../node_modules/pdfjs-dist/cmaps/Adobe-Korea1*.bcmap'],
  { eager: true, query: '?url', import: 'default' },
);

class KoreanCMapFactory {
  async fetch({ name }: { name: string }) {
    const url = CMAPS[`../../node_modules/pdfjs-dist/cmaps/${name}.bcmap`];
    if (!url) throw new Error(`CMap not bundled: ${name}`);
    const response = await fetch(url);
    if (!response.ok) throw new Error(`CMap ${name}: HTTP ${response.status}`);
    return { cMapData: new Uint8Array(await response.arrayBuffer()), isCompressed: true };
  }
}

/** Reads a PDF's text in this browser. Nothing is sent; pdf.js and its worker load on first use. */
export async function readLocalPdf(file: File): Promise<LocalPdfText> {
  const [pdfjs, { default: PdfWorker }, data] = await Promise.all([
    import('pdfjs-dist'),
    import('pdfjs-dist/build/pdf.worker.min.mjs?worker'),
    file.arrayBuffer(),
  ]);
  const port = new PdfWorker();
  const worker = new pdfjs.PDFWorker({ port: port as unknown as null }); // pdf.js types the option as null only
  const task = pdfjs.getDocument({
    data, worker, isEvalSupported: false, useWorkerFetch: false, CMapReaderFactory: KoreanCMapFactory,
  });
  try {
    const doc = await task.promise;
    const pages = (await extractPageTexts(doc, { maxPageChars: MAX_PAGE_CHARS, maxTotalChars: MAX_TOTAL_CHARS }))
      .map(page => page.replace(UNSTORABLE, ''));
    if (pages.join('').replace(/\s/g, '').length < MIN_TEXT_CHARS) {
      throw new PdfTextError('글자를 거의 찾지 못했어요. 스캔한 PDF로는 아직 질문할 수 없어요.');
    }
    const { info } = await doc.getMetadata().catch(() => ({ info: {} }));
    return { title: documentTitle((info as { Title?: unknown }).Title, file.name), pages, page_count: doc.numPages };
  } catch (error) {
    if (error instanceof PdfTextError) throw error;
    throw new PdfTextError((error as Error)?.name === 'PasswordException'
      ? '암호가 걸린 PDF예요. 암호를 푼 파일로 다시 열어 주세요.'
      : 'PDF 본문을 읽지 못했어요. 다른 PDF로 시도해 주세요.', { cause: error });
  } finally {
    await task.destroy().catch(() => {});
    port.terminate();
  }
}

const TEXT_PAGE_CHARS = 4_000;

/** Splits a text file into pages at line ends. A longer single line is cut at a space, or hard when it has none. */
export function splitTextPages(text: string): string[] {
  const pages: string[] = [];
  for (const line of text.split('\n')) {
    // The u flag keeps a cut from splitting a surrogate pair.
    for (const part of line.match(/.{1,3999}(?:\s|$)|.{1,4000}/gsu) ?? ['']) {
      const last = pages.length - 1;
      if (last >= 0 && pages[last].length + 1 + part.length <= TEXT_PAGE_CHARS) pages[last] += '\n' + part;
      else pages.push(part);
    }
  }
  return pages;
}

/** Reads a .md, .tex or .txt manuscript in this browser. Older Korean files may be EUC-KR. */
export async function readLocalText(file: File): Promise<LocalPdfText> {
  const data = new Uint8Array(await file.arrayBuffer());
  let text = '';
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(data);
  } catch {
    try {
      text = new TextDecoder('euc-kr', { fatal: true }).decode(data);
    } catch (error) {
      throw new PdfTextError('파일의 글자를 읽지 못했습니다. UTF-8로 저장한 뒤 다시 올려 주세요.', { cause: error });
    }
  }
  const pages = splitTextPages(text.replace(/\r\n?/g, '\n').replace(UNSTORABLE, ''));
  if (pages.join('').length > MAX_TOTAL_CHARS) {
    throw new PdfTextError('원고가 200,000자를 넘어 보관할 수 없습니다. 부록을 덜어낸 파일로 다시 올려 주세요.');
  }
  if (pages.join('').replace(/\s/g, '').length < MIN_TEXT_CHARS) {
    throw new PdfTextError('원고에서 공백을 뺀 글자가 200자보다 적습니다. 본문이 든 파일인지 확인하세요.');
  }
  return { title: documentTitle(undefined, file.name), pages, page_count: pages.length };
}
