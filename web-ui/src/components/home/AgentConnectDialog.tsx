import AgentKeyButton from '../AgentKeyButton';
import { useModalDialog } from './useModalDialog';

/** Says what the token is before it can reach the clipboard. Focus starts on 닫기, not on the copy. */
export default function AgentConnectDialog({ onClose }: { onClose: () => void }) {
  const modal = useModalDialog();
  return (
    <dialog ref={modal} className="thread-dialog" aria-labelledby="agent-connect-title"
      // Escape closes this dialog only, not the drawer under it.
      onKeyDown={event => { if (event.key === 'Escape') event.stopPropagation(); }}
      onCancel={event => { event.preventDefault(); onClose(); }}>
      <header>
        <h2 id="agent-connect-title">에이전트 연결</h2>
        <button type="button" data-autofocus aria-label="닫기" onClick={onClose}>×</button>
      </header>
      <p>Claude Code 같은 외부 도구에서 내 집현전 계정을 쓸 때 필요한 로그인 토큰(Agent Key)입니다.</p>
      <ul>
        <li>이 토큰을 가진 사람은 내 계정으로 집현전을 쓸 수 있어요. 대화창이나 공개 저장소에 붙여 넣지 마세요.</li>
        <li>도구의 <code>JIPHYEONJEON_TOKEN</code> 환경변수에만 넣어 주세요.</li>
        <li>로그인한 지 24시간이 지나면 만료됩니다. 로그아웃해도 이미 복사한 토큰은 그때까지 유효해요.</li>
      </ul>
      <section>
        <p><a href="https://github.com/KimJiSeong1994/jiphyeonjeon-agent" target="_blank" rel="noreferrer noopener">연결 방법 보기</a></p>
        <AgentKeyButton className="agent-copy" />
      </section>
    </dialog>
  );
}
