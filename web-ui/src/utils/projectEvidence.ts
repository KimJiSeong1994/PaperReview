import { plainMarkdown } from './plainMarkdown';

export type EvidenceRef = { kind: 'bookmark' | 'review' | 'document'; id: string };
const controls = [
  ['dataset', '데이터셋'], ['split', '데이터 분할'], ['model', '모델'],
  ['budget', '예산'], ['protocol', '평가 절차'],
] as const;
export type Passage = {
  key: string;
  text: string;
  type: 'abstract' | 'document' | 'review' | 'verbatim' | 'table_cell';
  page?: number;
  section?: string;
  paper_id?: string;
  paper_title?: string;
  claim_id?: string;
  table?: string;
  row?: string;
  column?: string;
  value?: string;
  conditions?: Partial<Record<typeof controls[number][0], string>>;
  verification_status?: string;
};
export type EvidenceCard = EvidenceRef & { key: string; note: string; title: string; passage: Passage | null };

const unavailable = '자료 변경·삭제 또는 보관 만료';
const unknown = new Set([
  '', 'unknown', 'na', 'none', 'null', 'unspecified', 'notreported', 'notavailable', 'notapplicable',
  'notspecified', 'notprovided', 'tbd', 'missing', 'nr', '미상', '미확인', '불명', '미제공', '미기재',
  '미보고', '알수없음', '모름', '없음', '해당없음',
]);
function known(value?: string) {
  return !!value && !unknown.has(value.toLowerCase().replace(/[^\p{L}\p{N}]/gu, ''));
}

function current(card: EvidenceCard) {
  return card.key && card.passage?.key === card.key ? card.passage : null;
}

function verifiedCell(card: EvidenceCard, passage: Passage) {
  return card.kind === 'review' && !!card.id && passage.type === 'table_cell'
    && passage.verification_status === 'verified'
    && [passage.paper_id, passage.table, passage.value].every(known)
    // Null is also a real question category in MultiHop-RAG.
    && [passage.row, passage.column].every(field => field === 'Null' || known(field))
    && passage.text === [passage.row, passage.column, passage.value].join(' | ');
}

// Match the units supported by the source table parser. Inconsistent or unlabelled units never qualify.
const unitAliases: Record<string, string> = { 초: 's', 밀리초: 'ms', token: 'tokens' };
function scalar(passage: Passage) {
  const cell = /^([+-]?\d{1,15})(?:\.(\d{1,12}))?\s*(%p|%|ms\/query|ms|s|GB|MB|tokens?)?$/.exec(passage.value ?? '');
  if (!cell) return null;
  const headers = [...(passage.column ?? '').matchAll(/[[(]\s*(%p|%|ms\/query|ms|s|GB|MB|tokens?|초|밀리초)\s*[\])]/g)];
  const headerUnit = headers[0]?.[1];
  const unit = cell[3] ?? headerUnit;
  if (!unit || headers.length > 1 || (headerUnit && (unitAliases[headerUnit] ?? headerUnit) !== (unitAliases[unit] ?? unit))) return null;
  // Fixed-point subtraction avoids floating-point rounding, even for very close measurements.
  const amount = BigInt(cell[1] + (cell[2] ?? '').padEnd(12, '0'));
  return { amount, unit: unitAliases[unit] ?? unit };
}

interface Result { status: 'hold' | 'conditional' | 'baseline'; text: string }

export function compareEvidence(base: EvidenceCard, other: EvidenceCard): Result {
  const hold = (reason: string): Result => ({ status: 'hold', text: '비교 보류 · ' + reason });
  const a = current(base);
  const b = current(other);
  if (!a || !b) return hold(unavailable);
  if (!verifiedCell(base, a) || !verifiedCell(other, b)) return hold('원문 표의 행·열 대조 필요');
  if (base.id !== other.id || a.paper_id !== b.paper_id || a.table !== b.table || a.page !== b.page) {
    return hold('서로 다른 리뷰·논문 또는 표');
  }
  if (a.column !== b.column) return hold('평가 지표 불일치');
  if (a.row?.trim() === b.row?.trim() || base.key === other.key) return hold('같은 행 또는 같은 근거');
  const missing: string[] = [];
  const conflicts: string[] = [];
  for (const [key, label] of controls) {
    const left = a.conditions?.[key];
    const right = b.conditions?.[key];
    if (!known(left) || !known(right)) missing.push(label);
    else if (left !== right) conflicts.push(label);
  }
  // Keep row-specific model scales from contradicting a shared condition (e.g. 8B vs 70B).
  const scales = (row?: string): string[] => row?.toUpperCase().match(/(?<![\d.])\d+(?:\.\d+)?[BM](?!\w)/g) ?? [];
  const leftScales = scales(a.row);
  const rightScales = scales(b.row);
  const declared = scales(a.conditions?.model);
  if ((leftScales.join() !== rightScales.join()
      || (declared.length && leftScales.some(scale => !declared.includes(scale))))
    && !conflicts.includes('모델')) conflicts.push('모델 크기');
  if (missing.length || conflicts.length) return hold([
    missing.length && missing.join(', ') + ' 미확인',
    conflicts.length && conflicts.join(', ') + ' 불일치',
  ].filter(Boolean).join(' · '));
  const left = scalar(a);
  const right = scalar(b);
  if (!left || !right) return hold('단일 수치와 명시된 단위 확인 필요');
  if (left.unit !== right.unit) return hold('단위 불일치');
  const delta = right.amount - left.amount;
  const digits = (delta < 0n ? -delta : delta).toString().padStart(13, '0');
  const fraction = digits.slice(-12).replace(/0+$/, '');
  const value = (delta > 0n ? '+' : delta < 0n ? '-' : '') + digits.slice(0, -12) + (fraction ? '.' + fraction : '');
  return { status: 'conditional', text: '조건부 차이 ' + value + (left.unit === '%' ? '%p' : left.unit) };
}

function provenance(card: EvidenceCard, p: Passage | null) {
  if (!p) return unavailable;
  if (verifiedCell(card, p)) return '원문 표의 행·열 대조';
  if (p.type === 'abstract') return '초록 발췌';
  if (p.type === 'document') return '내 PDF 발췌';
  if (p.type === 'verbatim' && p.verification_status === 'verified') return '원문 문장 일치';
  if (p.verification_status === 'contradicted') return '리뷰 주장 · 반박';
  if (p.verification_status === 'partially_verified') return '리뷰 주장 · 부분 확인';
  return '리뷰 주장 · 원문 확인 필요';
}

export function evidenceColumn(card: EvidenceCard, base: EvidenceCard | null, includeNotes: boolean) {
  const p = current(card);
  const location = [p?.page && p.page + '쪽', p?.section, p?.table !== p?.section && p?.table].filter(Boolean).join(' · ');
  const result: Result = !base ? { status: 'baseline', text: '비교 기준' } : compareEvidence(base, card);
  const fields: [string, string][] = [
    ['출처', provenance(card, p)],
    ['위치', location || '위치 미확인'],
    ['근거 문장', p?.text || '현재 원문을 열 수 없습니다.'],
    ['행', p?.row || '—'], ['지표', p?.column || '—'], ['보고값', p?.value || '—'],
  ];
  for (const [key, label] of controls) {
    const entry = p?.conditions?.[key];
    fields.push([label, entry && known(entry) ? entry : '미확인']);
  }
  if (includeNotes) fields.push(['내 메모', card.note || '—']);
  return { title: p?.paper_title || card.title || '제목 미확인', result, fields };
}

function csvCell(value: string) {
  // Quoting protects delimiters but spreadsheets may still execute formula prefixes.
  const escaped = value.replace(/"/g, '""');
  return '"' + (/^[\s\p{Cf}]*[=+@\-＝＋＠－]/u.test(escaped) ? "'" : '') + escaped + '"';
}

export function exportEvidence(cards: EvidenceCard[], format: 'csv' | 'md', includeNotes: boolean): string {
  if (!cards.length) return '';
  const columns = cards.map((card, index) => evidenceColumn(card, index ? cards[0] : null, includeNotes));
  const rows = [
    ['자료명', ...columns[0].fields.map(([label]) => label), '첫 자료 대비'],
    ...columns.map(({ title, fields, result }) => [title, ...fields.map(([, value]) => value), result.text]),
  ];
  if (format === 'csv') return rows.map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
  const blocks = columns.map(({ title, fields, result }, index) => [
    '## ' + (index + 1) + '. ' + plainMarkdown(title),
    '', ...fields.map(([label, value]) => '- ' + label + ' · ' + plainMarkdown(value)),
    '- 첫 자료 대비 · ' + plainMarkdown(result.text),
  ].join('\n'));
  return '# 연구 근거 비교\n\n' + blocks.join('\n\n') + '\n';
}
