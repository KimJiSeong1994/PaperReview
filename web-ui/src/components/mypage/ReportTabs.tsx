const tabLabels = { report: '리포트', verification: '검증 근거', poster: '포스터', 'further-reading': '관련 논문' };
export type ReportTab = keyof typeof tabLabels;

interface Props {
  tabs: ReportTab[];
  activeTab: ReportTab;
  setActiveTab: (tab: ReportTab) => void;
  relatedCount?: number;
}

export default function ReportTabs({ tabs, activeTab, setActiveTab, relatedCount }: Props) {
  return (
    <div className="mypage-report-tabs" role="tablist" aria-label="리포트 보기">
      {tabs.map((tab, index) => (
        <button key={tab} id={`report-tab-${tab}`} type="button" role="tab"
          aria-selected={activeTab === tab} aria-controls={`report-panel-${tab}`}
          tabIndex={activeTab === tab ? 0 : -1}
          className={`mypage-report-tab ${activeTab === tab ? 'active' : ''}`}
          onClick={() => setActiveTab(tab)}
          onKeyDown={event => {
            const next = {
              ArrowRight: tabs[(index + 1) % tabs.length],
              ArrowLeft: tabs[(index + tabs.length - 1) % tabs.length],
              Home: tabs[0], End: tabs[tabs.length - 1],
            }[event.key];
            if (!next) return;
            event.preventDefault();
            setActiveTab(next);
            document.getElementById(`report-tab-${next}`)?.focus();
          }}>
          {tabLabels[tab]}
          {tab === 'further-reading' && relatedCount != null && (
            <span className="mypage-report-tab-badge">{relatedCount}</span>
          )}
        </button>
      ))}
    </div>
  );
}
