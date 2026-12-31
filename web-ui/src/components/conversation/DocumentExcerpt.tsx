import { useEffect, useRef, useState } from 'react';
import { getDocumentPage } from '../../api/documents';
import type { DocumentRefBlock } from '../../types';

export default function DocumentExcerpt({ source, page, close }: {
  source: DocumentRefBlock; page: number; close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [text, setText] = useState<string>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const el = dialog.current!;
    if (el.showModal) el.showModal();
    else el.open = true;
    return () => el.close?.();
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    getDocumentPage(source.id, page, controller.signal).then(data => {
      if (!controller.signal.aborted) setText(data.text);
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [source.id, page, attempt]);

  return <dialog ref={dialog} className="ws-report conv-excerpt" aria-labelledby="excerpt-title"
    onCancel={event => { event.preventDefault(); close(); }}>
    <header>
      <strong>내 PDF · {page} / {source.page_count}쪽</strong>
      <button type="button" className="conv-icon-btn" aria-label="인용 페이지 닫기" onClick={close}>×</button>
    </header>
    <h2 id="excerpt-title">{source.title}</h2>
    <p>저장된 페이지에서 추출한 텍스트입니다. {source.partial_page === page
      ? '답변에는 이 페이지의 앞부분만 사용됐습니다.' : '원본의 도표와 수식은 빠질 수 있습니다.'}</p>
    {failed ? <div className="conv-error" role="alert">
      본문을 불러오지 못했어요. 삭제되거나 만료된 PDF는 다시 열어 주세요.
      <button type="button" onClick={() => { setFailed(false); setAttempt(n => n + 1); }}>다시 시도</button>
    </div> : text === undefined ? <p role="status">인용한 페이지 불러오는 중…</p>
      : <article tabIndex={0} aria-label={`원문 ${page}쪽`}>{text || '이 페이지에는 추출된 텍스트가 없어요.'}</article>}
  </dialog>;
}
