import { useEffect, useRef, useState } from 'react';
import { previewShare, type ConfirmedShare, type SharePreview, type ShareSettings } from '../../api/share';
import { SharedReportContent } from '../SharedView';

type Props = {
  id: string;
  title: string;
  onClose: () => void;
  publish: (settings: ConfirmedShare) => Promise<void>;
};

const initial: ShareSettings = {
  mode: 'snapshot', expires_in_days: 7, include_report: true, include_papers: true,
  include_highlights: false, include_highlight_memos: false, include_notes: false,
};

export default function ShareDialog({ id, title, onClose, publish }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const [scope, setScope] = useState(initial);
  const [preview, setPreview] = useState<SharePreview>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    const modal = dialog.current!;
    if (modal.showModal) modal.showModal();
    else modal.open = true;
    return () => modal.close?.();
  }, []);
  useEffect(() => {
    if (body.current) {
      body.current.scrollTop = 0;
      body.current.focus({ preventScroll: true });
    }
  }, [preview]);

  const change = (next: Partial<ShareSettings>) => {
    setError('');
    setScope({ ...scope, ...next });
  };
  const submit = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      if (!preview) {
        setPreview(await previewShare(id, scope));
        return;
      }
      await publish({ ...scope, preview_revision: preview.revision });
      onClose();
    } catch (cause) {
      const status = (cause as { response?: { status?: number } })?.response?.status;
      if (status === 409) {
        setPreview(undefined);
        setError('저장 내용이 바뀌었습니다. 최신 내용을 미리보기에서 확인해 주세요.');
      } else if (status === 422) {
        setError('선택한 항목에 공유할 내용이 없습니다. 저장한 내용과 공개 범위를 확인해 주세요.');
      } else {
        setError(preview ? '링크 생성을 확인하지 못했습니다. 연결을 확인한 후 다시 시도해 주세요.'
          : '미리보기를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.');
      }
    } finally {
      setBusy(false);
    }
  };
  const empty = !scope.include_papers && !scope.include_report && !scope.include_highlights && !scope.include_notes;
  return (
    <dialog className="share-settings" ref={dialog} aria-labelledby="share-heading"
      onCancel={event => { event.preventDefault(); if (!busy || !preview) onClose(); }}>
      <header>
        <h2 id="share-heading">{preview ? '공개 화면 미리보기' : '리포트 공유'}</h2>
        <button type="button" disabled={busy && !!preview} aria-label="공유 설정 닫기" onClick={onClose}>×</button>
      </header>
      <div className="share-settings-body" ref={body} tabIndex={-1}>
        {preview ? <div className="shared-view share-projection"><SharedReportContent data={preview.content} preview /></div> : (
          <fieldset disabled={busy}>
            <p className="share-title">{title}</p>
            <p>링크를 가진 누구나 제목과 선택한 저장 내용을 볼 수 있습니다.</p>
            <h3>공개할 내용</h3>
            <label><input type="checkbox" checked={scope.include_report}
              onChange={e => change({ include_report: e.target.checked })} />리포트 본문</label>
            <label><input type="checkbox" checked={scope.include_papers}
              onChange={e => change({ include_papers: e.target.checked })} />관련 논문과 원문 링크</label>
            <label><input type="checkbox" checked={scope.include_highlights}
              onChange={e => change({ include_highlights: e.target.checked, include_highlight_memos: false })} />하이라이트</label>
            <label className="share-suboption"><input type="checkbox" checked={scope.include_highlight_memos}
              disabled={!scope.include_highlights} onChange={e => change({ include_highlight_memos: e.target.checked })} />하이라이트 메모</label>
            <label><input type="checkbox" checked={scope.include_notes}
              onChange={e => change({ include_notes: e.target.checked })} />개인 연구 메모</label>
            <div className="share-mode-heading">
              <h3>공유 방식</h3>
              <label className="share-expiry">공유 기간
                <select value={scope.expires_in_days} onChange={e => change({ expires_in_days: Number(e.target.value) })}>
                  {[1, 7, 30, 90].map(days => <option key={days} value={days}>{days}일</option>)}
                </select>
              </label>
            </div>
            <label><input type="radio" name="share-mode" checked={scope.mode === 'snapshot'}
              onChange={() => change({ mode: 'snapshot' })} />지금 확인한 내용만 공유</label>
            <label><input type="radio" name="share-mode" checked={scope.mode === 'live'}
              onChange={() => change({ mode: 'live' })} />이후 변경 사항도 반영</label>
            {scope.mode === 'live' && <p className="share-warning">선택한 항목에 나중에 추가하는 내용도 같은 링크에 공개됩니다.</p>}
          </fieldset>
        )}
      </div>
      {error && <p className="share-error" role="alert">{error}</p>}
      {preview && <p className="share-summary">{scope.expires_in_days}일 동안 공개 · {scope.mode === 'live'
        ? '공유한 항목의 이후 변경 사항도 공개됩니다.' : '지금 확인한 내용만 공유합니다.'}</p>}
      <footer>
        {preview && <button type="button" disabled={busy} onClick={() => { setPreview(undefined); setError(''); }}>설정 변경</button>}
        <button type="button" className="share-confirm" onClick={() => void submit()} disabled={busy || empty}>
          {busy ? preview ? '링크 만드는 중…' : '불러오는 중…' : preview ? '링크 만들기' : '공개 화면 미리보기'}
        </button>
      </footer>
    </dialog>
  );
}
