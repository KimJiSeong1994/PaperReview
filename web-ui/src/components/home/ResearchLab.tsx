import type { Benchmark } from '../../api/researchBenchmarks';
import { lazy, Suspense, useContext, useEffect, useRef, useState, type RefObject } from 'react';
import { Link } from 'react-router-dom';
import { Mark } from './EvidenceArt';
import { LabIcon } from './LabIcon';
import { ProjectDialog } from './ResearchProjects';
import LabProjectBrief from './LabProjectBrief';
import LabDialogue from './LabDialogue';
import LabWorkflow from './LabWorkflow';
import ManuscriptDesk from './ManuscriptDesk';
import { TrialContext } from '../../contexts/trialContext';
import type { TrialPlan } from './LabTrial';
import { projectSources, type ProjectItems } from './projectSources';
import ProjectWorkspace from './ProjectWorkspace';
import { groups, type Tool } from './labTools';
import type { useProjects } from './useProjects';
import './ResearchLab.css';

const LabTrial = lazy(() => import('./LabTrial'));

type Props = {
  projects: ReturnType<typeof useProjects>; items: ProjectItems; loading: boolean; incomplete: boolean;
  conversationPapers?: string[];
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

function Tools({ disabled, launch, preview, draft }: {
  disabled: boolean; launch: (tool: Tool) => void; preview: () => void; draft: boolean;
}) {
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
      <div className="lab-tools-title"><h2 id="lab-tools-title">연구 도구</h2>
        {!disabled && <button type="button" onClick={preview}>{draft ? '예제 이어서 열기' : '예제 열기'}</button>}
      </div>
      <div className="lab-view" role="group" aria-label="도구 보기 방식">
        {([false, true] as const).map(short => <button type="button" key={String(short)}
          aria-pressed={compact === short} onClick={() => setOverride(short)}>
          <LabIcon name={short ? 'grid' : 'list'} size={16} />{short ? '간편 보기' : '상세 보기'}
        </button>)}
      </div>
    </div>
    <div className="lab-groups" data-compact={compact}>
      {groups.map(group => <section className="lab-group" key={group.title} aria-label={group.title}>
        <h3>{group.title}</h3>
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

export default function ResearchLab(props: Props) {
  const session = useContext(TrialContext);
  return <LabBody key={session?.session} {...props} />;
}

function LabBody({ projects, items, loading, incomplete, select, retry, conversationPapers }: Props) {
  const { projects: list, active, picker, setPicker } = projects;
  const [editor, setEditor] = useState<'create' | 'link' | 'manage' | 'question'>('manage');
  const [opened, setOpened] = useState<Tool>();
  const [desk, setDesk] = useState(false);
  const [benchmark, setBenchmark] = useState<Benchmark>();
  const [proposalId, setProposalId] = useState<string>();
  const [pinRevision, setPinRevision] = useState(0);
  const [practice, setPractice] = useState(false);
  const session = useContext(TrialContext);
  const [dirty, setDirty] = useState(!!session?.snapshot);
  const [generation, setGeneration] = useState(0);
  const [pending, setPending] = useState<TrialPlan>();
  const [transfer, setTransfer] = useState<{ projectId: string; template: TrialPlan }>();
  const trial = list?.length === 0 || (practice && !!active);
  // Only a tool reference for this visit. Never persist activity, drafts or identifiers.
  const [recent, setRecent] = useState<Map<string, Tool>>(() => new Map());
  const title = useRef<HTMLHeadingElement>(null);
  const projectTitle = useRef<HTMLSpanElement>(null);
  useEffect(() => { title.current?.focus({ preventScroll: true }); }, []);
  const linked = active ? projectSources(active, items).direct : [];
  const saved = linked.filter(item => item.kind === 'bookmark').length;
  const previous = active && recent.get(active.id);
  const primary = previous ?? groups[0].tools[0];
  function showExample(on: boolean) {
    setPractice(on);
    title.current?.focus();
  }
  function choose(next: typeof editor) {
    setPending(undefined);
    setEditor(next);
    setPicker(true);
  }
  function usePlan(template: TrialPlan) {
    if (active) setTransfer({ projectId: active.id, template });
    else {
      choose('create');
      setPending(template);
    }
  }
  function selectProject(id?: string) {
    select(id);
    if (id && pending) setTransfer({ projectId: id, template: pending });
    setPending(undefined);
  }
  const newButton = <button type="button" className="lab-new" onClick={() => choose('create')}><Mark name="add" />새 프로젝트</button>;
  return <main id="main" tabIndex={-1} className="ws-library lab-page">
    <div className="lab">
      <header className="lab-head">
        <h1 ref={title} tabIndex={-1}>AI 연구실</h1>
        {trial ? <div className="lab-actions">
          {active ? <button type="button" onClick={() => showExample(false)}>프로젝트로 돌아가기</button> : newButton}
        </div> : !!list?.length && <div className="lab-actions">
          <button type="button" className="lab-manage" aria-label="프로젝트 관리" title="프로젝트 관리" onClick={() => choose('manage')}><LabIcon name="settings" />프로젝트 관리</button>
          {newButton}
        </div>}
      </header>
      {list?.length === 0 && <LabDialogue history={[]} />}
      {(trial || dirty) && <div hidden={!trial}>
        <Suspense fallback={<p role="status">예제 불러오는 중…</p>}>
          <LabTrial key={generation} onDirty={() => setDirty(true)} hasProject={!!active} onPlan={usePlan}
            onClear={() => { session?.update(); setDirty(false); setGeneration(n => n + 1); title.current?.focus(); }} />
        </Suspense>
      </div>}
      {!trial && <>
      <section className="lab-project" aria-label="프로젝트 작업 공간">
        <div className="lab-intro">
          {!list ? projects.failed
            ? <p role="alert">프로젝트를 불러오지 못했습니다. <button type="button" onClick={projects.retry}>다시 시도</button></p>
            : <p role="status">프로젝트를 불러오고 있습니다.</p>
            : <>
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
                  <button type="button" className="lab-connect" onClick={() => setOpened(primary)}>
                    {previous ? previous.label + ' 다시 열기' : '근거 찾기'}<LabIcon name="arrow" />
                  </button>
                  <button type="button" className="lab-connect" onClick={() => choose('link')}><LabIcon name="attach" />자료 연결</button>
                </div>
              </>}
            </>}
        </div>
      </section>
      {active && <LabDialogue key={active.id} project={active} history={items.history} />}
      {active && !opened && !transfer && <LabWorkflow key={active.id + ':' + active.revision}
        project={active} linked={linked} conversationPapers={conversationPapers} onPin={() => setPinRevision(value => value + 1)}
        launch={(tool, id, item) => { setProposalId(id); setBenchmark(item); setOpened(tool); }} />}
      {active && <LabProjectBrief key={active.id + ':' + active.revision + ':' + pinRevision} project={active} editing={!!opened || !!transfer} edit={() => choose('question')} />}
      {incomplete && <p role="alert" className="lab-warning">연결한 자료가 일부만 표시될 수 있습니다. <button type="button" onClick={retry}>자료 다시 불러오기</button></p>}
      {list && <Tools disabled={!active} launch={setOpened} draft={dirty} preview={() => showExample(true)} />}
      {active && <section className="lab-tools" aria-labelledby="lab-paper-title">
        <div className="lab-tool-heading"><h2 id="lab-paper-title">원고 검토와 투고 준비</h2></div>
        <div className="lab-group">
          <button type="button" className="lab-tool" aria-label="원고 검토대"
            aria-description="주장과 근거를 대조하고 지도 검토·동료 심사 기록과 답변을 관리합니다" onClick={() => setDesk(true)}>
            <span><strong>원고 검토대</strong><small>주장과 근거를 대조하고 지도 검토·동료 심사 기록과 답변을 관리합니다</small></span>
            <LabIcon name="arrow" size={17} />
          </button>
        </div>
      </section>}
      </>}
    </div>
    {picker && <ProjectDialog state={projects} create={editor === 'create'} initialProject={editor === 'link' || editor === 'question' ? active : undefined} focusQuestion={editor === 'question'}
      items={items} onSelect={selectProject} loading={loading} incomplete={incomplete} />}
    {desk && active && <ManuscriptDesk key={active.id} project={active} close={() => setDesk(false)} />}
    {transfer && active && transfer.projectId === active.id && <ProjectWorkspace project={active} linked={linked}
      start={{ tab: 2 }} template={transfer.template} close={() => setTransfer(undefined)} />}
    {opened && active && <ProjectWorkspace key={active.id} project={active} linked={linked} start={opened.start} proposalId={proposalId} benchmark={benchmark} close={() => {
      setRecent(value => new Map(value).set(active.id, opened));
      setOpened(undefined);
      setProposalId(undefined);
      setBenchmark(undefined);
    }} />}
  </main>;
}
