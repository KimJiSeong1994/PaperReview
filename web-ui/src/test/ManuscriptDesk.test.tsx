import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '../api/base';
import { createDocument, fetchMyDocuments } from '../api/documents';
import type { Finding, Manuscript } from '../api/projectManuscript';
import ManuscriptDesk from '../components/home/ManuscriptDesk';
import { downloadReferenceFile } from '../components/conversation/comparisonData';
import { cutReplies, manuscriptMarkdown, responseLetter } from '../utils/manuscriptRecord';
import { readLocalText, splitTextPages } from '../utils/pdfText';

vi.mock('../api/base', () => ({ api: { get: vi.fn(), put: vi.fn(), delete: vi.fn() } }));
vi.mock('../api/documents', () => ({ fetchMyDocuments: vi.fn(), createDocument: vi.fn() }));
vi.mock('../components/conversation/comparisonData', () => ({ downloadReferenceFile: vi.fn() }));

const project = { id: 'p1', revision: 1, updated_at: '', name: '지역 연구', goal: '', findings: '', conflicts: '', questions: '', entries: [] };
const key = 'a'.repeat(64);
const gone = 'b'.repeat(64);
const finding: Finding = {
  id: 'r1f0', role: 'method', check: 'M10', severity: 'major', quote: '응답률은 높음 | 낮음으로 나뉜다.', comment: '구간 추정이 없습니다.',
  suggestion: '신뢰구간을 적으세요.', basis: 'verified', page: 3, present: false, response: { status: 'open', note: '' },
};
const view: Manuscript = {
  revision: 4, profile: 'general', message: '정착 지원은 지역마다 다르게 작동한다.',
  profiles: [{ id: 'general', label: '범용', blind: false }, { id: 'kci', label: '국내 학술지', blind: true }],
  blind: '', blind_review: false,
  roles: { advisor: [{ id: 'method', label: '방법·통계' }], peer: [{ id: 'editor', label: '편집위원' }] },
  document: { id: 'd1', title: '원고 1판', available: true, page_count: 12, char_count: 41000 },
  claims: [{ id: 'c1', text: '지원 효과는 지역별로 다르다.', evidence: [key, gone], support: '표 11', quote: '효과는 지역에 따라 달랐다.', page: 7 },
    { id: 'c2', text: '면담 자료가 이를 뒷받침한다.', evidence: [], support: '', quote: '면담에서도 확인하였다.', page: null }],
  lint: [{ check: 'placeholder', severity: 'major', comment: '자리 표시가 남아 있습니다.', quote: 'TODO 표 추가', page: 2 }],
  rounds: [
    { id: 'r1', team: 'advisor', label: '1차', summary: '범위를 좁히세요.', created_at: '2027-01-01T00:00:00Z', current: false,
      findings: [finding, { ...finding, id: 'r1f1', severity: 'critical', quote: '', page: null, present: null, basis: 'inferred', comment: '주장이 모호합니다.' }] },
    { id: 'r2', team: 'peer', label: '심사 1차', summary: '', created_at: '2027-01-02T00:00:00Z', current: true,
      findings: [{ ...finding, id: 'r2f0', role: 'editor', present: true, response: { status: 'fixed', note: '고쳤습니다.' } }] },
  ],
  checklist: [
    { id: 'irb', text: '연구윤리 승인 번호를 적었는가?', why: '학회가 요구합니다.', source: '투고 규정', url: 'https://example.org/rule', answer: '', note: '' },
    { id: 'coi', text: '이해상충을 밝혔는가?', why: '독자가 판단합니다.', source: '안내', url: 'javascript:alert(1)', answer: 'yes', note: '부록' },
  ],
};
const path = '/api/me/research-projects/p1/manuscript';
const stored = { id: 'd2', title: '원고 2판', page_count: 13, char_count: 42000, created_at: '', last_used_at: '' };

async function open(state = view) {
  vi.mocked(api.get).mockImplementation(async url => ({ data: url === path ? state
    : { cards: [{ kind: 'bookmark', id: 'b1', key, title: '정착 지원 연구', note: '', passage: null }] } }));
  const close = vi.fn();
  render(<ManuscriptDesk project={project} close={close} />);
  await screen.findByRole('button', { name: '원고와 주장' });
  return { close, go: (name: string) => fireEvent.click(screen.getByRole('button', { name })) };
}
const save = () => fireEvent.click(screen.getByRole('button', { name: '저장' }));

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(fetchMyDocuments).mockResolvedValue([stored]);
  vi.mocked(api.put).mockResolvedValue({ data: { ...view, revision: 5 } });
});
afterEach(() => vi.unstubAllGlobals());

it('shows the draft, claims with their place, lint and both teams of rounds', async () => {
  const { go } = await open();
  expect(screen.getByText('12쪽 · 41,000자')).toBeVisible();
  const first = within(screen.getByRole('article', { name: '주장 1' }));
  expect(first.getByLabelText('주장 문장')).toHaveValue(view.claims[0].text);
  expect(first.getByText('p.7')).toBeVisible();
  expect(first.getByText('정착 지원 연구')).toBeVisible();
  expect(first.getByText('근거 노트에 없음')).toBeVisible();
  expect(within(screen.getByRole('article', { name: '주장 2' })).getByText('현재 원고에서 찾지 못함')).toBeVisible();
  expect(within(screen.getByRole('region', { name: '중요' })).getByText('TODO 표 추가')).toBeVisible();
  expect(screen.getByText(/원고에 문제가 없다는 뜻은 아닙니다/)).toBeVisible();
  go('지도 검토');
  expect(screen.getByText('미처리 지적 · 치명 1건 · 중요 1건 · 경미 0건')).toBeVisible();
  expect(screen.getByText('이전 판본 검토')).toBeVisible();
  const card = within(screen.getByRole('article', { name: '지적 1' }));
  for (const text of ['방법·통계', '에이전트가 대조함', '인용문이 현재 원고에 없음', '검토 당시 p.3']) expect(card.getByText(text)).toBeVisible();
  expect(screen.queryByText('편집위원')).toBeNull();
  expect(screen.getAllByText('AI 지도 검토')).toHaveLength(2);
  expect(screen.getByText(/사람이 한 심사가 아니며/)).toBeVisible();
  go('동료 심사');
  expect(screen.getByText('현재 판본')).toBeVisible();
  expect(screen.getByText('편집위원')).toBeVisible();
});

it('sends only the changed fields, without the page of a claim', async () => {
  await open();
  expect(screen.getByRole('button', { name: '저장' })).toBeDisabled();
  const first = within(screen.getByRole('article', { name: '주장 1' }));
  fireEvent.change(first.getByLabelText('주장 문장'), { target: { value: '지원 효과는 도시에서 더 컸다.' } });
  expect(first.getByLabelText('내 자료의 근거')).toHaveValue('표 11');
  fireEvent.change(first.getByLabelText('내 자료의 근거'), { target: { value: ' 표 3; results/summary.tsv ' } });
  fireEvent.click(first.getByRole('button', { name: '근거 연결 해제 · 근거 노트에 없음' }));
  save();
  await screen.findByText('저장했습니다.');
  expect(api.put).toHaveBeenCalledExactlyOnceWith(path, { claims: [
    { id: 'c1', text: '지원 효과는 도시에서 더 컸다.', evidence: [key], support: '표 3; results/summary.tsv', quote: view.claims[0].quote },
    { id: 'c2', text: view.claims[1].text, evidence: [], support: '', quote: view.claims[1].quote },
  ] }, { params: { revision: 4 } });
});

it('saves the linked draft, the profile and the message together and refuses an empty claim', async () => {
  await open();
  fireEvent.change(screen.getByLabelText('보관한 문서에서 선택'), { target: { value: 'd2' } });
  fireEvent.change(screen.getByLabelText('투고 유형'), { target: { value: 'kci' } });
  expect(screen.getByText(/익명 심사 점검을 함께 실행합니다/)).toBeVisible();
  fireEvent.change(screen.getByLabelText('핵심 메시지'), { target: { value: '새 메시지' } });
  expect(within(screen.getByRole('article', { name: '주장 1' })).queryByText('p.7')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '주장 추가' }));
  expect(screen.getByRole('button', { name: '저장' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: '주장 3 지우기' }));
  save();
  await waitFor(() => expect(api.put).toHaveBeenCalledWith(path,
    { document_id: 'd2', profile: 'kci', message: '새 메시지' }, { params: { revision: 4 } }));
});

it('shows the server detail on a conflict, keeps the edit and reloads after a confirmation', async () => {
  const { close } = await open();
  vi.mocked(api.put).mockRejectedValue({ response: { status: 409, data: { detail: '다른 곳에서 변경되었습니다.' } } });
  fireEvent.change(screen.getByLabelText('핵심 메시지'), { target: { value: '초안' } });
  save();
  expect(await screen.findByText('다른 곳에서 변경되었습니다.')).toBeVisible();
  expect(screen.getByLabelText('핵심 메시지')).toHaveValue('초안');
  fireEvent.click(screen.getByRole('button', { name: '원고 검토대 닫기' }));
  expect(close).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '계속 편집' }));
  fireEvent.click(screen.getByRole('button', { name: '다시 불러오기' }));
  fireEvent.click(screen.getByRole('button', { name: '변경 버리기' }));
  expect(await screen.findByLabelText('핵심 메시지')).toHaveValue(view.message);
});

it('saves the response of one finding only', async () => {
  const { go } = await open();
  go('지도 검토');
  const card = within(screen.getByRole('article', { name: '지적 1' }));
  fireEvent.change(card.getByLabelText('답변 상태'), { target: { value: 'rebutted' } });
  fireEvent.change(card.getByLabelText('답변 메모'), { target: { value: '표 2에 있습니다.' } });
  save();
  await waitFor(() => expect(api.put).toHaveBeenCalledExactlyOnceWith(path,
    { responses: { r1f0: { status: 'rebutted', note: '표 2에 있습니다.' } } }, { params: { revision: 4 } }));
});

it('deletes a round only after a confirmation and keeps other unsaved edits', async () => {
  const { go } = await open();
  fireEvent.change(screen.getByLabelText('핵심 메시지'), { target: { value: '초안' } });
  go('지도 검토');
  vi.mocked(api.delete).mockResolvedValue({ data: { ...view, revision: 5, rounds: [view.rounds[1]] } });
  fireEvent.click(screen.getByRole('button', { name: '회차 삭제' }));
  expect(api.delete).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: '취소' })).toHaveFocus();
  fireEvent.click(screen.getByRole('button', { name: '삭제' }));
  expect(await screen.findByText(/저장된 AI 지도 검토 기록이 없습니다/)).toBeVisible();
  expect(api.delete).toHaveBeenCalledWith(path + '/rounds/r1', { params: { revision: 4 } });
  expect(screen.getByText('집현전 프로젝트 "지역 연구"의 원고를 지도교수 팀으로 검토해줘. 결과를 먼저 보여 주고, 저장은 내가 확인한 뒤에 해줘.')).toBeVisible();
  save();
  await waitFor(() => expect(api.put).toHaveBeenCalledWith(path, { message: '초안' }, { params: { revision: 5 } }));
});

it('summarises open items, sends only the changed answer and links only web addresses', async () => {
  const { go } = await open();
  go('투고 점검');
  expect(screen.getByText('치명 1건 · 중요 1건 · 경미 0건')).toBeVisible();
  expect(screen.getByText('치명 0건 · 중요 1건 · 경미 0건')).toBeVisible();
  expect(screen.getAllByRole('link')).toHaveLength(1);
  expect(screen.getByRole('link', { name: '투고 규정' })).toHaveAttribute('rel', 'noreferrer');
  fireEvent.click(screen.getByRole('button', { name: '검토 기록 내보내기' }));
  expect(downloadReferenceFile).toHaveBeenCalledWith(expect.stringContaining('높음 \\| 낮음'), '원고-검토-기록.md');
  const item = within(screen.getByRole('article', { name: view.checklist[0].text }));
  fireEvent.change(item.getByLabelText('답'), { target: { value: 'na' } });
  expect(screen.getByRole('button', { name: '검토 기록 내보내기' })).toBeDisabled();
  save();
  await waitFor(() => expect(api.put).toHaveBeenCalledWith(path, { checklist: {
    irb: { answer: 'na', note: '' },
  } }, { params: { revision: 4 } }));
});

it('keeps a multi-line quote with a pipe inside one table cell of the export', () => {
  const quote = '첫 줄 | 표\n둘째 줄';
  const text = manuscriptMarkdown('p', { ...view, rounds: [{ ...view.rounds[0], findings: [{ ...finding, quote }] }] }, () => '근거');
  const row = text.split('\n').find(line => line.includes('첫 줄'))!;
  expect(row).toContain('첫 줄 \\| 표 둘째 줄');
  expect(row.match(/(?<!\\)\|/g)).toHaveLength(12);
});

it('lets the author override the anonymity default of the submission type', async () => {
  await open({ ...view, profile: 'kci', blind_review: true });
  const caption = /익명 심사 점검을 함께 실행합니다/;
  expect(screen.getByText(caption)).toBeVisible();
  fireEvent.change(screen.getByLabelText('익명 심사 여부'), { target: { value: 'no' } });
  expect(screen.queryByText(caption)).toBeNull();
  fireEvent.change(screen.getByLabelText('투고 유형'), { target: { value: 'general' } });
  fireEvent.change(screen.getByLabelText('익명 심사 여부'), { target: { value: 'yes' } });
  expect(screen.getByText(caption)).toBeVisible();
  save();
  await waitFor(() => expect(api.put).toHaveBeenCalledWith(path, { profile: 'general', blind: 'yes' }, { params: { revision: 4 } }));
});

it('asks for another look when a finding is answered as fixed but its quote is still there', async () => {
  const { go } = await open();
  go('동료 심사');
  expect(screen.getByText(/인용문이 원고에 그대로 있습니다/)).toBeVisible();
  go('지도 검토');
  fireEvent.change(within(screen.getByRole('article', { name: '지적 1' })).getByLabelText('답변 상태'), { target: { value: 'fixed' } });
  expect(screen.queryByText(/인용문이 원고에 그대로 있습니다/)).toBeNull();
  go('투고 점검');
  expect(screen.getByText('다시 확인할 지적').nextSibling).toHaveTextContent('1건');
});

it('omits the recheck row when nothing needs it', async () => {
  const { go } = await open({ ...view, rounds: [view.rounds[0]] });
  go('투고 점검');
  expect(screen.queryByText('다시 확인할 지적')).toBeNull();
  expect(screen.queryByRole('button', { name: '심사 답변서 내보내기' })).toBeNull();
});

const venue: Manuscript = { ...view, rounds: [view.rounds[0], { ...view.rounds[1], label: '심사위원 1', findings: [
  view.rounds[1].findings[0],
  { ...finding, id: 'r2f1', role: 'external', comment: '표본이 작습니다.\n근거를 보이세요.', response: { status: 'fixed', note: '표 2를 더했습니다.\n3절도 고쳤습니다.' } },
  { ...finding, id: 'r2f2', role: 'external', comment: 'https://evil.example 참고', response: { status: 'rebutted', note: '범위 밖입니다.' } },
] }] };

it('exports provenance, version state and support, keeps venue comments apart and leaves no live link', () => {
  const text = manuscriptMarkdown('www.a.kr', venue, () => '근거');
  expect(text).toContain('AI 에이전트 팀의 검토 기록이며 사람이 한 심사가 아닙니다');
  expect(text).toContain('내 자료의 근거 · 표 11');
  const [ai, external] = text.split('## 투고처 심사 의견');
  expect(ai).toContain('## AI 지도 검토 · 1차');
  const row = ai.split('\n').find(line => line.includes('구간 추정이 없습니다.'))!;
  for (const cell of ['에이전트가 대조함', '신뢰구간을 적으세요.', '이전 판본에서 검토 · 인용문이 현재 원고에 없음']) expect(row).toContain(cell);
  expect(ai).not.toContain('표본이 작습니다');
  expect(external).toContain('표본이 작습니다');
  expect(external).not.toContain('에이전트가 대조함');
  expect(external).toContain('`https://evil.example` 참고');
  expect(text).toContain('# 원고 검토 기록 · `www.a.kr`');
});

it('exports text that a Markdown viewer cannot turn into links, headings or lists', () => {
  const hostile = { ...venue, message: '- 목록처럼 시작', rounds: [{ ...venue.rounds[1], summary: '1. 번호처럼 시작', findings: [
    { ...finding, id: 'x1', role: 'external', comment: 'https://evil.example/a_b?q=1&r=$x$ 와 www.evil.example, someone@evil.example\n의견 9 (거짓)\n---',
      response: { status: 'fixed' as const, note: '답한다.\n===\n- 하나\n2. 둘\nabc\n:-:\nx' } },
    { ...finding, id: 'x2', role: 'external', comment: 'https://evil.example\\|가짜제안\\|가짜판본\\|반영\\|해결함 a@evil.c0m',
      response: { status: 'open' as const, note: 'www.evil.example\\|[click](https://evil.example)' } }] }] };
  for (const text of [manuscriptMarkdown('과제', hostile, () => '근거'), responseLetter(hostile)]) {
    const { container, unmount } = render(<ReactMarkdown remarkPlugins={[remarkGfm]}>{text}</ReactMarkdown>);
    expect(container.querySelectorAll('a, hr')).toHaveLength(0);
    // The export has lists of its own. None of them may start at text that came from the record.
    expect([...container.querySelectorAll('li')].map(node => node.textContent!.trim())
      .filter(item => /^(하나|둘|목록처럼|번호처럼)/.test(item))).toEqual([]);
    expect([...container.querySelectorAll('code')].map(node => node.textContent)).toEqual(
      expect.arrayContaining(['https://evil.example/a_b?q=1&r=$x$', 'www.evil.example,', 'someone@evil.example']));
    expect(container.textContent).toContain('의견 9 (거짓)');
    // Nothing escapes a table cell or starts a table of its own.
    for (const row of container.querySelectorAll('tr')) expect(row.children).toHaveLength(11);
    expect(container.querySelectorAll('table')).toHaveLength(text.startsWith('# 심사 답변서') ? 0 : 1);
    expect([...container.querySelectorAll('h1, h2, h3')].map(node => node.textContent).join('|')).not.toMatch(/거짓|답한다/);
    unmount();
  }
});

it('writes a response letter from the venue comments only', async () => {
  expect(responseLetter(venue)).toBe(`# 심사 답변서

## 심사위원 1

### 의견 1

> 표본이 작습니다.  
> 근거를 보이세요.

답변: 반영

표 2를 더했습니다.  
3절도 고쳤습니다.

### 의견 2

> \`https://evil.example\` 참고

답변: 반박

범위 밖입니다.

## 변경 사항

- 표 2를 더했습니다. 3절도 고쳤습니다.
`);
  // An agent's re-check note names a verdict and a local file. Neither goes to the venue.
  const checked = structuredClone(venue);
  const answer = checked.rounds.flatMap(round => round.findings).find(finding => finding.response.note.startsWith('표 2를'))!.response;
  answer.note += '\n반영 점검(hong_gildong_draft.md): 일부 해소. 6쪽에 예전 수치가 남았다.';
  expect(responseLetter(checked)).toBe(responseLetter(venue));
  answer.note = '반영 점검(hong_gildong_draft.md): 해소.';
  expect(responseLetter(checked)).not.toMatch(/반영 점검|hong_gildong/);
  expect(responseLetter(checked)).toContain('아직 답변을 적지 않았습니다.');
  // Other spellings of the mark are cut too. A sentence of the author's that only mentions a re-check is kept.
  for (const mark of ['반영점검(', '반영 점검 (', '- 반영 점검(', '**반영 점검**(', '반영 점검: ', '반영 점검（', '반영 점검 1차(']) {
    answer.note = `표 2를 더했습니다.\r\n${mark}hong_gildong_draft.md): 일부 해소.`;
    expect(responseLetter(checked), mark).not.toMatch(/hong_gildong|일부 해소/);
  }
  answer.note = '공저자와 반영 점검(내부 확인)을 거쳤습니다.\n반영 점검 결과는 4쪽 표와 본문에 모두 적었습니다(표 2).';
  expect(responseLetter(checked)).toContain('내부 확인');
  expect(responseLetter(checked)).toContain('표 2');
  expect(cutReplies(checked)).toEqual([]);
  expect(cutReplies(venue)).toEqual([]);
  // What the letter leaves out is named on the screen, because text the author wrote below the mark goes with it.
  answer.note = '표 2를 더했습니다.\n반영 점검(draft_v2.md): 해소.\n저자 추가: 표 3도 바꿨습니다.';
  expect(cutReplies(checked)).toEqual(['심사위원 1 의견 1']);
  const { go } = await open(venue);
  go('동료 심사');
  const card = within(screen.getByRole('article', { name: '지적 2' }));
  expect(card.getByText('투고처 심사 의견')).toBeVisible();
  expect(card.queryByText('에이전트가 대조함')).toBeNull();
  go('투고 점검');
  fireEvent.click(screen.getByRole('button', { name: '심사 답변서 내보내기' }));
  expect(downloadReferenceFile).toHaveBeenCalledWith(responseLetter(venue), '심사-답변서.md');
  expect(screen.queryByText(/답변서에서 뺐습니다/)).toBeNull();
});

it('names the answers that lost text to a re-check note when the letter is exported', async () => {
  const checked = structuredClone(venue);
  checked.rounds[1].findings[1].response.note += '\n반영 점검(draft_v2.md): 해소.';
  const { go } = await open(checked);
  go('투고 점검');
  fireEvent.click(screen.getByRole('button', { name: '심사 답변서 내보내기' }));
  expect(downloadReferenceFile).toHaveBeenCalledWith(responseLetter(venue), '심사-답변서.md');
  expect(screen.getByRole('alert')).toHaveTextContent('‘반영 점검’ 표시부터의 글은 답변서에서 뺐습니다: 심사위원 1 의견 1');
});

it('uploads a text draft only after approval and shows the storage limit as the server states it', async () => {
  await open({ ...view, document: { ...view.document!, title: '', available: false } });
  expect(screen.getByText('본문 보관 기간이 끝났습니다 — 다시 올려 주세요.')).toBeVisible();
  const body = '가나다라마바사아자차\n'.repeat(30);
  const file = new File([body], '원고.md');
  fireEvent.change(screen.getByLabelText('원고 파일'), { target: { files: [file] } });
  const approve = await screen.findByRole('button', { name: '본문 저장 및 연결' });
  expect(createDocument).not.toHaveBeenCalled();
  vi.mocked(createDocument).mockRejectedValueOnce({ response: { data: { detail: 'PDF는 20개까지 보관할 수 있어요.' } } });
  fireEvent.click(approve);
  expect(await screen.findByText('PDF는 20개까지 보관할 수 있어요.')).toBeVisible();
  vi.mocked(createDocument).mockResolvedValueOnce({ ...stored, id: 'd3' });
  fireEvent.click(screen.getByRole('button', { name: '본문 저장 및 연결' }));
  await screen.findByText(/본문을 보관했습니다/);
  expect(createDocument).toHaveBeenLastCalledWith({ title: '원고.md', pages: [body], page_count: 1 });
  save();
  await waitFor(() => expect(api.put).toHaveBeenCalledWith(path, { document_id: 'd3' }, { params: { revision: 4 } }));
});

it('splits text at line ends within 4,000 characters and enforces the server limits', async () => {
  const lines = Array.from({ length: 9 }, (_, i) => String(i).repeat(1000));
  const pages = splitTextPages(lines.join('\n'));
  expect(pages.map(page => page.length)).toEqual([3002, 3002, 3002]);
  expect(pages.join('\n')).toBe(lines.join('\n'));
  expect(splitTextPages('가'.repeat(9000)).map(page => page.length)).toEqual([4000, 4000, 1000]);
  await expect(readLocalText(new File(['짧은 글'], 'a.txt'))).rejects.toThrow(/200자보다 적습니다/);
  await expect(readLocalText(new File(['가'.repeat(200_001)], 'a.txt'))).rejects.toThrow(/200,000자를 넘어/);
  const korean = new Uint8Array(Array.from({ length: 250 }, () => [0xb0, 0xa1]).flat()); // EUC-KR
  expect((await readLocalText(new File([korean], 'a.tex'))).pages).toEqual(['가'.repeat(250)]);
});
