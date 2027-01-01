import { useState, type ComponentProps } from 'react';
import { Link } from 'react-router-dom';
import { Mark } from './EvidenceArt';
import { ProjectDialog } from './ResearchProjects';
import { projectSources, type ProjectItems } from './projectSources';
import ProjectWorkspace, { type WorkspaceStart } from './ProjectWorkspace';
import type { useProjects } from './useProjects';
import './ResearchLab.css';

type Tool = [label: string, hint: string, icon: ComponentProps<typeof Mark>['name'], start: WorkspaceStart];

const groups: { title: string; tools: Tool[] }[] = [
  { title: '자료와 근거', tools: [
    ['자료와 질문', '논문과 PDF에서 근거 찾기', 'quote', { tab: 0 }],
    ['근거 노트', '원문과 수치를 나란히 비교', 'notebook', { tab: 1 }],
    ['가설과 원문 대조', '지지·반대 근거와 한계 기록', 'pen', { tab: 2, claim: true }],
  ] },
  { title: '실험 설계', tools: [
    ['실험과 판단', '비교 조건과 성공 기준 설정', 'flask', { tab: 2 }],
    ['설계 제안', '에이전트와 실험 계획 검토', 'spark', { tab: 3, panel: 'review' }],
    ['반복 실험', '여러 임계값을 비교하고 검증', 'refresh', { tab: 3, panel: 'runs' }],
  ] },
  { title: '검증과 평가', tools: [
    ['논증 검증', 'Lean으로 전제와 결론 검토', 'check', { tab: 3, panel: 'logic' }],
    ['검색 실측', '정답 순위와 응답 시간 비교', 'grid', { tab: 3, panel: 'benchmarks' }],
    ['파일 재평가', '예측 결과와 정답 파일 대조', 'upload', { tab: 3, panel: 'replay' }],
  ] },
];

type Props = {
  projects: ReturnType<typeof useProjects>; items: ProjectItems; loading: boolean; incomplete: boolean;
  select: (id?: string) => void; retry: () => void;
};

export default function ResearchLab({ projects, items, loading, incomplete, select, retry }: Props) {
  const { projects: list, active, picker, setPicker } = projects;
  const [create, setCreate] = useState(false);
  const [start, setStart] = useState<WorkspaceStart>();
  const linked = active ? projectSources(active, items).direct : [];
  const choose = (isNew: boolean) => { setCreate(isNew); setPicker(true); };
  const newButton = <button type="button" className="lab-new" onClick={() => choose(true)}><Mark name="add" />새 프로젝트</button>;
  return <main id="main" tabIndex={-1} className="ws-library">
    <div className="ws-library-inner lab">
      <header className="ws-library-head">
        <h1>AI 연구실</h1>
        {!!list?.length && newButton}
      </header>
      <div className="lab-context">
        {!list ? projects.failed
          ? <p role="alert">프로젝트를 불러오지 못했습니다. <button type="button" onClick={projects.retry}>다시 시도</button></p>
          : <p role="status">프로젝트를 불러오고 있습니다.</p>
          : !list.length ? <div className="lab-empty">
            <h2>첫 연구 프로젝트를 만들어 보세요</h2>
            <p>프로젝트마다 논문과 PDF를 모으고 실험 결과와 판단을 이어서 기록할 수 있습니다.</p>
            {newButton}
          </div> : <>
            <div className="lab-choice">
              <label htmlFor="lab-project">연구 프로젝트</label>
              <div><select id="lab-project" value={active?.id ?? ''} onChange={e => select(e.target.value)}>
                {!active && <option value="" disabled>프로젝트를 선택하세요</option>}
                {list.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select><Mark name="down" size={20} /></div>
              {active?.goal && <p>{active.goal}</p>}
              {!active && <p role="alert">이전 프로젝트에 접근할 수 없습니다. 다른 프로젝트를 선택하세요.</p>}
              {active && <div className="lab-meta">
                <span>{loading ? '자료 확인 중…' : '연결된 논문·딥리뷰 ' + linked.length + '건'}</span>
                <button type="button" onClick={() => choose(false)}>프로젝트 관리</button>
                <Link to="/mypage?library=history" state={{ projectId: active.id, full: true }}>내 연구에서 보기<Mark name="next" size={15} /></Link>
              </div>}
            </div>
          </>}
      </div>
      {incomplete && <p role="alert" className="lab-warning">일부 자료를 불러오지 못했습니다. <button type="button" onClick={retry}>자료 다시 불러오기</button></p>}
      <div className="lab-tools">{groups.map(group => <section key={group.title} aria-label={group.title}>
        <h2>{group.title}</h2>
        {group.tools.map(([label, hint, icon, target]) =>
          <button key={label} type="button" aria-label={label} aria-description={hint} disabled={!active} onClick={() => setStart(target)}>
            <span className="lab-icon"><Mark name={icon} size={20} /></span>
            <span><strong>{label}</strong><small>{hint}</small></span>
            <Mark name="next" size={16} />
          </button>)}
      </section>)}</div>
      <p className="lab-policy"><Mark name="lock" size={15} />내 프로젝트에서만 보입니다. 도구를 열어도 실험은 자동으로 시작되지 않습니다.</p>
    </div>
    {picker && <ProjectDialog state={projects} create={create} items={items} onSelect={select} loading={loading} incomplete={incomplete} />}
    {start && active && <ProjectWorkspace key={active.id} project={active} linked={linked} start={start} close={() => setStart(undefined)} />}
  </main>;
}
