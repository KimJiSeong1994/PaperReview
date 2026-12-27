import type { Paper } from '../../types';

// Compact an existing run of "**Paper title [n]**\nExplanation" paragraphs.
// Every excerpt and number comes from this answer. Never guess a reference
// from the subject, author, a similar title, or a different search.
export function paperOverview(text: string, papers: Paper[]) {
  if (!text || text.includes('```')) return null;
  const paragraphs = text.split(/\n\s*\n/);
  const rows: { rank: number; excerpt: string }[] = [];
  let first = -1;
  for (const [index, paragraph] of paragraphs.entries()) {
    const match = /^\*\*([^\n]+) \[(\d{1,2})\]\*\*\n([^\n]+)$/u.exec(paragraph);
    if (!match && first < 0) continue;
    if (!match) break;
    const rank = Number(match[2]);
    if (!papers[rank - 1] || papers[rank - 1].title.trim() !== match[1].trim()) return null;
    const excerpt = match[3].split(/(?<=[.!?。])\s+/)[0];
    if (!excerpt || excerpt.length > 180 || /[*#[`]/.test(excerpt)) return null;
    if (first < 0) first = index;
    rows.push({ rank, excerpt });
  }
  if (rows.length < 3) return null;
  return {
    first: paragraphs.slice(0, first).join('\n\n'),
    rows,
    original: paragraphs.slice(first, first + rows.length).join('\n\n'),
    rest: paragraphs.slice(first + rows.length).join('\n\n'),
  };
}
