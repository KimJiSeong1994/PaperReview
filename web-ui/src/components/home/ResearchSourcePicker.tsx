import { useEffect, useRef, useState } from 'react';
import { getBookmarks } from '../../api/bookmarks';
import { deleteDocument, fetchMyDocuments } from '../../api/documents';
import { fetchMyReviewSessions } from '../../api/me';
import type { ResearchSource } from '../../types';
import type { Bookmark } from '../mypage/types';

interface Option extends ResearchSource {
  description: string;
}

export default function ResearchSourcePicker({ choose, close, removed }: {
  choose: (source: ResearchSource) => void; close: () => void; removed: (documentId: string) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [filter, setFilter] = useState('');
  const [items, setItems] = useState<Option[]>();
  const [missing, setMissing] = useState(false);
  const [reload, setReload] = useState(0);
  // Deleting a PDF's text takes a second press.
  const [confirming, setConfirming] = useState<string>();
  const [deleteError, setDeleteError] = useState(false);
  const remove = async (id: string) => {
    if (confirming !== id) { setConfirming(id); return; }
    setDeleteError(false);
    try {
      await deleteDocument(id);
      setItems(rows => rows?.filter(row => row.id !== id));
      removed(id);
    } catch { setDeleteError(true); }
    setConfirming(undefined);
  };

  useEffect(() => {
    const dialog = ref.current!;
    if (dialog.showModal) dialog.showModal();
    else dialog.setAttribute('open', '');
    return () => dialog.close?.();
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    void Promise.allSettled([getBookmarks(controller.signal, true), fetchMyReviewSessions(20, controller.signal),
      fetchMyDocuments(controller.signal)])
      .then(([bookmarks, sessions, documents]) => {
        if (controller.signal.aborted) return;
        const options: Option[] = [];
        if (documents.status === 'fulfilled') {
          for (const d of documents.value) {
            options.push({ kind: 'document', title: d.title, id: d.id,
              description: `${d.page_count}쪽 · ${d.created_at.slice(0, 10)}` });
          }
        }
        if (bookmarks.status === 'fulfilled') {
          for (const b of (bookmarks.value.bookmarks ?? []) as Bookmark[]) {
            options.push({ kind: 'bookmark', title: b.title, id: b.id,
              description: [b.topic, b.paper_summary?.doi, b.created_at?.slice(0, 10)].filter(Boolean).join(' · ') });
          }
        }
        if (sessions.status === 'fulfilled') {
          for (const r of sessions.value.sessions) {
            if (r.status === 'completed') options.push({ kind: 'review', title: r.title || '딥리뷰',
              id: r.session_id, description: `${r.num_papers}편 · ${r.created_at.slice(0, 10)}` });
          }
        }
        setMissing(bookmarks.status === 'rejected' || sessions.status === 'rejected' || documents.status === 'rejected');
        setItems(options);
      });
    return () => controller.abort();
  }, [reload]);
  const matches = items?.filter(row => (row.title + ' ' + row.description).toLowerCase().includes(filter.toLowerCase().trim()));

  return (
    <dialog className="source-picker" ref={ref} aria-label="질문에 참조할 자료 선택"
      onCancel={e => { e.preventDefault(); close(); }}>
      <header><strong>내 PDF, 저장 자료, 최근 완료된 리뷰</strong><button type="button" onClick={close}>닫기</button></header>
      <input type="search" aria-label="참조 자료 검색" placeholder="제목, 주제, DOI 검색"
        value={filter} onChange={e => setFilter(e.target.value)} />
      {missing && <p role="alert">일부 목록을 불러오지 못했습니다.
        <button type="button" onClick={() => setReload(n => n + 1)}>다시 시도</button></p>}
      {confirming && <p role="status">보관한 PDF 본문을 지웁니다. 이미 받은 답변은 대화에 남아요.</p>}
      {deleteError && <p role="alert">삭제하지 못했어요. 잠시 후 다시 시도해 주세요.</p>}
      {!matches ? <p role="status">불러오는 중…</p> : matches.length === 0 ? <p>선택할 자료가 없습니다.</p> :
        matches.map(row => {
          const option = <button className="source-option" key={row.kind + ':' + row.id} type="button"
            onClick={() => choose({ id: row.id, kind: row.kind, title: row.title })}>
            <span>{{ bookmark: '저장 자료', review: '딥리뷰', document: '내 PDF' }[row.kind]} · {row.description} · {row.id.slice(-6)}</span>
            {row.title}
          </button>;
          return row.kind !== 'document' ? option : (
            <div className="source-row" key={'document:' + row.id}>
              {option}
              <button type="button" aria-label={`${row.title} 본문 ${confirming === row.id ? '삭제 확인' : '삭제'}`}
                onClick={() => void remove(row.id)}>{confirming === row.id ? '삭제할까요?' : '삭제'}</button>
            </div>
          );
        })}
    </dialog>
  );
}
