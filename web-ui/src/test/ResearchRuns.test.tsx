import { useState } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api/base';
import type { Notebook } from '../api/projectWorkspace';
import type { SearchRun } from '../api/researchAgent';
import ResearchRuns from '../components/home/ResearchRuns';

vi.mock('../api/base', () => ({ api: { get: vi.fn(), post: vi.fn() } }));
const url = '/api/me/research-projects/p/workspace/agent/runs';
const book: Notebook = { revision: 1, cards: [], comparison: [], documents: [], decisions: [],
  hypothesis: '', baseline: '', controls: '', success_criteria: '' };
const updated = vi.fn();
const draft: SearchRun = {
  id: 'id1', status: 'draft', revision: 1, created_at: '2027-01-01', updated_at: '2027-01-01',
  details: {
    version: 1, evaluator: 'offline-routing-v1', program: {
      title: '탐색 예시', baseline: 'Dense', candidate: 'Graph', model_version: '8B', router_version: 'R1',
      thresholds: ['0.4', '0.8'], strategy: 'adaptive', minimum_gain: '1', max_null_drop: '1',
      max_latency_increase: '10', max_candidates: 2, patience: 2, max_seconds: 30, max_evaluations: 10,
    },
    manifest: { explore_count: 3, confirm_count: 2, dataset_version: 'v1', reference_sha256: 'ref', predictions_sha256: 'pred' },
    trials: [], events: [], best_threshold: null, confirmation: null, phase: 'explore', recorded: false,
    draft_expires_at: '2027-01-02', deadline_at: null, reason: '', evaluated_rows: 0,
  },
};
function Harness({ dirty = false }: { dirty?: boolean }) {
  const [rail, setRail] = useState<HTMLDivElement | null>(null);
  const [bar, setBar] = useState<HTMLDivElement | null>(null);
  return <><div ref={setRail} /><ResearchRuns id="p" book={book} rail={rail} bar={bar} dirty={dirty}
    updated={updated} onBusy={vi.fn()} openPlan={vi.fn()} /><div ref={setBar} /></>;
}

function list(...runs: SearchRun[]) {
  vi.mocked(api.get).mockResolvedValue({ data: { runs } });
}

describe('bounded offline runs', () => {
  beforeEach(() => { vi.resetAllMocks(); });
  it('creates the sample only on request and protects work in progress', async () => {
    list();
    render(<Harness />);
    fireEvent.change(await screen.findByLabelText('실험 이름'), { target: { value: '진행 중인 실험' } });
    fireEvent.click(screen.getByText('예시 채우기'));
    fireEvent.click(screen.getByText('취소'));
    expect(screen.getByLabelText('실험 이름')).toHaveValue('진행 중인 실험');
    fireEvent.click(screen.getByText('예시 채우기'));
    fireEvent.click(screen.getByText('예시로 교체'));
    expect(screen.getByText('실행 조건 검토')).toBeEnabled();
    expect(api.post).not.toHaveBeenCalled();
  });
  it('does not start a draft automatically and only sends the approved server version', async () => {
    list(draft);
    render(<Harness />);
    const start = await screen.findByText('승인하고 실행');
    expect(api.get).toHaveBeenCalledWith(url, expect.anything());
    expect(api.post).not.toHaveBeenCalled();
    const running: SearchRun = { ...draft, status: 'running', details: { ...draft.details, version: 2 } };
    list(running);
    vi.mocked(api.post).mockResolvedValue({ data: { run: running } });
    fireEvent.click(start);
    await screen.findByText('일시정지', { selector: 'button' });
    expect(api.post).toHaveBeenCalledWith(url + '/id1/start', { revision: 1, confirm: true, version: 1 });
    fireEvent.click(screen.getByText('중단'));
    fireEvent.click(screen.getByText('취소'));
    expect(api.post).toHaveBeenCalledTimes(1);
    const paused: SearchRun = { ...running, status: 'paused', details: { ...running.details, version: 3 } };
    list(paused);
    vi.mocked(api.post).mockResolvedValue({ data: { run: paused } });
    fireEvent.click(screen.getByText('일시정지'));
    await screen.findByText('재개');
    expect(api.post).toHaveBeenLastCalledWith(url + '/id1/pause', { revision: 1, confirm: true, version: 2 });
    expect(updated).not.toHaveBeenCalled();
  });
  it('preserves the stop action on stale drafts while refusing to start them', async () => {
    list({ ...draft, revision: 0 });
    render(<Harness />);
    expect(await screen.findByText('승인하고 실행')).toBeDisabled();
    fireEvent.click(screen.getByText('중단'));
    expect(api.post).not.toHaveBeenCalled();
    const stopped: SearchRun = { ...draft, status: 'stopped' };
    list(stopped);
    vi.mocked(api.post).mockResolvedValue({ data: { run: stopped } });
    fireEvent.click(screen.getByText('중단 확인'));
    await waitFor(() => expect(screen.queryByText('재개')).toBeNull());
    expect(api.post).toHaveBeenCalledWith(url + '/id1/stop', { revision: 1, confirm: true, version: 1 });
  });
  it('distinguishes a failed confirmation from a successful exploration and never adopts', async () => {
    const result = { threshold: '0.8', count: 2, routed: 1, baseline_correct: 2, candidate_correct: 1,
      delta: '-50%p', null_delta: '0%p', latency_change: '+5%', candidate_ms: '105', baseline_ms: '100',
      verdict: 'missed' as const, reasons: ['확인 표본 개선 미달'] };
    const done: SearchRun = { ...draft, status: 'completed', details: { ...draft.details, phase: 'confirm',
      best_threshold: '0.8', confirmation: result, trials: [{ ...result, delta: '+33.33%p', verdict: 'met',
        kept: true, rationale: '중앙값', reasons: [] }] } };
    list(done);
    render(<Harness />);
    expect(await screen.findByText('판정 보류')).toBeVisible();
    expect(screen.getByText('+33.33%p')).toBeVisible();
    expect(screen.getByText('확인 표본 개선 미달')).toBeVisible();
    expect(api.post).not.toHaveBeenCalled();
    const saved = { ...done, details: { ...done.details, recorded: true } };
    list(saved);
    vi.mocked(api.post).mockResolvedValue({ data: { run: saved, workspace: book } });
    fireEvent.click(screen.getByText('판단 이력에 기록'));
    await screen.findByText('판단 이력 보기');
    expect(updated).toHaveBeenCalledOnce();
    expect(api.post).toHaveBeenCalledWith(url + '/id1/record', { revision: 1, confirm: true, version: 1 });
  });
});
