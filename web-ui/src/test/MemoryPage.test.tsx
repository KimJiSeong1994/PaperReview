import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import MemoryPage from '../components/MemoryPage';
import {
  fetchSoul, forgetAllMemories, forgetConversationMemories, forgetMemory, saveSettings, saveUserMd,
  type Memory, type Soul,
} from '../api/memory';

vi.mock('../components/home/HomeSidebar', () => ({ default: () => null }));
vi.mock('../api/memory', () => ({
  fetchSoul: vi.fn(), saveUserMd: vi.fn(), forgetMemory: vi.fn(),
  forgetConversationMemories: vi.fn(), forgetAllMemories: vi.fn(), saveSettings: vi.fn(),
}));

const memory = (id: string, more: Partial<Memory> = {}): Memory => ({
  id, kind: 'preference', text: `기억 ${id}`, created_at: '2026-12-01T10:00:00+00:00', hits: 7,
  source_conversation_id: 'c1', source_title: '검색 증강 상담', ...more,
});
const soul: Soul = {
  user_md: '대학원생', markdown: '# USER.md\n대학원생\n\n# MEMORY.md\n- 기억 a\n',
  memories: [
    memory('a'),
    memory('b', { kind: 'topic', created_at: '2026-12-02T10:00:00+00:00' }),
    memory('c', { kind: 'paper', source_conversation_id: 'c2', source_title: null }),
    memory('d', { kind: 'fact', source_conversation_id: null, source_title: null }),
    memory('e', { kind: 'research' }),
    memory('f', { kind: 'interest' }),
  ],
};
const httpError = (status: number) => Object.assign(new Error('http'), { isAxiosError: true, response: { status } });

const open = () => render(<MemoryRouter><MemoryPage /></MemoryRouter>);
const loaded = () => screen.findByRole('heading', { name: '기억한 것(MEMORY.md)' });
const dialog = () => screen.getByRole('dialog', { hidden: true });
const press = (name: string) => fireEvent.click(within(dialog()).getByRole('button', { name, hidden: true }), { detail: 1 });
const row = (text: string) => screen.getByText(text).closest('li')!;
const deleteRow = (text: string) => fireEvent.click(within(row(text)).getByRole('button', { name: '지우기' }));

beforeEach(() => {
  vi.mocked(fetchSoul).mockReset().mockResolvedValue(soul);
  vi.mocked(saveUserMd).mockReset();
  vi.mocked(saveSettings).mockReset();
  vi.mocked(forgetMemory).mockReset().mockResolvedValue();
  vi.mocked(forgetConversationMemories).mockReset().mockResolvedValue();
  vi.mocked(forgetAllMemories).mockReset().mockResolvedValue();
});
afterEach(() => { vi.restoreAllMocks(); });

it('shows every kind with its date, grouped by source, newest group first, and no settings switch', async () => {
  open();
  await loaded();
  for (const label of ['선호', '관심 주제', '논문', '사실', '연구 내용', '관심 분야']) {
    expect(screen.getByText(new RegExp(`^${label} ·`))).toBeVisible();
  }
  expect(screen.getAllByRole('heading', { level: 3 }).map(h => h.textContent))
    .toEqual(['검색 증강 상담', '제목을 확인할 수 없는 대화', '출처 대화 없음']);
  expect(screen.getByRole('link', { name: '검색 증강 상담' })).toHaveAttribute('href', '/c/c1');
  expect(row('기억 a').querySelector('time')).toHaveAttribute('title', new Date(soul.memories[0].created_at).toLocaleString('ko-KR'));
  expect(screen.getByText('6건')).toBeVisible();
  // The source-less group has no group delete.
  expect(screen.getAllByRole('button', { name: '이 대화에서 기억한 것 지우기' })).toHaveLength(2);
  expect(screen.queryByRole('checkbox')).toBeNull();
  expect(screen.queryByRole('switch')).toBeNull();
});

it('renders a response from an older server without the source fields', async () => {
  vi.mocked(fetchSoul).mockResolvedValue({
    ...soul, memories: [{ id: 'old', kind: 'fact', text: '옛 기억', created_at: '2026-12-01T00:00:00+00:00', hits: 1 }],
  });
  open();
  expect(await screen.findByRole('heading', { name: '출처 대화 없음' })).toBeVisible();
  expect(screen.getByText('옛 기억')).toBeVisible();
  expect(screen.queryByRole('button', { name: '이 대화에서 기억한 것 지우기' })).toBeNull();
});

it('shows tags and markdown literally', async () => {
  const text = '<img src=x onerror=alert(1)> **굵게** [링크](http://example.com)';
  vi.mocked(fetchSoul).mockResolvedValue({ ...soul, memories: [memory('x', { text, source_title: '<b>제목</b>' })] });
  const { container } = open();
  expect(await screen.findByText(text)).toBeVisible();
  expect(screen.getByRole('link', { name: '<b>제목</b>' })).toBeVisible();
  expect(container.querySelector('img, strong, b')).toBeNull();
});

it('tells a failed load from an empty list and retries', async () => {
  vi.mocked(fetchSoul).mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ user_md: '', memories: [], markdown: '' });
  open();
  expect(screen.getByText('기억을 불러오는 중…')).toBeVisible();
  expect(await screen.findByRole('alert')).toHaveTextContent('기억을 불러오지 못했어요.');
  expect(screen.queryByText(/아직 기억한 것이 없어요/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
  expect(await screen.findByText('아직 기억한 것이 없어요. 대화하면 여기에 쌓여요.')).toBeVisible();
});

it('deletes one memory only after confirmation and ignores a double-click', async () => {
  open();
  await loaded();
  deleteRow('기억 a');
  expect(within(dialog()).getByText('이 기억을 지울까요? 되돌릴 수 없어요.')).toBeInTheDocument();
  expect(within(dialog()).getByRole('button', { name: '취소', hidden: true })).toHaveFocus();
  fireEvent.click(within(dialog()).getByRole('button', { name: '지우기', hidden: true }), { detail: 2 });
  press('취소');
  expect(forgetMemory).not.toHaveBeenCalled();
  expect(screen.queryByRole('dialog', { hidden: true })).toBeNull();

  deleteRow('기억 a');
  press('지우기');
  await waitFor(() => expect(screen.queryByRole('dialog', { hidden: true })).toBeNull());
  expect(forgetMemory).toHaveBeenCalledExactlyOnceWith('a');
  expect(fetchSoul).toHaveBeenCalledTimes(2);
  expect(screen.getByText('지웠어요.')).toHaveAttribute('role', 'status');
  expect(screen.getByRole('heading', { name: '기억한 것(MEMORY.md)' })).toHaveFocus();
});

it('deletes a conversation group only after confirmation', async () => {
  open();
  await loaded();
  fireEvent.click(screen.getAllByRole('button', { name: '이 대화에서 기억한 것 지우기' })[0]);
  expect(within(dialog()).getByText(/이 대화에서 기억한 4건을 지울까요\?/)).toBeInTheDocument();
  expect(forgetConversationMemories).not.toHaveBeenCalled();
  press('4건 지우기');
  await waitFor(() => expect(forgetConversationMemories).toHaveBeenCalledExactlyOnceWith('c1'));
});

it('forgets everything only after confirmation and drops the unsaved introduction', async () => {
  open();
  await loaded();
  const field = screen.getByRole('textbox');
  fireEvent.change(field, { target: { value: '고치던 글' } });
  fireEvent.click(screen.getByRole('button', { name: '전부 잊기' }));
  expect(within(dialog()).getByText('내 소개와 기억 6건을 모두 지울까요? 대화는 그대로 남아요.')).toBeInTheDocument();
  expect(forgetAllMemories).not.toHaveBeenCalled();
  vi.mocked(fetchSoul).mockResolvedValue({ user_md: '', memories: [], markdown: '' });
  press('전부 잊기');
  await waitFor(() => expect(screen.getByRole('textbox')).toHaveValue(''));
  expect(forgetAllMemories).toHaveBeenCalledOnce();
});

it('clears the save failure once everything is forgotten', async () => {
  vi.mocked(saveUserMd).mockRejectedValue(new Error('offline'));
  open();
  await loaded();
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '새 글' } });
  fireEvent.click(screen.getByRole('button', { name: '저장' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('저장하지 못했어요.');
  fireEvent.click(screen.getByRole('button', { name: '전부 잊기' }));
  press('전부 잊기');
  await waitFor(() => expect(screen.queryByRole('dialog', { hidden: true })).toBeNull());
  expect(screen.queryByText(/저장하지 못했어요/)).toBeNull();
});

it('cannot forget everything while a save is in flight', async () => {
  let finish!: (stored: string) => void;
  vi.mocked(saveUserMd).mockReturnValue(new Promise(resolve => { finish = resolve; }));
  open();
  await loaded();
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '새 글' } });
  fireEvent.click(screen.getByRole('button', { name: '저장' }));
  expect(screen.getByRole('button', { name: '전부 잊기' })).toBeDisabled();
  finish('새 글');
  await waitFor(() => expect(screen.getByRole('button', { name: '전부 잊기' })).toBeEnabled());
});

it('reports a failed delete and keeps the dialog for another try', async () => {
  vi.mocked(forgetMemory).mockRejectedValueOnce(httpError(503));
  open();
  await loaded();
  deleteRow('기억 a');
  press('지우기');
  await waitFor(() => expect(dialog()).toHaveTextContent('지우지 못했어요. 잠시 후 다시 시도해 주세요.'));
  expect(fetchSoul).toHaveBeenCalledTimes(1);
  press('지우기');
  await waitFor(() => expect(forgetMemory).toHaveBeenCalledTimes(2));
});

it('shows a failure when the group delete is missing on the server (404)', async () => {
  vi.mocked(forgetConversationMemories).mockRejectedValue(httpError(404));
  open();
  await loaded();
  fireEvent.click(screen.getAllByRole('button', { name: '이 대화에서 기억한 것 지우기' })[0]);
  press('4건 지우기');
  await waitFor(() => expect(dialog()).toHaveTextContent('지우지 못했어요. 잠시 후 다시 시도해 주세요.'));
  expect(screen.queryByText('지웠어요.')).toBeNull();
  expect(fetchSoul).toHaveBeenCalledTimes(1);
});

it('treats 404 as already gone: reloads without an error', async () => {
  vi.mocked(forgetMemory).mockRejectedValue(httpError(404));
  open();
  await loaded();
  deleteRow('기억 a');
  vi.mocked(fetchSoul).mockResolvedValue({ ...soul, memories: soul.memories.slice(1) });
  press('지우기');
  await waitFor(() => expect(screen.queryByText('기억 a')).toBeNull());
  expect(screen.queryByRole('dialog', { hidden: true })).toBeNull();
  expect(screen.queryByRole('alert')).toBeNull();
});

it('keeps the typed introduction when saving fails, then shows the stored text', async () => {
  vi.mocked(saveUserMd).mockRejectedValueOnce(new Error('offline')).mockResolvedValue('b 연구');
  open();
  await loaded();
  const field = screen.getByRole('textbox');
  fireEvent.change(field, { target: { value: '<b> 연구' } });
  fireEvent.click(screen.getByRole('button', { name: '저장' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('저장하지 못했어요. 잠시 후 다시 시도해 주세요.');
  expect(field).toHaveValue('<b> 연구');
  vi.mocked(fetchSoul).mockResolvedValue({ ...soul, user_md: 'b 연구' });
  fireEvent.click(screen.getByRole('button', { name: '저장' }));
  await waitFor(() => expect(screen.getByRole('textbox')).toHaveValue('b 연구'));
  expect(screen.getByText('저장했어요. <와 >는 저장되지 않아요.')).toBeVisible();
  expect(saveUserMd).toHaveBeenLastCalledWith('<b> 연구');
  expect(screen.getByText('4 / 2,000')).toBeVisible();
});

it('downloads the markdown of the response as a text file', async () => {
  const blobs: Blob[] = [];
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: (blob: Blob) => { blobs.push(blob); return 'blob:x'; }, revokeObjectURL: vi.fn() }));
  let filename = '';
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { filename = this.download; });
  open();
  await loaded();
  fireEvent.click(screen.getByRole('button', { name: '내려받기' }));
  expect(filename).toBe('집현전-내-기억.txt');
  const content = await new Promise(resolve => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.readAsText(blobs[0]);
  });
  expect(content).toBe(soul.markdown);
  expect(blobs[0].type).toBe('text/plain;charset=utf-8');
});

const withSettings = (auto_learn: boolean, updated_at: string | null = null, more: Partial<Soul> = {}): Soul =>
  ({ ...soul, settings: { auto_learn, updated_at }, ...more });
const learning = () => screen.getByRole('checkbox', { name: '자동 학습' });

it.each([true, false])('reflects the server value of the switch (%s)', async value => {
  vi.mocked(fetchSoul).mockResolvedValue(withSettings(value));
  open();
  await loaded();
  expect(learning()).toHaveProperty('checked', value);
  expect(learning()).toHaveAccessibleDescription(/끄면 대화에서 새로 기억하지 않아요\./);
  expect(screen.queryByText(/마지막 변경/)).toBeNull();
});

it('saves only auto_learn, locks the switch meanwhile, then shows when it changed', async () => {
  vi.mocked(fetchSoul).mockResolvedValue(withSettings(true));
  let finish!: (settings: { auto_learn: boolean; updated_at: string }) => void;
  vi.mocked(saveSettings).mockReturnValue(new Promise(resolve => { finish = resolve; }));
  open();
  await loaded();
  fireEvent.click(learning());
  expect(saveSettings).toHaveBeenCalledExactlyOnceWith(false);
  expect(learning()).toBeDisabled();
  expect(learning()).not.toBeChecked();
  const updated_at = '2026-12-03T09:00:00+00:00';
  finish({ auto_learn: false, updated_at });
  await waitFor(() => expect(learning()).toBeEnabled());
  expect(learning()).not.toBeChecked();
  expect(screen.getByText('저장했어요.')).toHaveAttribute('role', 'status');
  expect(screen.getByText(/마지막 변경/).querySelector('time'))
    .toHaveAttribute('title', new Date(updated_at).toLocaleString('ko-KR'));
});

const failToggle = async () => {
  vi.mocked(saveSettings).mockRejectedValue(new Error('lost'));
  open();
  await loaded();
  fireEvent.click(learning());
  await waitFor(() => expect(learning()).toBeEnabled());
  expect(screen.getByRole('alert')).toHaveTextContent('저장하지 못했어요. 잠시 후 다시 시도해 주세요.');
  expect(screen.queryByText('저장했어요.')).toBeNull();
};

it('shows what the server has after a failed save', async () => {
  // The response was lost, but the server did apply the change.
  vi.mocked(fetchSoul).mockResolvedValueOnce(withSettings(true)).mockResolvedValue(withSettings(false));
  await failToggle();
  expect(learning()).not.toBeChecked();
});

it('puts the switch back and keeps the page when the re-read fails too', async () => {
  vi.mocked(fetchSoul).mockResolvedValueOnce(withSettings(true)).mockRejectedValue(new Error('offline'));
  await failToggle();
  expect(fetchSoul).toHaveBeenCalledTimes(2);
  expect(learning()).toBeChecked();
  expect(screen.getByText('기억 a')).toBeVisible();
  expect(screen.queryByText('기억을 불러오지 못했어요.')).toBeNull();
});

it('locks the switch while USER.md saves', async () => {
  vi.mocked(fetchSoul).mockResolvedValue(withSettings(true));
  vi.mocked(saveUserMd).mockReturnValue(new Promise(() => {}));
  open();
  await loaded();
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '새 글' } });
  fireEvent.click(screen.getByRole('button', { name: '저장' }));
  expect(learning()).toBeDisabled();
});

it('locks saving and every delete while the switch saves', async () => {
  vi.mocked(fetchSoul).mockResolvedValue(withSettings(true));
  vi.mocked(saveSettings).mockReturnValue(new Promise(() => {}));
  open();
  await loaded();
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '새 글' } });
  fireEvent.click(learning());
  for (const name of ['저장', '지우기', '이 대화에서 기억한 것 지우기', '전부 잊기']) {
    for (const button of screen.getAllByRole('button', { name })) expect(button).toBeDisabled();
  }
});

it('says that learning is off when the list is empty', async () => {
  vi.mocked(fetchSoul).mockResolvedValue(withSettings(false, null, { memories: [] }));
  open();
  expect(await screen.findByText('기억한 것이 없어요. 자동 학습이 꺼져 있어요.')).toBeVisible();
  expect(screen.queryByText(/아직 기억한 것이 없어요/)).toBeNull();
});

it('says that settings stay when there are settings', async () => {
  vi.mocked(fetchSoul).mockResolvedValue(withSettings(true));
  open();
  await loaded();
  fireEvent.click(screen.getByRole('button', { name: '전부 잊기' }));
  expect(within(dialog()).getByText('내 소개와 기억 6건을 모두 지울까요? 대화와 설정은 그대로 남아요.')).toBeInTheDocument();
});
