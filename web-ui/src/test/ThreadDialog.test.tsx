import { beforeEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import ThreadDialog from '../components/home/ThreadDialog';
import { deleteConversation, renameConversation } from '../api/conversations';

vi.mock('../api/conversations', () => ({ deleteConversation: vi.fn(), renameConversation: vi.fn() }));

const props = { id: 'c1', title: '옛 이름', onClose: vi.fn(), onRenamed: vi.fn(), onDeleted: vi.fn() };
beforeEach(() => vi.resetAllMocks());

it('renames with the title the server stored', async () => {
  vi.mocked(renameConversation).mockResolvedValue({ title: '새 이름' });
  render(<ThreadDialog {...props} />);
  fireEvent.change(screen.getByLabelText('대화 이름'), { target: { value: ' 새 이름 ' } });
  fireEvent.click(screen.getByRole('button', { name: '저장' }));
  await waitFor(() => expect(props.onRenamed).toHaveBeenCalledWith('새 이름'));
  expect(renameConversation).toHaveBeenCalledWith('c1', '새 이름');
});

it('deletes only on the second press and reports a failure', async () => {
  vi.mocked(deleteConversation).mockRejectedValueOnce(new Error('x')).mockResolvedValueOnce();
  render(<ThreadDialog {...props} />);
  fireEvent.click(screen.getByRole('button', { name: '대화 삭제' }));
  expect(deleteConversation).not.toHaveBeenCalled();
  expect(screen.getByText(/되돌릴 수 없어요/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '영구 삭제' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('삭제하지 못했어요');
  expect(props.onDeleted).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '영구 삭제' }));
  await waitFor(() => expect(props.onDeleted).toHaveBeenCalledOnce());
});

it('ignores the second click of a double-click on delete', async () => {
  render(<ThreadDialog {...props} />);
  fireEvent.click(screen.getByRole('button', { name: '대화 삭제' }), { detail: 1 });
  expect(screen.getByRole('button', { name: '취소' })).toHaveFocus();
  fireEvent.click(screen.getByRole('button', { name: '영구 삭제' }), { detail: 2 });
  expect(deleteConversation).not.toHaveBeenCalled();
});
