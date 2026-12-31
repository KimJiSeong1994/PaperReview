import type { Paper } from '../../types';
import { paperYear } from './conversationBlocks';

export const criteria = [
  ['purpose', '연구 배경·목적', /목표|목적|과제|문제|해결|aim(?:s|ed)?\b|investigat|address|problem|challenge|explore|we study/i],
  ['method', '접근 방법', /제안|방법|도입|모형|기법|we (?:present|introduce|develop|design|propose)|method|approach|framework|algorithm/i],
  ['data', '데이터·실험 환경', /데이터|표본|벤치마크|실험 환경|data[ -]?sets?|corpus|corpora|benchmark|participants|subjects|samples?\b|experiments? on/i],
  ['evaluation', '평가 지표·결과', /성능|정확도|평가|개선|향상|재현율|결과|accuracy|recall|precision|\bF1\b|outperform|improv|result|metric|latency|throughput|\d\s*%/i],
  ['limits', '제약·한계', /제약|한계|제한|어렵|비용|한정|부족|limitation|limited (?:to|by)|constraint|drawback|fail(?:s|ed)?\b|costly|remains? (?:an? |unclear|challenging)/i],
] as const;
export type Criterion = typeof criteria[number][0];

// Extract verbatim sentences. A missing match says nothing about the full paper.
export function findPassage(paper: Paper, key: Criterion) {
  const rule = criteria.find(([id]) => id === key)![2];
  return paper.abstract?.trim().split(/(?<=[.!?。])\s+|\n+/u)
    .find(sentence => rule.test(sentence));
}

const line = (value: unknown) => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
function tex(value: string) {
  const substitutions: Record<string, string> = {
    '\\': '\\textbackslash{}', '~': '\\textasciitilde{}', '^': '\\textasciicircum{}',
  };
  return value.replace(/[\\{}%&#_$~^]/g, c => substitutions[c] ?? '\\' + c);
}

export function bibliography(papers: Paper[], format: 'bib' | 'ris'): string {
  return papers.map((item, i) => {
    const title = line(item.title);
    const authors = (item.authors ?? []).map(line).filter(Boolean);
    const year = paperYear(item.year) ?? '';
    const venue = line(item.journal) || line(item.venue);
    const doi = line(item.doi).replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '');
    const url = [line(item.url), line(item.pdf_url)].find(s => /^https?:\/\//i.test(s)) ?? '';
    if (format === 'ris') {
      const fields = ['TY  - GEN', 'TI  - ' + title, ...authors.map(name => 'AU  - ' + name),
        year && 'PY  - ' + year, venue && 'T2  - ' + venue, doi && 'DO  - ' + doi, url && 'UR  - ' + url, 'ER  - '];
      return fields.filter(Boolean).join('\r\n');
    }
    const fields = Object.entries({ title, author: authors.join(' and '), year, howpublished: venue, doi, url })
      .filter(([, value]) => value)
      .map(([name, value]) => '  ' + name + ' = {' + tex(value) + '}');
    return '@misc{jh' + (year || 'nd') + '_' + (i + 1) + ',\n' + fields.join(',\n') + '\n}';
  }).join(format === 'ris' ? '\r\n\r\n' : '\n\n') + (format === 'ris' ? '\r\n' : '\n');
}

export function downloadReferenceFile(content: string, filename: string) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([content], { type: 'text/plain;charset=utf-8' }));
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 1500);
}
