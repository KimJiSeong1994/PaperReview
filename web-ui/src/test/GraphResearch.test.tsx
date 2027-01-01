import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '../api/base';
import { GraphResearchButton, GraphResearchProvider } from '../components/GraphResearch';
import DetailPanel from '../components/DetailPanel';
import SearchResultsBlock from '../components/conversation/SearchResultsBlock';

const seed = 'ART000000001';
const other = 'ART000000002';
const third = 'ART000000003';
const paper = {
  kci_id: seed, doc_id: '1', result_key: 'kci:' + seed, title: '출발 논문', authors: [],
  abstract: '검증할 초록 문장입니다. 나머지 내용.', url: 'https://example.test/paper',
};
const data = {
  papers: [paper], answer: [{ paper_key: paper.result_key, quote: '검증할 초록 문장입니다.' }],
  metadata: {
    policy: 'graph_agentic', stop_reason: 'planner_stop', evidence_status: 'abstract_only',
    trace: [{ step: 1, action: 'search', status: 'ok', new: 1 }],
    evidence: [{ paper_key: paper.result_key, location: 'abstract', excerpt: paper.abstract }],
  },
};
const first = { cited: seed, citing: other, how: 'doi' };
const direct = {
  kci_id: other, title: '직접 연결', hop: 1, path: [first], year: '2024',
  evidence: { field: 'abstract', excerpt: '초록의 일부' }, url: 'javascript:unsafe()',
};
const indirect = {
  ...direct, kci_id: third, title: '간접 연결', hop: 2,
  path: [first, { cited: other, citing: third, how: 'doi' }],
};
const citations = {
  direction: 'citing', status: 'ok', seed: paper, direct: [direct], indirect: [indirect],
};

function view(active = true, id = seed) {
  return <GraphResearchProvider active={active}>
    <GraphResearchButton query="검색 질문" />
    <DetailPanel paper={{ ...paper, kci_id: id }} />
  </GraphResearchProvider>;
}

const click = async (name: string) => fireEvent.click(await screen.findByRole('button', { name }));

it('distinguishes a missing provider count from a reported zero in the KCI inspector', () => {
  const view = render(<DetailPanel paper={paper} />);
  expect(screen.getByRole('link', { name: '논문 보기' })).toHaveAttribute('href', paper.url);
  expect(screen.getByRole('button', { name: '인용 복사' })).toBeEnabled();
  expect(screen.getByRole('heading', { name: '초록' })).toBeVisible();
  expect(screen.queryByText(/피인용/)).toBeNull();
  view.rerender(<DetailPanel paper={{ ...paper, citations: 0 }} />);
  expect(screen.getByText(/피인용 0회/)).toBeVisible();
  view.rerender(<DetailPanel paper={{ ...paper, citations: 1002 }} />);
  expect(screen.getByText(/피인용 1,002회/)).toBeVisible();
});

beforeEach(() => {
  vi.spyOn(api, 'get').mockResolvedValue({ data: { capabilities: ['graph_agentic'] } });
  vi.spyOn(api, 'post').mockRejectedValue(new Error('private details'));
});
afterEach(() => { vi.restoreAllMocks(); });

it('does not probe for guests and hides the feature on old or unreachable servers', async () => {
  const page = render(view(false));
  expect(api.get).not.toHaveBeenCalled();
  vi.mocked(api.get).mockResolvedValueOnce({ data: { capabilities: ['search'] } });
  await act(async () => page.rerender(view()));
  expect(screen.queryByText('심층 탐색')).not.toBeInTheDocument();
  page.rerender(view(false));
  vi.mocked(api.get).mockRejectedValueOnce(new Error());
  await act(async () => page.rerender(view()));
  expect(screen.queryByText('KCI 인용 탐색')).not.toBeInTheDocument();
  expect(api.post).not.toHaveBeenCalled();
});

it('sends only the explicitly reviewed question, never conversation or save context', async () => {
  vi.mocked(api.post).mockResolvedValueOnce({ data });
  render(<GraphResearchProvider active>
    <SearchResultsBlock block={{ query: 'private thread', query_hash: 'h', papers: [paper],
      total: 1, type: 'search_results', degraded: [], partial: false }}
      onSelect={vi.fn()} onShowAll={vi.fn()} />
  </GraphResearchProvider>);
  await click('심층 탐색');
  const input = screen.getByLabelText('외부에 보낼 공개 질문');
  expect(input).toHaveValue('');
  expect(screen.getByText(/자동 저장하지 않습니다/)).toBeVisible();
  expect(api.post).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: '  학술 검색  ' } });
  await click('질문 전송 및 탐색');
  expect(api.post).toHaveBeenCalledWith('/api/deep-search', {
    query: '학술 검색', save_papers: false, max_results: 6, graph_agentic: true,
  }, { signal: expect.any(AbortSignal) });
  expect(await screen.findByText('검증할 초록 문장입니다.')).toBeVisible();
  expect(screen.getByRole('link', { name: /출처 열기/ })).toHaveAttribute('href', paper.url);
  await click('질문 수정');
  fireEvent.change(screen.getByLabelText('외부에 보낼 공개 질문'), { target: { value: '다른 질문' } });
  expect(screen.queryByText('검증할 초록 문장입니다.')).not.toBeInTheDocument();
});

it('ignores an invented quote and rejects an excerpt absent from the paper and an unsafe link', async () => {
  vi.mocked(api.post).mockResolvedValueOnce({ data: {
    ...data, papers: [{ ...paper, abstract: '다른 초록', url: 'javascript:alert(1)' }],
  } });
  render(view());
  await click('심층 탐색');
  await click('질문 전송 및 탐색');
  expect(await screen.findByText(/후보만 표시합니다/)).toBeVisible();
  expect(screen.queryByText('검증할 초록 문장입니다.')).not.toBeInTheDocument();
  expect(screen.queryByRole('link', { name: /출처 열기/ })).not.toBeInTheDocument();
});

it('aborts on explicit cancellation, dialog close and logout, and rechecks a new session', async () => {
  const post = vi.mocked(api.post).mockImplementation(() => new Promise(() => {}));
  const page = render(view());
  await click('심층 탐색');
  await click('질문 전송 및 탐색');
  await click('탐색 취소');
  expect(post.mock.calls[0][2]?.signal?.aborted).toBe(true);
  await click('질문 전송 및 탐색');
  await click('닫기');
  expect(post.mock.calls[1][2]?.signal?.aborted).toBe(true);
  await click('심층 탐색');
  await click('질문 전송 및 탐색');
  page.rerender(view(false));
  expect(post.mock.calls[2][2]?.signal?.aborted).toBe(true);
  vi.mocked(api.get).mockImplementationOnce(() => new Promise(() => {}));
  page.rerender(view());
  expect(api.get).toHaveBeenCalledTimes(2);
  expect(screen.queryByText('심층 탐색')).not.toBeInTheDocument();
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

it('labels direct and indirect DOI paths separately and uses canonical KCI URLs', async () => {
  vi.mocked(api.post).mockResolvedValueOnce({ data: citations });
  render(view());
  const keyword = await screen.findByLabelText('제목·초록 키워드 (선택)');
  expect(keyword).toHaveAttribute('maxlength', '200');
  fireEvent.change(keyword, { target: { value: '법' } });
  expect(screen.getByRole('button', { name: '후속 연구' })).toBeDisabled();
  fireEvent.change(keyword, { target: { value: '  검색  ' } });
  await click('후속 연구');
  expect(api.post).toHaveBeenCalledWith('/api/search/kci-citations', {
    direction: 'citing', kci_id: seed, limit: 5, max_hops: 2, doi_only: true, query: '검색',
  }, { signal: expect.any(AbortSignal) });
  expect(await screen.findByText('직접 후속 연구 · 1편')).toBeVisible();
  expect(screen.getByText('간접 후속 연구 · 1편')).toBeVisible();
  fireEvent.click(screen.getAllByText('인용 경로')[1]);
  expect(screen.getByText(third + ' → ' + other)).toBeVisible();
  expect(screen.getByRole('link', { name: /간접 연결/ }).getAttribute('href'))
    .toMatch(/^https:\/\/www\.kci\.go\.kr\/.+ART000000003$/);
});

it('reports bounded screening even if the index finds no keyword match', async () => {
  const limited = { ...citations, screened_direct: 64, direct_pool_truncated: true };
  vi.mocked(api.post).mockResolvedValueOnce({ data: limited })
    .mockResolvedValueOnce({ data: { ...limited, status: 'not_found', direct: [], indirect: [] } });
  render(view());
  await click('후속 연구');
  expect(await screen.findByText(/64편에서 후보를 선별/)).toBeVisible();
  await click('후속 연구');
  expect(await screen.findByText(/찾지 못했습니다.*64편에서/)).toBeVisible();
});

it('aborts superseded direction and paper requests and ignores late responses', async () => {
  let finish!: () => void;
  const post = vi.mocked(api.post).mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve({ data: citations });
  })).mockResolvedValueOnce({ data: { ...citations, direction: 'references',
    direct: [{ ...direct, path: [{ cited: other, citing: seed, how: 'doi' }] }], indirect: [] } });
  const page = render(view());
  await click('후속 연구');
  await click('선행 연구');
  expect(await screen.findByText('직접 선행 연구 · 1편')).toBeVisible();
  expect(post.mock.calls[0][2]?.signal?.aborted).toBe(true);
  await act(async () => finish());
  expect(screen.queryByText('직접 후속 연구 · 1편')).not.toBeInTheDocument();
  post.mockImplementationOnce(() => new Promise(() => {}));
  await click('후속 연구');
  page.rerender(view(true, third));
  expect(post.mock.calls[2][2]?.signal?.aborted).toBe(true);
  expect(screen.queryByText('직접 연결')).not.toBeInTheDocument();
});

it('distinguishes no matches, unavailable index, invalid path and invalid KCI ID', async () => {
  const empty = { ...citations, direct: [], indirect: [] };
  vi.mocked(api.post).mockResolvedValueOnce({ data: { ...empty, status: 'not_found' } })
    .mockResolvedValueOnce({ data: { ...empty, status: 'unavailable' } })
    .mockResolvedValueOnce({ data: { ...citations, direct: [indirect] } });
  const page = render(view());
  await click('후속 연구');
  expect(await screen.findByText(/DOI로 연결된 논문을 찾지 못했습니다/)).toBeVisible();
  await click('후속 연구');
  expect(await screen.findByText(/색인을 조회할 수 없습니다/)).toBeVisible();
  await click('후속 연구');
  expect(await screen.findByText(/탐색을 완료하지 못했습니다/)).toBeVisible();
  page.rerender(view(true, 'bad'));
  expect(screen.queryByText('KCI 인용 탐색')).not.toBeInTheDocument();
});

const sourceKey = 'doi:10.1010/first';
const resultKey = 'doi:10.1010/second';
const prefix = '📚 비교한 자료는 두 종류였다. ';
const passage = '모형을 바꿔도 유의한 개선이 나타나지 않았다.';
const suffix = ' 비교 비용은 보고하지 않았다.';
const path = [{ from: sourceKey, to: resultKey, relation: 'CITES', direction: 'citing',
  basis: 'index_candidate' }];
const finding = {
  paper_key: resultKey, excerpt: passage, start: [...prefix].length, end: [...(prefix + passage)].length,
  location: 'abstract', signal: 'negative', path,
};

function versionTwo() {
  return {
    papers: [
      { ...paper, result_key: sourceKey, title: '시작 연구', doi: '10.1010/first' },
      { ...paper, result_key: resultKey, title: '후속 검증', doi: '10.1010/second',
        abstract: prefix + passage + suffix, graph_path: path },
    ],
    answer: [] as { paper_key: string; quote: string }[],
    metadata: {
      ...data.metadata, evidence_version: 2, answer_status: 'review_required', review_reasons: ['negative'],
      trace: [...data.metadata.trace, { step: 2, action: 'citing', status: 'ok', new: 1, recovery: 'missing_phrase' }],
      evidence: [{ ...finding }],
    },
  };
}

async function showEvidence(payload: unknown) {
  vi.mocked(api.post).mockResolvedValueOnce({ data: payload });
  render(view());
  await click('심층 탐색');
  await click('질문 전송 및 탐색');
}

it('lets readers edit and return to the exact submitted question without sending again', async () => {
  await showEvidence(versionTwo());
  expect(await screen.findByRole('heading', { name: '검색 질문' })).toBeVisible();
  expect(screen.queryByRole('textbox', { name: '외부에 보낼 공개 질문' })).toBeNull();
  await click('질문 수정');
  const draft = screen.getByLabelText('외부에 보낼 공개 질문');
  expect(draft).toHaveFocus();
  expect(draft).toHaveValue('검색 질문');
  fireEvent.change(draft, { target: { value: '새로운 초안' } });
  expect(screen.queryByText('부정 표현 포함')).toBeNull();
  await click('결과로 돌아가기');
  expect(screen.getByText('검색 질문')).toBeVisible();
  expect(screen.queryByText('새로운 초안')).toBeNull();
  await click('질문 수정');
  expect(screen.getByLabelText('외부에 보낼 공개 질문')).toHaveValue('새로운 초안');
  expect(api.post).toHaveBeenCalledTimes(1);
});

it('filters review cues locally without changing the source rank, result or claim status', async () => {
  await showEvidence(versionTwo());
  const filter = await screen.findByRole('checkbox', { name: '주의 문장만' });
  expect(screen.getByRole('heading', { name: '시작 연구' })).toBeVisible();
  fireEvent.click(filter);
  expect(screen.queryByRole('heading', { name: '시작 연구' })).toBeNull();
  expect(screen.getByRole('heading', { name: '후속 검증' })).toBeVisible();
  expect(screen.getByLabelText('검색 결과 2번')).toBeVisible();
  expect(screen.getByRole('heading', { name: '후보 논문 1 / 2편' })).toBeVisible();
  expect(screen.getByText('답변을 보류했습니다')).toBeVisible();
  fireEvent.click(filter);
  expect(screen.getByRole('heading', { name: '시작 연구' })).toBeVisible();
  expect(api.post).toHaveBeenCalledTimes(1);
});

it('reveals the entire long question on demand and retries without losing the original answer', async () => {
  const long = '2022년부터 2026년까지 한국어 공개 연구를 중심으로 '.repeat(6) + '재현이 어려웠던 이유를 조사해 줘';
  vi.mocked(api.post).mockResolvedValueOnce({ data: versionTwo() });
  render(view());
  await click('심층 탐색');
  fireEvent.change(screen.getByLabelText('외부에 보낼 공개 질문'), { target: { value: long } });
  await click('질문 전송 및 탐색');
  const toggle = await screen.findByRole('button', { name: '질문 전체 보기' });
  expect(toggle).toHaveAttribute('aria-expanded', 'false');
  fireEvent.click(toggle);
  expect(toggle).toHaveAttribute('aria-expanded', 'true');
  expect(document.getElementById(toggle.getAttribute('aria-controls')!)).toHaveTextContent(long);
  expect(api.post).toHaveBeenCalledTimes(1);
  await click('질문 수정');
  fireEvent.change(screen.getByLabelText('외부에 보낼 공개 질문'), { target: { value: '다시 찾기' } });
  await click('질문 전송 및 탐색');
  expect(await screen.findByRole('alert')).toHaveTextContent('완료하지 못했습니다');
  await click('결과로 돌아가기');
  expect(screen.getByRole('heading', { name: long })).toBeVisible();
  expect(screen.getByText('답변을 보류했습니다')).toBeVisible();
  expect(api.post).toHaveBeenCalledTimes(2);
});

it('does not mix a new question with the previous review decision', async () => {
  vi.mocked(api.post).mockResolvedValueOnce({ data: versionTwo() }).mockResolvedValueOnce({ data });
  render(view());
  await click('심층 탐색');
  await click('질문 전송 및 탐색');
  await click('질문 수정');
  fireEvent.change(screen.getByLabelText('외부에 보낼 공개 질문'), { target: { value: '후속 연구의 실험' } });
  await click('질문 전송 및 탐색');
  expect(await screen.findByRole('heading', { name: '후속 연구의 실험' })).toBeVisible();
  expect(screen.queryByText('답변을 보류했습니다')).toBeNull();
  expect(api.post).toHaveBeenCalledTimes(2);
});

it('keeps quotes in context without a duplicate blockquote and restores the excerpt on collapse', async () => {
  await showEvidence(versionTwo());
  const disclosure = await screen.findByText('초록 문맥과 탐색 경로');
  expect(screen.getByText(passage, { selector: 'blockquote' })).toBeVisible();
  fireEvent.click(disclosure);
  expect(await screen.findByText(passage, { selector: 'mark' })).toBeVisible();
  expect(screen.queryByText(passage, { selector: 'blockquote' })).toBeNull();
  fireEvent.click(disclosure);
  expect(await screen.findByText(passage, { selector: 'blockquote' })).toBeVisible();
  expect(api.post).toHaveBeenCalledTimes(1);
});

it('shows caution and a Unicode-exact marked span with the preceding and following abstract text', async () => {
  await showEvidence(versionTwo());
  expect(await screen.findByText('답변을 보류했습니다')).toBeVisible();
  expect(screen.getByText('부정 표현 포함')).toBeVisible();
  expect(screen.getByText(/질문에 나온 표현을 다시 찾으려고/)).toBeVisible();
  expect(screen.queryByText(/초록 근거/)).not.toBeInTheDocument();
  const summary = screen.getByText('초록 문맥과 탐색 경로');
  expect(summary.closest('details')).not.toHaveAttribute('open');
  fireEvent.click(summary);
  const details = summary.closest('details')!;
  expect(details).toHaveAttribute('open');
  expect(details.querySelector('mark')?.textContent).toBe(passage);
  expect(details).toHaveTextContent(prefix + passage + suffix);
  expect(details).toHaveTextContent('시작 연구');
  expect(details).toHaveTextContent('후속 연구');
  expect(details).toHaveTextContent('후속 검증');
  expect(api.post).toHaveBeenCalledTimes(1);
});

it('keeps uncertainty visible and does not label a conflicting selection as supporting evidence', async () => {
  const payload = versionTwo();
  payload.metadata.evidence[0].signal = 'uncertain';
  payload.metadata.review_reasons = ['mixed_evidence', 'private-marker'];
  payload.answer = [{ paper_key: resultKey, quote: passage }];
  await showEvidence(payload);
  expect(await screen.findByText('불확실한 표현')).toBeVisible();
  expect(screen.queryByText(/초록 근거|private-marker/)).not.toBeInTheDocument();
  expect(screen.getByText(/일부 초록에 부정적이거나 불확실한 표현/)).toBeVisible();
});

it('preserves a checked answer and shows context without a graph hop', async () => {
  const payload = versionTwo();
  const sentence = '실험에서 검색 정확도가 개선되었다.';
  payload.papers = [{ ...payload.papers[1], graph_path: [], abstract: sentence }];
  payload.metadata.review_reasons = [];
  payload.metadata.answer_status = 'extractive';
  payload.metadata.evidence = [{ ...finding, path: [], excerpt: sentence,
    signal: 'unmarked', start: 0, end: [...sentence].length }];
  payload.answer = [{ paper_key: resultKey, quote: sentence }];
  await showEvidence(payload);
  expect(await screen.findByText(/초록 근거/)).toBeVisible();
  expect(screen.getByText('초록 문맥')).toBeVisible();
  expect(screen.queryByText('답변을 보류했습니다')).not.toBeInTheDocument();
});

it.each([
  ['UTF-16 offsets', { start: prefix.length, end: (prefix + passage).length }],
  ['negative offset', { start: -1 }],
  ['overrun', { end: 1000 }],
  ['fractional offset', { start: 0.1 }],
  ['inconsistent path', { path: [] }],
  ['unknown signal', { signal: 'invented' }],
  ['wrong paper', { paper_key: 'foreign-paper' }],
  ['stale excerpt', { excerpt: 'injected content' }],
])('rejects a forged passage with %s', async (_, replacement) => {
  const payload = versionTwo();
  Object.assign(payload.metadata.evidence[0], replacement);
  await showEvidence(payload);
  expect(await screen.findByText(/탐색을 완료하지 못했습니다/)).toBeVisible();
  expect(screen.queryByText('초록 문맥과 탐색 경로')).not.toBeInTheDocument();
  expect(screen.queryByText(/injected content/)).not.toBeInTheDocument();
});

it('rejects a broken path even when the evidence copies it', async () => {
  const payload = versionTwo();
  const invalid = [{ ...path[0], to: sourceKey }];
  payload.metadata.evidence[0].path = invalid;
  Object.assign(payload.papers[1], { graph_path: invalid });
  await showEvidence(payload);
  expect(await screen.findByText(/탐색을 완료하지 못했습니다/)).toBeVisible();
});

it('does not promote a shortened v2 quote even when it appears in an unmarked span', async () => {
  const payload = versionTwo();
  payload.metadata.review_reasons = [];
  payload.metadata.answer_status = 'extractive';
  payload.metadata.evidence[0].signal = 'unmarked';
  payload.answer = [{ paper_key: resultKey, quote: '유의한 개선이 나타나' }];
  await showEvidence(payload);
  expect(await screen.findByText(/후보만 표시합니다/)).toBeVisible();
  expect(screen.queryByText(/초록 근거/)).not.toBeInTheDocument();
  expect(screen.getByText(passage, { selector: 'blockquote' })).toBeVisible();
});

it('restores the previous reading position and open context after editing and a failed resubmission', async () => {
  await showEvidence(versionTwo());
  const filter = await screen.findByRole('checkbox', { name: '주의 문장만' });
  fireEvent.click(filter);
  fireEvent.click(screen.getByText('초록 문맥과 탐색 경로'));
  expect(await screen.findByText(passage, { selector: 'mark' })).toBeVisible();
  const panels = () => [
    document.querySelector<HTMLElement>('.gr-workspace')!,
    screen.getByRole('complementary', { name: '질문과 탐색 과정' }),
    screen.getByRole('region', { name: '심층 탐색 결과' }),
  ];
  const offsets = [82, 21, 154];
  panels().forEach((node, i) => { node.scrollTop = offsets[i]; });
  await click('질문 수정');
  fireEvent.change(screen.getByLabelText('외부에 보낼 공개 질문'), { target: { value: '재검토 요청' } });
  await click('질문 전송 및 탐색');
  expect(await screen.findByRole('alert')).toHaveTextContent('다시 시도');
  await click('결과로 돌아가기');
  expect(screen.getByRole('checkbox', { name: '주의 문장만' })).toBeChecked();
  expect(screen.getByText('초록 문맥과 탐색 경로').closest('details')).toHaveAttribute('open');
  expect(panels().map(node => node.scrollTop)).toEqual(offsets);
  const edit = screen.getByRole('button', { name: '질문 수정' });
  expect(edit.closest('.gr-head')).not.toBeNull();
  expect(edit).toHaveFocus();
  expect(screen.queryByRole('heading', { name: '시작 연구' })).toBeNull();
  expect(api.post).toHaveBeenCalledTimes(2);
});

it('restores long question and trace choices, then resets every control on a new successful submission', async () => {
  const long = '공개 자료에서 그래프 검색의 근거를 비교해 줘. '.repeat(6).trim();
  vi.mocked(api.post).mockResolvedValue({ data: versionTwo() });
  render(view());
  await click('심층 탐색');
  fireEvent.change(screen.getByLabelText('외부에 보낼 공개 질문'), { target: { value: long } });
  await click('질문 전송 및 탐색');
  await click('질문 전체 보기');
  const trail = document.querySelector<HTMLDetailsElement>('.gr-trail')!;
  expect(trail.open).toBe(true);
  fireEvent.click(trail.querySelector('summary')!);
  fireEvent.click(screen.getByRole('checkbox', { name: '주의 문장만' }));
  fireEvent.click(screen.getByText('초록 문맥과 탐색 경로'));
  expect(await screen.findByText(passage, { selector: 'mark' })).toBeVisible();
  await click('질문 수정');
  await click('결과로 돌아가기');
  expect(screen.getByRole('button', { name: '질문 접기' })).toHaveAttribute('aria-expanded', 'true');
  expect(document.querySelector('.gr-trail')).not.toHaveAttribute('open');
  await click('질문 수정');
  await click('질문 전송 및 탐색');
  expect(await screen.findByRole('button', { name: '질문 전체 보기' })).toHaveAttribute('aria-expanded', 'false');
  expect(screen.getByRole('checkbox', { name: '주의 문장만' })).not.toBeChecked();
  expect(document.querySelector('.gr-trail')).toHaveAttribute('open');
  expect(screen.getByText('초록 문맥과 탐색 경로').closest('details')).not.toHaveAttribute('open');
  expect(api.post).toHaveBeenCalledTimes(2);
});

it('describes the result and review warning when moving keyboard focus to the submitted question', async () => {
  await showEvidence(versionTwo());
  const title = await screen.findByRole('heading', { name: '검색 질문' });
  expect(title).toHaveFocus();
  expect(title).toHaveAccessibleDescription(/답변을 보류했습니다.*부정.*후보 논문 2편/);
  await click('질문 수정');
  expect(screen.getByLabelText('외부에 보낼 공개 질문')).toHaveFocus();
});

it('closes account-scoped results and cancels a stale in-flight response on cross-tab account changes', async () => {
  let owner = 'reader-a';
  vi.stubGlobal('localStorage', { getItem: (key: string) => key === 'username' ? owner : null });
  try {
    let finish!: () => void;
    const post = vi.mocked(api.post).mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve({ data: versionTwo() });
    }));
    render(view());
    await click('심층 탐색');
    fireEvent.change(screen.getByLabelText('외부에 보낼 공개 질문'), { target: { value: '이전 계정 질문 초안' } });
    await click('질문 전송 및 탐색');
    owner = 'reader-b';
    await act(async () => window.dispatchEvent(new StorageEvent('storage', { key: 'username' })));
    expect(post.mock.calls[0][2]?.signal?.aborted).toBe(true);
    expect(screen.queryByRole('dialog')).toBeNull();
    await act(async () => finish());
    await click('심층 탐색');
    expect(screen.getByLabelText('외부에 보낼 공개 질문')).not.toHaveValue('이전 계정 질문 초안');
    expect(screen.queryByText('답변을 보류했습니다')).toBeNull();
    expect(api.get).toHaveBeenCalledTimes(2);
  } finally {
    vi.unstubAllGlobals();
  }
});

it('keeps a cancelled retry from replacing a later result and dismisses stale feedback on edit', async () => {
  let finish!: () => void;
  const post = vi.mocked(api.post)
    .mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve({ data: versionTwo() });
    }))
    .mockResolvedValueOnce({ data });
  render(view());
  await click('심층 탐색');
  await click('질문 전송 및 탐색');
  expect(await screen.findByRole('button', { name: '탐색 취소' })).toHaveFocus();
  await click('탐색 취소');
  const field = screen.getByLabelText('외부에 보낼 공개 질문');
  expect(field).toHaveFocus();
  expect(field).toHaveAccessibleDescription(/탐색을 취소했습니다/);
  fireEvent.change(field, { target: { value: '새로운 응답' } });
  expect(field).not.toHaveAccessibleDescription(/탐색을 취소했습니다/);
  await click('질문 전송 및 탐색');
  const title = await screen.findByRole('heading', { name: '새로운 응답' });
  await act(async () => finish());
  expect(title).toHaveAccessibleDescription(/초록에서 근거를 찾았습니다/);
  expect(screen.queryByText('답변을 보류했습니다')).toBeNull();
  expect(post).toHaveBeenCalledTimes(2);
});

it('returns focus to the submitted draft with a safe failure notice for keyboard retry', async () => {
  render(view());
  await click('심층 탐색');
  await click('질문 전송 및 탐색');
  expect(await screen.findByRole('alert')).toHaveTextContent('탐색을 완료하지 못했습니다');
  const field = screen.getByLabelText('외부에 보낼 공개 질문');
  expect(field).toHaveFocus();
  expect(field).toHaveValue('검색 질문');
  expect(field).toHaveAccessibleDescription(/탐색을 완료하지 못했습니다.*자동 저장하지 않습니다/);
  expect(screen.queryByText(/private details/)).toBeNull();
});
