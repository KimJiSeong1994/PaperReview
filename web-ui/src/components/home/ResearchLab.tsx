import { useEffect, useRef, useState, type ComponentProps, type RefObject } from 'react';
import { Link } from 'react-router-dom';
import { Mark } from './EvidenceArt';
import { LabArtwork, LabIcon, type LabIconName } from './LabArtwork';
import { ProjectDialog } from './ResearchProjects';
import { projectSources, type ProjectItems } from './projectSources';
import ProjectWorkspace, { type WorkspaceStart } from './ProjectWorkspace';
import type { useProjects } from './useProjects';
import './ResearchLab.css';

type Tool = {
  label: string;
  hint: string;
  icon: ComponentProps<typeof Mark>['name'];
  start: WorkspaceStart;
};

const groups: { title: string; icon: LabIconName; tools: Tool[] }[] = [
  { title: '자료와 근거', icon: 'papers', tools: [
    { label: '자료와 질문', hint: '논문과 PDF에서 근거 찾기', icon: 'quote', start: { tab: 0 } },
    { label: '근거 노트', hint: '원문과 수치를 나란히 비교', icon: 'notebook', start: { tab: 1 } },
    { label: '가설과 원문 대조', hint: '저장한 원문으로 가설 검토', icon: 'pen', start: { tab: 2, claim: true } },
  ] },
  { title: '실험 설계', icon: 'experiment', tools: [
    { label: '실험과 판단', hint: '비교 조건과 성공 기준 설정', icon: 'flask', start: { tab: 2 } },
    { label: '설계 제안', hint: '노트의 근거 2건으로 계획 검토', icon: 'spark', start: { tab: 3, panel: 'review' } },
    { label: '반복 실험', hint: '예측 파일로 임계값 비교', icon: 'refresh', start: { tab: 3, panel: 'runs' } },
  ] },
  { title: '검증과 평가', icon: 'verify', tools: [
    { label: '논증 검증', hint: 'Lean으로 전제와 결론 확인', icon: 'check', start: { tab: 3, panel: 'logic' } },
    { label: '검색 실측', hint: '문서와 질문 파일로 검색 평가', icon: 'grid', start: { tab: 3, panel: 'benchmarks' } },
    { label: '파일 재평가', hint: '정답과 예측 파일을 다시 대조', icon: 'upload', start: { tab: 3, panel: 'replay' } },
  ] },
];

type Props = {
  projects: ReturnType<typeof useProjects>; items: ProjectItems; loading: boolean; incomplete: boolean;
  select: (id?: string) => void; retry: () => void;
};

function ProjectGoal({ name, value, title }: { name: string; value: string; title: RefObject<HTMLSpanElement | null> }) {
  const [expanded, setExpanded] = useState(false);
  const goal = value.trim();
  const [longName, setLongName] = useState(false);
  useEffect(() => {
    const element = title.current;
    if (!element) return;
    const measure = () => setLongName(element.scrollHeight > element.clientHeight + 1);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [title, name]);
  if (!goal && !longName) return null;
  if (!longName && Array.from(goal).length <= 52) return <p className="lab-goal">{goal}</p>;
  return <div className="lab-extra">
    <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      {expanded ? '접기' : '프로젝트 정보 더 보기'}<Mark name="down" size={15} />
    </button>
    {expanded && <div>{longName && <strong>{name}</strong>}{goal && <p>{goal}</p>}</div>}
  </div>;
}

function Tools({ disabled, launch }: { disabled: boolean; launch: (tool: Tool) => void }) {
  const [narrow, setNarrow] = useState(() => globalThis.matchMedia?.('(max-width: 680px)').matches ?? false);
  const [override, setOverride] = useState<boolean>();
  const compact = override ?? narrow;
  useEffect(() => {
    const media = window.matchMedia?.('(max-width: 680px)');
    const resize = () => setNarrow(media.matches);
    media?.addEventListener?.('change', resize);
    return () => media?.removeEventListener?.('change', resize);
  }, []);
  return <section className="lab-tools" aria-labelledby="lab-tools-title">
    <div className="lab-tool-heading">
      <h2 id="lab-tools-title">{disabled ? '연구 도구 미리보기' : '연구 도구'}</h2>
      <div className="lab-view" role="group" aria-label="도구 보기 방식">
        {([false, true] as const).map(short => <button type="button" key={String(short)}
          aria-pressed={compact === short} onClick={() => setOverride(short)}>
          <LabIcon name={short ? 'grid' : 'list'} size={16} />{short ? '간편 보기' : '상세 보기'}
        </button>)}
      </div>
    </div>
    <div className="lab-groups" data-compact={compact}>
      {groups.map(group => <section className="lab-group" data-kind={group.icon} key={group.title} aria-label={group.title}>
        <h3><span className="lab-symbol"><LabIcon name={group.icon} size={22} /></span>{group.title}</h3>
        <div className="lab-entries">
          {group.tools.map(tool => <button type="button" className="lab-tool" key={tool.label}
            aria-label={tool.label} aria-description={tool.hint} disabled={disabled} onClick={() => launch(tool)}>
            <span className="lab-mini"><Mark name={tool.icon} size={20} /></span>
            <span><strong>{tool.label}</strong><small>{tool.hint}</small></span>
            <LabIcon name="arrow" size={17} />
          </button>)}
        </div>
      </section>)}
    </div>
  </section>;
}

export default function ResearchLab({ projects, items, loading, incomplete, select, retry }: Props) {
  const { projects: list, active, picker, setPicker } = projects;
  const [editor, setEditor] = useState<'create' | 'link' | 'manage'>('manage');
  const [opened, setOpened] = useState<Tool>();
  // Only a tool reference for this visit. Never persist activity, drafts or identifiers.
  const [recent, setRecent] = useState<Map<string, Tool>>(() => new Map());
  const title = useRef<HTMLHeadingElement>(null);
  const projectTitle = useRef<HTMLSpanElement>(null);
  useEffect(() => { title.current?.focus({ preventScroll: true }); }, []);
  const linked = active ? projectSources(active, items).direct : [];
  const saved = linked.filter(item => item.kind === 'bookmark').length;
  const previous = active && recent.get(active.id);
  const primary = previous ?? groups[0].tools[0];
  function choose(next: typeof editor) {
    setEditor(next);
    setPicker(true);
  }
  const newButton = <button type="button" className="lab-new" onClick={() => choose('create')}><Mark name="add" />새 프로젝트</button>;
  return <main id="main" tabIndex={-1} className="ws-library lab-page">
    <div className="lab">
      <header className="lab-head">
        <h1 ref={title} tabIndex={-1}>AI 연구실</h1>
        {!!list?.length && <div className="lab-actions">
          <button type="button" className="lab-manage" aria-label="프로젝트 관리" title="프로젝트 관리" onClick={() => choose('manage')}><LabIcon name="settings" />프로젝트 관리</button>
          {newButton}
        </div>}
      </header>
      <section className="lab-project" aria-label="프로젝트 작업 공간">
        <LabArtwork />
        <div className="lab-intro">
          {!list ? projects.failed
            ? <p role="alert">프로젝트를 불러오지 못했습니다. <button type="button" onClick={projects.retry}>다시 시도</button></p>
            : <p role="status">프로젝트를 불러오고 있습니다.</p>
            : !list.length ? <div className="lab-empty">
              <h2>첫 연구 프로젝트를 만들어 보세요</h2>
              <p>이름을 정하면 바로 시작할 수 있어요. 논문과 PDF를 모으고 근거부터 실험 결과까지 한곳에 기록하세요.</p>
              {newButton}
            </div> : <>
              <label className="lab-eyebrow" htmlFor="lab-project"><LabIcon name="folder" size={17} />연구 프로젝트</label>
              <div className="lab-switch" title={active?.name}>
                <span ref={projectTitle} aria-hidden="true">{active?.name ?? '프로젝트를 선택하세요'}</span>
                <Mark name="down" size={19} />
                <select id="lab-project" value={active?.id ?? ''} onChange={e => select(e.target.value)}>
                  {!active && <option value="" disabled>프로젝트를 선택하세요</option>}
                  {list.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </div>
              {!active ? <p role="alert">이전 프로젝트에 접근할 수 없습니다. 다른 프로젝트를 선택하세요.</p> : <>
                <ProjectGoal key={active.id} title={projectTitle} name={active.name} value={active.goal} />
                <div className="lab-facts">
                  <span role="status">{loading ? '자료 확인 중…' : incomplete ? '일부 자료를 확인하지 못했습니다.' : <>
                    <span>저장 자료 {saved}건</span><span>완료 리뷰 {linked.length - saved}건</span>
                  </>}</span>
                  <Link to="/mypage?library=history" state={{ projectId: active.id, full: true }}>내 연구에서 보기<Mark name="next" size={14} /></Link>
                </div>
                <div className="lab-actions">
                  <button type="button" className="lab-primary" onClick={() => setOpened(primary)}>
                    {previous ? previous.label + ' 다시 열기' : '근거 찾기'}<LabIcon name="arrow" />
                  </button>
                  <button type="button" className="lab-connect" onClick={() => choose('link')}><LabIcon name="attach" />자료 연결</button>
                </div>
              </>}
            </>}
        </div>
      </section>
      {incomplete && <p role="alert" className="lab-warning">연결한 자료가 일부만 표시될 수 있습니다. <button type="button" onClick={retry}>자료 다시 불러오기</button></p>}
      <Tools disabled={!active} launch={setOpened} />
      <p className="lab-policy"><Mark name="lock" size={15} />연구 기록은 내 계정에서만 볼 수 있습니다. 도구를 열어도 실험은 자동 실행되지 않습니다.</p>
    </div>
    {picker && <ProjectDialog state={projects} create={editor === 'create'} initialProject={editor === 'link' ? active : undefined}
      items={items} onSelect={select} loading={loading} incomplete={incomplete} />}
    {opened && active && <ProjectWorkspace key={active.id} project={active} linked={linked} start={opened.start} close={() => {
      setRecent(value => new Map(value).set(active.id, opened));
      setOpened(undefined);
    }} />}
  </main>;
}
