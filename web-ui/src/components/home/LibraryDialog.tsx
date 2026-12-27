import { useEffect, useRef, useState } from 'react';
import type { ConversationSummary } from '../../types';
import { relativeLabel } from './homeTime';

export interface LibraryPicker {
  title: string;
  description: string;
  threads?: ConversationSummary[];
  current?: string | null;
  select?: (id: string) => void | Promise<void>;
  detach?: () => Promise<void>;
}

export default function LibraryDialog({ picker, onClose }: { picker: LibraryPicker; onClose: () => void }) {
  const modal = useRef<HTMLDialogElement>(null);
  const [filter, setFilter] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);
  const threads = picker.threads?.filter(t => t.title.toLowerCase().includes(filter.trim().toLowerCase()));

  useEffect(() => {
    const dialog = modal.current!;
    if (dialog.showModal) dialog.showModal();
    else dialog.setAttribute('open', '');
    return () => dialog.close?.();
  }, []);

  async function choose(action: () => void | Promise<void>) {
    if (saving) return;
    setSaving(true);
    setError(false);
    try {
      await action();
      onClose();
    } catch {
      setSaving(false);
      setError(true);
    }
  }

  return (
    <dialog ref={modal} className="library-dialog" aria-labelledby="library-picker-title"
      onCancel={event => { event.preventDefault(); if (!saving) onClose(); }}>
      <header>
        <h2 id="library-picker-title">{picker.title}</h2>
        <button type="button" aria-label="닫기" disabled={saving} onClick={onClose}>×</button>
      </header>
      <p>{picker.description}</p>
      {threads && (
        <>
          {picker.threads && picker.threads.length > 5 && (
            <input type="search" aria-label="연결할 대화 검색" placeholder="대화 제목 검색"
              value={filter} onChange={e => setFilter(e.target.value)} autoComplete="off" />
          )}
          {picker.detach && (
            <button type="button" className="library-detach" disabled={saving}
              onClick={() => choose(picker.detach!)}>직접 연결 해제</button>
          )}
          {error && <p role="alert">연결을 변경하지 못했습니다. 목록을 확인하고 다시 시도해 주세요.</p>}
          {saving && <p role="status">처리 중…</p>}
          <ul>
            {threads.map(t => (
              <li key={t.id}>
                <button type="button" disabled={saving || t.id === picker.current} onClick={() => choose(() => picker.select!(t.id))}>
                  {t.title || '제목 없는 대화'}
                  <span>{t.id === picker.current && '현재 연결 · '}{relativeLabel(t.updated_at)} · 메시지 {t.turn_count}개</span>
                </button>
              </li>
            ))}
          </ul>
          {!threads.length && <p>{filter ? '일치하는 대화가 없습니다.' : '연결할 대화가 없습니다.'}</p>}
        </>
      )}
    </dialog>
  );
}
