import { useState, type FormEvent, type MouseEvent } from 'react';
import { useModalDialog } from './useModalDialog';

interface BulkSavedDialogProps {
  count: number;
  topics: string[];
  onClose: () => void;
  onMove: (topic: string) => Promise<void>;
  onDelete: () => Promise<void>;
}

/** Move the selected saved items to a topic, or delete them. Deleting takes a second press. */
export default function BulkSavedDialog({ count, topics, onClose, onMove, onDelete }: BulkSavedDialogProps) {
  const modal = useModalDialog();
  const [topic, setTopic] = useState('');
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

  const name = topic.trim();
  const move = (event: FormEvent) => {
    event.preventDefault();
    if (name) void run(() => onMove(name), '주제를 옮기지 못했어요. 잠시 후 다시 시도해 주세요.');
  };
  const remove = (event: MouseEvent) => {
    // The second click of a double-click is not a decision to delete for good.
    if (event.detail > 1) return;
    if (!confirming) { setConfirming(true); return; }
    void run(onDelete, '자료를 삭제하지 못했어요. 잠시 후 다시 시도해 주세요.');
  };

  return (
    <dialog ref={modal} className="thread-dialog" aria-labelledby="bulk-saved-title"
      onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
      <header>
        <h2 id="bulk-saved-title">선택한 자료 {count}건</h2>
        <button type="button" aria-label="닫기" disabled={busy} onClick={onClose}>×</button>
      </header>
      <form onSubmit={move}>
        <label htmlFor="bulk-saved-topic">옮길 주제</label>
        <div>
          <input id="bulk-saved-topic" data-autofocus value={topic} maxLength={100} autoComplete="off"
            placeholder="새 주제를 입력하거나 아래에서 선택" onChange={event => setTopic(event.target.value)} />
          <button type="submit" disabled={busy || !name}>옮기기</button>
        </div>
      </form>
      {topics.length > 0 && (
        <div className="bulk-topics" role="group" aria-label="기존 주제">
          {topics.map(item => (
            <button type="button" key={item} aria-pressed={item === name} disabled={busy} onClick={() => setTopic(item)}>{item}</button>
          ))}
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      <section>
        <p role="status">{confirming
          ? '메모와 하이라이트, 공유 링크도 함께 삭제되고 되돌릴 수 없어요. 대화는 그대로 남아요.'
          : '더 필요 없는 자료를 삭제할 수 있어요.'}</p>
        {confirming && <button type="button" autoFocus disabled={busy} onClick={() => setConfirming(false)}>취소</button>}
        <button type="button" className="thread-delete" disabled={busy} onClick={remove}>
          {confirming ? '영구 삭제' : '자료 삭제'}
        </button>
      </section>
    </dialog>
  );
}
