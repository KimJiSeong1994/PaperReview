import { useRef, useState } from 'react';
import { Mark } from './EvidenceArt';
import { createDocument, type StoredDocument } from '../../api/documents';
import type { LinkedPdf } from '../../api/projectWorkspace';
import type { LocalPdfText } from '../../utils/pdfText';

export default function WorkspaceDocuments({ linked, documents, link, unlink, created, failed, onUpload }: {
  linked: LinkedPdf[];
  documents: StoredDocument[];
  link: (doc: StoredDocument) => void;
  unlink: (id: string) => void;
  created: (doc: StoredDocument) => void;
  failed: boolean;
  onUpload: (value: boolean) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [prepared, setPrepared] = useState<LocalPdfText>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function prepare(file?: File) {
    if (!file || busy) return;
    setPrepared(undefined);
    setError('');
    setBusy(true);
    try {
      const { readLocalPdf } = await import('../../utils/pdfText');
      const text = await readLocalPdf(file);
      setPrepared({ ...text, title: text.title.slice(0, 300) });
    } catch (cause) {
      setError(cause instanceof Error && cause.name === 'PdfTextError' ? cause.message : 'PDF 본문을 확인할 수 없습니다.');
    } finally { setBusy(false); }
  }
  async function attach() {
    if (!prepared || busy) return;
    setBusy(true);
    setError('');
    onUpload(true);
    try {
      created(await createDocument(prepared));
      setPrepared(undefined);
    } catch { setError('PDF를 저장하지 못했습니다. 보관 한도와 파일을 확인하세요.'); }
    finally { setBusy(false); onUpload(false); }
  }
  return <details className="ew-pdfs">
    <summary><Mark name="upload" size={17} />내 PDF 연결{linked.length > 0 && <span>{linked.length}</span>}<Mark name="down" size={16} /></summary>
    <p className="ew-caption">원본은 기기에 남고 승인한 본문만 내 자료에 저장됩니다. 마지막 이용 후 30일간 보관하며 연결을 해제해도 자료는 유지됩니다.</p>
    {failed && <p role="alert">내 PDF 목록을 불러오지 못했습니다. 근거표를 다시 열어 주세요.</p>}
    {linked.filter(doc => !doc.available).map(doc => <div className="ew-row" key={doc.id}>
      <span>삭제 또는 보관 만료 · 다시 추가 필요</span>
      <button type="button" onClick={() => unlink(doc.id)}>연결 해제</button>
    </div>)}
    {documents.map(doc => {
      const checked = linked.some(item => item.id === doc.id);
      return <label key={doc.id} className="ew-check">
        <input type="checkbox" checked={checked} disabled={!checked && linked.length >= 20}
          onChange={() => checked ? unlink(doc.id) : link(doc)} />
        {doc.title} · {doc.page_count}쪽
      </label>;
    })}
    <input hidden type="file" ref={input} accept="application/pdf,.pdf" onChange={event => {
      void prepare(event.target.files?.[0]);
      event.target.value = '';
    }} />
    {prepared ? <>
      <p>{prepared.title} · {prepared.pages.length}/{prepared.page_count}쪽에서 텍스트를 추출했습니다. 그림·수식은 빠질 수 있습니다.</p>
      <button type="button" disabled={busy || linked.length >= 20} onClick={attach}>본문 저장 및 연결</button>
      <button type="button" disabled={busy} onClick={() => setPrepared(undefined)}>취소</button>
    </> : <button type="button" onClick={() => input.current?.click()} disabled={busy || linked.length >= 20}>+ 새 PDF 선택</button>}
    {busy && <span role="status">처리 중…</span>}
    {error && <p role="alert">{error}</p>}
  </details>;
}
