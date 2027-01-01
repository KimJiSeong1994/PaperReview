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

export function verifiedCell(card: EvidenceCard, passage: Passage) {
  return card.kind === 'review' && !!card.id && passage.type === 'table_cell'
    && passage.verification_status === 'verified'
    && [passage.paper_id, passage.table, passage.value].every(known)
    // Null is also a real question category in MultiHop-RAG.
    && [passage.row, passage.column].every(field => field === 'Null' || known(field))
    && passage.text === [passage.row, passage.column, passage.value].join(' | ');
}

export const measurementUnits = ['%', '%p', 'ms/query', 'ms', 's', 'GB', 'MB', 'tokens'] as const;
export type MeasurementUnit = typeof measurementUnits[number];
const unitAliases: Record<string, MeasurementUnit> = { 초: 's', 밀리초: 'ms', token: 'tokens' };

export const decimalScale = 10n ** 12n;
export function parseAmount(raw: string): bigint | null {
  const match = /^([+-]?[0-9]{1,15})(?:\.([0-9]{1,12}))?$/.exec(raw);
  return match ? BigInt(match[1] + (match[2] ?? '').padEnd(12, '0')) : null;
}

export function displayAmount(amount: bigint, signed = false): string {
  const digits = (amount < 0n ? -amount : amount).toString().padStart(13, '0');
  const fraction = digits.slice(-12).replace(/0+$/, '');
  const sign = amount < 0n ? '-' : signed && amount > 0n ? '+' : '';
  return sign + digits.slice(0, -12) + (fraction ? '.' + fraction : '');
}

// Round only display values. Tests against targets always use exact sums and the full divisor.
export function rounded(numerator: bigint, denominator: bigint) {
  const magnitude = numerator < 0n ? -numerator : numerator;
  const integer = (magnitude + denominator / 2n) / denominator;
  return numerator < 0n ? -integer : integer;
}

export function relativeChange(delta: bigint, baseline: bigint, unit: MeasurementUnit | 'score' | ''): string | null {
  if (baseline <= 0n || !unit || unit === '%p' || unit === 'score') return null;
  const hundredths = rounded(delta * 10000n, baseline);
  if (delta !== 0n && hundredths === 0n) return (delta < 0n ? '-' : '+') + '0.01% 미만';
  return displayAmount(hundredths * (decimalScale / 100n), true) + '%';
}

function normalizeUnit(raw: string) {
  return measurementUnits.find(u => u === raw) ?? unitAliases[raw];
}

// Match the source table parser. Inconsistent or unlabelled units never qualify.
function scalar(passage: Passage) {
  const cell = /^([+-]?[0-9]{1,15}(?:\.[0-9]{1,12})?)\s*(%p|%|ms\/query|ms|s|GB|MB|tokens?)?$/.exec(passage.value ?? '');
  if (!cell) return null;
  const headers = [...(passage.column ?? '').matchAll(/[[(]\s*(%p|%|ms\/query|ms|s|GB|MB|tokens?|초|밀리초)\s*[\])]/g)];
  const headerUnit = headers[0]?.[1];
  const raw = cell[2] ?? headerUnit;
  if (!raw || headers.length > 1 || (headerUnit && normalizeUnit(headerUnit) !== normalizeUnit(raw))) return null;
  const unit = normalizeUnit(raw);
  const amount = parseAmount(cell[1]);
  if (amount == null || !unit || (amount < 0n && unit !== '%p') || (unit === '%' && amount > 100n * decimalScale)) return null;
  return { amount, unit, display: cell[1] + unit };
}

export type ControlRow = {
  key: string; label: string; left: string; right: string; status: 'match' | 'missing' | 'mismatch';
};
function control(key: string, label: string, left?: string, right?: string): ControlRow {
  const display = (value?: string) => {
    if (!value) return '—';
    if (key === 'unit' || (key === 'metric' && value === 'Null')) return value;
    return known(value) ? value : '—';
  };
  const a = display(left);
  const b = display(right);
  return { key, label, left: a, right: b, status: a === '—' || b === '—' ? 'missing' : a === b ? 'match' : 'mismatch' };
}

function conditions(a: Passage | null, b: Passage | null) {
  const rows = controls.map(([key, label]) => control(key, label, a?.conditions?.[key], b?.conditions?.[key]));
  // A shared condition cannot override incompatible sizes embedded in row labels.
  const scales = (raw?: string): string[] => raw?.toUpperCase().match(/(?<![\d.])\d+(?:\.\d+)?[BM](?!\w)/g) ?? [];
  const left = scales(a?.row);
  const right = scales(b?.row);
  const declared = scales(a?.conditions?.model);
  if (a && b && !rows.some(row => row.key === 'model' && row.status === 'mismatch')) {
    if (left.join() !== right.join()) {
      rows.push({ key: 'scale', label: '모델 크기', left: left.join(', ') || '—', right: right.join(', ') || '—', status: 'mismatch' });
    } else if (declared.length && left.some(scale => !declared.includes(scale))) {
      rows.push({ key: 'scale', label: '모델 크기', left: '조건 ' + declared.join(', '),
        right: '행 ' + left.join(', '), status: 'mismatch' });
    }
  }
  return rows;
}

/** Single gate for the evidence table, downloads, drilldown and experiment targets. */
export function inspectPair(base: EvidenceCard, other: EvidenceCard) {
  const a = current(base);
  const b = current(other);
  const validA = a && verifiedCell(base, a) ? a : null;
  const validB = b && verifiedCell(other, b) ? b : null;
  const left = validA && scalar(validA);
  const right = validB && scalar(validB);
  const metric = control('metric', '평가 지표', validA?.column, validB?.column);
  const unit = control('unit', '단위', left?.unit, right?.unit);
  const details = conditions(validA, validB);
  const context = {
    verified: !!(validA && validB),
    baseline: left?.display ?? '—', candidate: right?.display ?? '—',
    metric: metric.status === 'match' ? metric.left : '',
    unit: left && left.unit === right?.unit ? left.unit : '' as const,
    controlRows: [metric, unit, ...details],
  };
  const hold = (reason: string) => ({ ...context, status: 'hold' as const, reason, amounts: null });
  if (!a || !b) return hold(unavailable);
  if (!validA || !validB) return hold('원문 표의 행·열 대조 필요');
  if (base.id !== other.id || a.paper_id !== b.paper_id || a.table !== b.table || a.page !== b.page) {
    return hold('서로 다른 리뷰·논문 또는 표');
  }
  if (a.column !== b.column) return hold('평가 지표 불일치');
  if (a.row?.trim() === b.row?.trim() || base.key === other.key) return hold('같은 행 또는 같은 근거');
  const missing = details.filter(r => r.status === 'missing').map(r => r.label);
  const conflicts = details.filter(r => r.status === 'mismatch').map(r => r.label);
  if (missing.length || conflicts.length) return hold([
    missing.length && missing.join(', ') + ' 미확인',
    conflicts.length && conflicts.join(', ') + ' 불일치',
  ].filter(Boolean).join(' · '));
  if (!left || !right) return hold('단일 수치와 명시된 단위 확인 필요');
  if (left.unit !== right.unit) return hold('단위 불일치');
  return { ...context, status: 'conditional' as const, reason: '', unit: left.unit,
    amounts: { left: left.amount, right: right.amount } };
}

interface Result { status: 'hold' | 'conditional' | 'baseline'; text: string }

export function compareEvidence(base: EvidenceCard, other: EvidenceCard): Result {
  return comparisonLabel(inspectPair(base, other));
}

function comparisonLabel(pair: ReturnType<typeof inspectPair>): Result {
  if (!pair.amounts) return { status: 'hold', text: '비교 보류 · ' + pair.reason };
  const delta = displayAmount(pair.amounts.right - pair.amounts.left, true);
  return { status: 'conditional', text: '조건부 차이 ' + delta + (pair.unit === '%' ? '%p' : pair.unit) };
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
  const pair = base && inspectPair(base, card);
  const result: Result = pair ? comparisonLabel(pair) : { status: 'baseline', text: '비교 기준' };
  const relative = pair?.amounts && relativeChange(pair.amounts.right - pair.amounts.left, pair.amounts.left, pair.unit);
  const fields: [string, string][] = [
    ['출처', provenance(card, p)],
    ['위치', location || '위치 미확인'],
    ['근거 문장', p?.text || '현재 원문을 열 수 없습니다.'],
    ['행', p?.row || '—'], ['지표', p?.column || '—'], ['보고값', p?.value || '—'], ['상대 변화', relative || '—'],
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
