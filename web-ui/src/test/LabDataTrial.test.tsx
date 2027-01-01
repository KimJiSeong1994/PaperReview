import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import LabDataTrial from '../components/home/LabDataTrial';

it('routes at the exact score boundary and measures fallback separately from changes', () => {
  render(<LabDataTrial tool="runs" />);
  const limit = screen.getByRole('slider', { name: '초록 포함 임계값' });
  const summary = screen.getByRole('status');
  expect(summary).toHaveTextContent('3/5 → 5/5');
  expect(summary).toHaveTextContent('제목만 2건');
  fireEvent.change(limit, { target: { value: '45' } });
  expect(summary).toHaveTextContent('3/5 → 4/5');
  expect(summary).toHaveTextContent('개선 2건');
  expect(summary).toHaveTextContent('하락 1건');
  fireEvent.change(limit, { target: { value: '100' } });
  expect(summary).toHaveTextContent('3/5 → 3/5');
  expect(summary).toHaveTextContent('제목만 5건');
});

it('ranks matching papers by distinct query terms, excludes zero hits and retains inputs', () => {
  const { rerender } = render(<LabDataTrial tool="benchmarks" />);
  const query = screen.getByRole('textbox', { name: '검색어' });
  const count = screen.getByRole('combobox', { name: '상위 문헌 수' });
  const first = within(screen.getAllByRole('row')[1]);
  expect(first.getAllByRole('cell')[0]).toHaveTextContent('산림 변화');
  expect(first.getAllByRole('cell')[1]).toHaveTextContent('농업 기상');
  fireEvent.change(count, { target: { value: '1' } });
  expect(screen.getAllByRole('row')).toHaveLength(2);
  fireEvent.change(query, { target: { value: '가뭄 가뭄' } });
  expect(screen.getByRole('table')).toHaveTextContent('농업 기상');
  expect(screen.getByRole('table')).not.toHaveTextContent('산림 변화');
  rerender(<LabDataTrial tool="runs" />);
  rerender(<LabDataTrial tool="benchmarks" />);
  expect(screen.getByRole('textbox', { name: '검색어' })).toHaveValue('가뭄 가뭄');
  expect(screen.getByRole('combobox')).toHaveValue('1');
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '***' } });
  expect(screen.queryByRole('table')).toBeNull();
  expect(screen.getByRole('status')).toHaveTextContent('검색어');
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '없는문자열' } });
  expect(screen.getByRole('status')).toHaveTextContent('일치하는 문헌이 없습니다');
});

it('recalculates both methods on paired rows, shows per-row errors and keeps pasted text local', () => {
  const { rerender } = render(<LabDataTrial tool="replay" />);
  const field = screen.getByRole('textbox', { name: '정답과 예측 표' });
  expect(screen.getByRole('status')).toHaveTextContent('3/5 → 4/5');
  const tsv = 'id\texpected\tbaseline\tcandidate\nq1\tA\tA\tB\nq2\tB\tC\tB';
  fireEvent.change(field, { target: { value: tsv } });
  expect(screen.getByRole('status')).toHaveTextContent('1/2 → 1/2');
  expect(screen.getByRole('row', { name: /q1/ })).toHaveTextContent('하락');
  expect(screen.getByRole('row', { name: /q2/ })).toHaveTextContent('개선');
  rerender(<LabDataTrial tool="benchmarks" />);
  rerender(<LabDataTrial tool="replay" />);
  expect(screen.getByRole('textbox')).toHaveValue(tsv);
});

it.each([
  ['id,expected,baseline,candidate\nQ1,A,B,B\nQ1,A,A,A', '중복'],
  ['id,expected,baseline,candidate\nQ1,A,B,', '4개'],
  ['id,expected,baseline,candidate\nQ1,A,"B",B', '따옴표'],
  ['id,expected,baseline,candidate\nQ1,A,B,B,C', '4개'],
  ['id,expected,baseline,candidate', '50행'],
  ['id|expected|baseline|candidate\nQ1,A,B,B', '첫 줄'],
  ['id,expected,candidate,baseline\nQ1,A,B,B', '첫 줄'],
  ['id,expected,baseline,candidate\n' + 'Q1,A,A,A\n'.repeat(51), '50행'],
])('rejects invalid tables without partial results (%#)', (value, expected) => {
  render(<LabDataTrial tool="replay" />);
  fireEvent.change(screen.getByRole('textbox'), { target: { value } });
  expect(screen.getByRole('alert')).toHaveTextContent(expected);
  expect(screen.queryByRole('table')).toBeNull();
});

it('labels the original policy and compares a frozen routing snapshot without silently following the slider', () => {
  const onDraft = vi.fn();
  const onNavigate = vi.fn();
  const { rerender } = render(<LabDataTrial tool="runs" onDraft={onDraft} onNavigate={onNavigate} />);
  expect(onDraft).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '재평가로 가져가기' }));
  expect(onNavigate).toHaveBeenCalledWith('replay');
  expect(onDraft).toHaveBeenLastCalledWith(expect.objectContaining({ source: '임계값 60 적용', cutoff: 60 }));
  rerender(<LabDataTrial tool="replay" onDraft={onDraft} />);
  expect(screen.getByRole('status')).toHaveTextContent('3/5 → 5/5');
  expect(screen.getByText('임계값 60 적용')).toBeVisible();
  rerender(<LabDataTrial tool="runs" onDraft={onDraft} />);
  fireEvent.change(screen.getByRole('slider'), { target: { value: '100' } });
  rerender(<LabDataTrial tool="replay" onDraft={onDraft} />);
  expect(screen.getByRole('status')).toHaveTextContent('3/5 → 5/5');
  expect(screen.getByText('임계값 60 적용')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '임계값 100 적용' }));
  expect(screen.getByRole('status')).toHaveTextContent('3/5 → 3/5');
  fireEvent.click(screen.getByRole('button', { name: '기본 예제 복원' }));
  expect(screen.getByRole('status')).toHaveTextContent('3/5 → 4/5');
  expect(screen.getByText(/모든 질문에서 초록/)).toBeVisible();
});

it('asks before replacing edited predictions and keeps them if cancelled', () => {
  const onDraft = vi.fn();
  const onNavigate = vi.fn();
  const { rerender } = render(<LabDataTrial tool="replay" onDraft={onDraft} />);
  const text = 'id,expected,baseline,candidate\nuser,A,C,A';
  fireEvent.change(screen.getByRole('textbox'), { target: { value: text } });
  expect(onDraft).toHaveBeenLastCalledWith(expect.objectContaining({ pasted: text, source: '직접 편집' }));
  fireEvent.click(screen.getByRole('button', { name: '임계값 60 적용' }));
  fireEvent.click(screen.getByRole('button', { name: '기본 예제 복원' }));
  expect(screen.getAllByRole('group', { name: '편집한 표 교체' })).toHaveLength(1);
  expect(screen.getByRole('alert')).toHaveTextContent('기본 예제 복원');
  fireEvent.click(screen.getByRole('button', { name: '취소' }));
  expect(screen.getByRole('textbox')).toHaveValue(text);
  expect(onDraft).toHaveBeenCalledTimes(1);
  rerender(<LabDataTrial tool="runs" onDraft={onDraft} onNavigate={onNavigate} />);
  fireEvent.click(screen.getByRole('button', { name: '재평가로 가져가기' }));
  expect(onNavigate).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '표 교체' }));
  expect(onNavigate).toHaveBeenCalledWith('replay');
  expect(onDraft).toHaveBeenCalledTimes(2);
});

it('distinguishes aggregate results and project inputs, links errors, and never offers downloads on invalid rows', () => {
  render(<LabDataTrial tool="replay" />);
  const text = screen.getByRole('textbox');
  for (const [value, message] of [
    ['회차,제목만(%),제목과 초록(%)\n1,77,80', '회차별'],
    ['query_id,dataset_version,split,question_type,reference\nq1,v1,test,trial,A', '프로젝트'],
    ['id,expected,baseline,candidate\n' + 'a'.repeat(129) + ',A,B,C', '128'],
  ]) {
    fireEvent.change(text, { target: { value } });
    expect(text).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('alert')).toHaveTextContent(message);
    expect(screen.queryByRole('button', { name: '정답 JSON' })).toBeNull();
  }
});

it('reports the full draft only on changes and only downloads an explicit pair of versioned JSON files', async () => {
  const onDraft = vi.fn();
  const { rerender } = render(<LabDataTrial tool="benchmarks" onDraft={onDraft} />);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '가뭄' } });
  fireEvent.change(screen.getByRole('combobox'), { target: { value: '4' } });
  expect(onDraft).toHaveBeenLastCalledWith(expect.objectContaining({ query: '가뭄', depth: 4, cutoff: 60 }));
  rerender(<LabDataTrial tool="replay" onDraft={onDraft} />);
  const blobs: Blob[] = [];
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  const oldUrl = URL;
  class TestUrl extends oldUrl {
    static createObjectURL(blob: Blob) { blobs.push(blob); return 'blob:test'; }
    static revokeObjectURL() {}
  }
  vi.stubGlobal('URL', TestUrl);
  try {
    fireEvent.click(screen.getByText('프로젝트용 파일 받기'));
    expect(click).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '정답 JSON' }));
    fireEvent.click(screen.getByRole('button', { name: '예측 JSON' }));
    expect(click).toHaveBeenCalledTimes(2);
    const read = (blob: Blob) => new Promise<string>(resolve => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.readAsText(blob);
    });
    const [ref, pred] = (await Promise.all(blobs.map(read))).map(raw => JSON.parse(raw));
    expect(ref).toHaveLength(5);
    expect(pred).toHaveLength(5);
    expect(ref[0]).toMatchObject({ query_id: 'Q1', split: 'example', reference: 'B', question_type: 'example' });
    expect(pred[0]).toEqual({ query_id: 'Q1', dataset_version: ref[0].dataset_version, split: 'example', baseline: 'A', candidate: 'B' });
    expect(ref[0].dataset_version).toMatch(/^lab-example-/);
    expect(onDraft).toHaveBeenCalledTimes(2);
    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: 'id,expected,baseline,candidate\n001,=formula,-1,B' },
    });
    fireEvent.click(screen.getByRole('button', { name: '정답 JSON' }));
    const edited = JSON.parse(await read(blobs[2]));
    expect(edited[0].dataset_version).not.toEqual(ref[0].dataset_version);
    expect(edited[0]).toMatchObject({ query_id: '001', reference: '=formula' });
  } finally {
    click.mockRestore();
    vi.unstubAllGlobals();
  }
});
