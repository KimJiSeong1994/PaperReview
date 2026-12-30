import type { Paper } from '../../types';
import { authorList, paperYear } from './conversationBlocks';

export interface SourceReportProps {
  papers: Paper[];
  cited: number[];
  partial: boolean;
}

function publicLink(paper: Paper) {
  for (const candidate of [paper.url, paper.pdf_url]) {
    if (candidate && /^https?:\/\//i.test(candidate)) return candidate;
  }
  return paper.doi ? 'https://doi.org/' + encodeURI(paper.doi) : null;
}

// Create a local, script-free bibliography. Public sharing is a separate,
// explicit action in My Page. Do not export prompts, drafts or notes.
export function exportSources({ papers, cited, partial }: SourceReportProps) {
  const doc = document.implementation.createHTMLDocument('집현전 · 답변 근거');
  doc.documentElement.lang = 'ko';
  const charset = doc.createElement('meta');
  charset.setAttribute('charset', 'utf-8');
  doc.head.prepend(charset);
  const viewport = doc.createElement('meta');
  viewport.name = 'viewport';
  viewport.content = 'width=device-width, initial-scale=1';
  doc.head.append(viewport);
  const css = doc.createElement('style');
  css.textContent = 'body{font:16px/1.7 system-ui;color:#192137;max-width:760px;margin:5vh auto;padding:0 20px;overflow-wrap:anywhere}article{border-top:1px solid #d7dfeb;padding:12px 0}a{color:#076f69}p{color:#475368}';
  doc.head.append(css);
  const heading = doc.createElement('h1');
  heading.textContent = '집현전 · 답변 근거';
  const text = doc.createElement('p');
  text.textContent = `검색 결과 ${papers.length}편 중 답변에 인용된 ${cited.length}편${partial ? ' · 일부 결과만 수집됨' : ''}`;
  doc.body.append(heading, text);
  for (const rank of cited) {
    const paper = papers[rank - 1];
    if (!paper) continue;
    const article = doc.createElement('article');
    const title = doc.createElement('strong');
    title.textContent = `${rank}번 · ${paper.title}`;
    const metadata = doc.createElement('p');
    metadata.textContent = [authorList(paper.authors), paperYear(paper.year), paper.venue || paper.journal].filter(Boolean).join(' · ');
    article.append(title, metadata);
    const url = publicLink(paper);
    if (url) {
      const a = doc.createElement('a');
      a.href = url;
      a.textContent = '원문 보기 ↗';
      a.rel = 'noopener noreferrer';
      article.append(a);
    }
    doc.body.append(article);
  }
  return '<!doctype html>\n' + doc.documentElement.outerHTML;
}
