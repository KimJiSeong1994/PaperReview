import { useEffect, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import SEOHead from './SEOHead';
import { useAuth } from '../contexts/AuthContext';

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

/**
 * Stands in for a members-only page at its own address, so signing in opens
 * the page the link was for instead of the home.
 */
export function SignInGate() {
  const { setShowLoginModal } = useAuth();
  useEffect(() => {
    setShowLoginModal(true);
    return () => setShowLoginModal(false);
  }, [setShowLoginModal]);
  return (
    <StatusPage title="로그인이 필요해요">
      <p>로그인하면 이 화면이 바로 열립니다.</p>
      <div>
        <button type="button" onClick={() => setShowLoginModal(true)}>로그인</button>
        <Link to="/">홈으로</Link>
      </div>
    </StatusPage>
  );
}

export function NotFoundPage() {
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
