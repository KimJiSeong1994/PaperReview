import { useState, type FormEvent } from 'react';
import { useModalDialog } from '../home/useModalDialog';

interface RenameDialogProps {
  name: string;
  description: string;
  /** Rejects when the change could not be saved. */
  onSave: (changed: { name?: string; description?: string }) => Promise<void>;
  onClose: () => void;
}

function failureText(error: unknown) {
  const status = (error as { response?: { status?: number } } | null)?.response?.status;
  if (status === 422) return '이 이름이나 설명으로는 저장할 수 없습니다. 이름은 1~120자, 설명은 1000자까지 쓸 수 있습니다.';
  if (status === 403 || status === 404) return '이 코스는 수정할 수 없습니다. 삭제됐거나 내 커리큘럼이 아닙니다.';
  return '저장하지 못했습니다. 입력한 내용은 그대로 있으니 잠시 후 다시 시도해 주세요.';
}

/** Name and description of one's own course. A failed save keeps what was typed. */
export default function RenameDialog({ name: savedName, description: savedDescription, onSave, onClose }: RenameDialogProps) {
  const modal = useModalDialog();
  const [name, setName] = useState(savedName);
  const [description, setDescription] = useState(savedDescription);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !name.trim()) return;
    // Only what changed: an old name over the limit must not keep the description from being saved.
    const changed = {
      ...(name.trim() !== savedName.trim() && { name: name.trim() }),
      ...(description.trim() !== savedDescription.trim() && { description: description.trim() }),
    };
    if (!Object.keys(changed).length) { onClose(); return; }
    setBusy(true);
    setFailure('');
    try {
      await onSave(changed);
      onClose();
    } catch (error) {
      setBusy(false);
      setFailure(failureText(error));
    }
  };

  return (
    <dialog ref={modal} className="thread-dialog curriculum-generate" aria-labelledby="rename-title"
      onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
      <header>
        <h2 id="rename-title">이름 바꾸기</h2>
        <button type="button" aria-label="닫기" disabled={busy} onClick={onClose}>×</button>
      </header>
      <form onSubmit={submit}>
        <label>이름
          <input data-autofocus required value={name} maxLength={120} autoComplete="off" onChange={event => setName(event.target.value)} />
        </label>
        <label>설명 (선택)
          <textarea rows={4} value={description} maxLength={1000} onChange={event => setDescription(event.target.value)} />
        </label>
        {failure && <p role="alert">{failure}</p>}
        <button type="submit" disabled={busy || !name.trim()}>저장</button>
      </form>
    </dialog>
  );
}
