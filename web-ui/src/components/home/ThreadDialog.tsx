import { useState, type FormEvent, type MouseEvent } from 'react';
import { deleteConversation, renameConversation } from '../../api/conversations';
import { useModalDialog } from './useModalDialog';

interface ThreadDialogProps {
  id: string;
  title: string;
  onClose: () => void;
  onRenamed: (title: string) => void;
  onDeleted: () => void;
}

/** Rename or permanently delete one conversation. Deleting takes a second press. */
export default function ThreadDialog({ id, title, onClose, onRenamed, onDeleted }: ThreadDialogProps) {
  const modal = useModalDialog();
  const [name, setName] = useState(title);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function run(action: () => Promise<void>, failure: string) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await action();
    } catch {
      setBusy(false);
      setError(failure);
    }
  }

  const trimmed = name.trim();
  const rename = (event: FormEvent) => {
    event.preventDefault();
    if (!trimmed) return;
    if (trimmed === title) { onClose(); return; }
    void run(async () => onRenamed((await renameConversation(id, trimmed)).title),
      '이름을 바꾸지 못했어요. 잠시 후 다시 시도해 주세요.');
  };
  const remove = (event: MouseEvent) => {
    // The second click of a double-click is not a decision to delete for good.
    if (event.detail > 1) return;
    if (!confirming) { setConfirming(true); return; }
    void run(async () => { await deleteConversation(id); onDeleted(); },
      '대화를 삭제하지 못했어요. 잠시 후 다시 시도해 주세요.');
  };

  return (
    <dialog ref={modal} className="thread-dialog" aria-labelledby="thread-dialog-title"
      onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
      <header>
        <h2 id="thread-dialog-title">대화 관리</h2>
        <button type="button" aria-label="닫기" disabled={busy} onClick={onClose}>×</button>
      </header>
      <form onSubmit={rename}>
        <label htmlFor="thread-dialog-name">대화 이름</label>
        <div>
          <input id="thread-dialog-name" data-autofocus value={name} maxLength={60} autoComplete="off" onChange={event => setName(event.target.value)} />
          <button type="submit" disabled={busy || !trimmed}>저장</button>
        </div>
      </form>
      {error && <p role="alert">{error}</p>}
      <section>
        <p role="status">{confirming
          ? '질문과 답변, 이 대화에서 기억한 내용이 모두 삭제되고 되돌릴 수 없어요. 저장한 논문과 딥리뷰는 그대로 남아요.'
          : '더 필요 없는 대화를 삭제할 수 있어요.'}</p>
        {confirming && <button type="button" autoFocus disabled={busy} onClick={() => setConfirming(false)}>취소</button>}
        <button type="button" className="thread-delete" disabled={busy} onClick={remove}>
          {confirming ? '영구 삭제' : '대화 삭제'}
        </button>
      </section>
    </dialog>
  );
}
