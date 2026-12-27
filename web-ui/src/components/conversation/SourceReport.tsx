import { useRef } from 'react';
import { Icon } from '../home/HomeRow';
import { exportSources, type SourceReportProps } from './exportSources';

export default function SourceReport(props: SourceReportProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const download = () => {
    const url = URL.createObjectURL(new Blob([exportSources(props)], { type: 'text/html;charset=utf-8' }));
    const a = document.createElement('a');
    a.download = '집현전-답변근거.html';
    a.href = url;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
    ref.current?.close();
  };
  return <>
    <button type="button" className="conv-toggle conv-export" aria-label="근거 목록 공유" title="근거 목록 공유"
      onClick={() => ref.current?.showModal()}><Icon name="share" /><span>공유</span></button>
    <dialog className="ws-report" ref={ref} aria-label="근거 목록 공유">
      <header><h2>근거 목록 공유</h2><button type="button" className="conv-icon-btn" aria-label="공유 닫기" onClick={() => ref.current?.close()}>×</button></header>
      <p>현재 연구 자료에 연결된 답변의 논문 번호와 서지 정보, 원문 링크만 파일로 저장합니다. 질문과 대화는 포함하지 않습니다.</p>
      <ol>{props.cited.map(rank => <li key={rank} value={rank}>{props.papers[rank-1]?.title}</li>)}</ol>
      <button type="button" className="home-btn" onClick={download}>근거 {props.cited.length}편 HTML 저장</button>
    </dialog>
  </>;
}
