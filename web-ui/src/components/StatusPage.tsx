import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import SEOHead from './SEOHead';

function StatusPage({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main id="main" className="status-page">
      <SEOHead title={`${title} | 집현전`} description={title} locale="ko_KR" robots="noindex,follow" />
      <img src="/Jiphyeonjeon_llama.webp" alt="" width={96} height={96} />
      <h1>{title}</h1>
      {children}
    </main>
  );
}

export default function NotFoundPage() {
  return (
    <StatusPage title="페이지를 찾을 수 없어요">
      <p>주소가 바뀌었거나 삭제된 페이지일 수 있어요.</p>
      <div>
        <Link to="/">논문 찾기</Link>
        <Link to="/blog">블로그 보기</Link>
      </div>
    </StatusPage>
  );
}
