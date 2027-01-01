import { useEffect, useState, type ComponentType } from 'react';
import createPlotlyComponent from 'react-plotly.js/factory';
import type { PlotParams } from 'react-plotly.js';
import runtimeUrl from 'plotly.js-basic-dist-min/plotly-basic.min.js?url';

export type { Data, Layout } from 'plotly.js';

type Chart = ComponentType<PlotParams>;
type VendorWindow = Window & { Plotly?: typeof import('plotly.js'); moduleName?: unknown };

// Keep the prebuilt UMD file as a local hashed asset. Its cache key is independent
// of React and our application. One request serves every chart on the page.
let pending: Promise<Chart> | undefined;
let loaded: Chart | undefined;

function loadChart() {
  if (pending) return pending;
  pending = new Promise<Chart>((resolve, reject) => {
    const host: VendorWindow = window;
    const previous = host.Plotly;
    const previousName = host.moduleName;
    const script = document.createElement('script');
    script.dataset.plotly = 'basic';
    const localUrl = new URL(runtimeUrl, window.location.origin);
    if (localUrl.origin !== window.location.origin) throw new Error('Unexpected chart origin');
    script.src = localUrl.href;
    script.async = true;
    const done = (success: boolean) => {
      const runtime = host.Plotly;
      window.clearTimeout(timer);
      script.onload = script.onerror = null;
      script.remove();
      // The distribution also writes a generic UMD alias. Don't leave it behind.
      if (runtime && host.moduleName === runtime) {
        if (previousName === undefined) delete host.moduleName;
        else host.moduleName = previousName;
      }
      if (!success || !runtime || runtime === previous ||
          typeof runtime.react !== 'function' || typeof runtime.purge !== 'function') {
        reject(new Error('Chart runtime unavailable'));
        return;
      }
      try {
        loaded = createPlotlyComponent(runtime);
        resolve(loaded);
      } catch (error) {
        reject(error);
      }
    };
    const timer = window.setTimeout(() => done(false), 20_000);
    script.onload = () => done(true);
    script.onerror = () => done(false);
    document.head.appendChild(script);
  }).catch((error: unknown) => {
    pending = undefined;
    throw error;
  });
  return pending;
}

export default function PlotlyChart(props: PlotParams) {
  const [Plot, setPlot] = useState<Chart | undefined>(() => loaded);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (Plot || failed) return;
    let active = true;
    void loadChart().then(
      component => { if (active) setPlot(() => component); },
      () => { if (active) setFailed(true); },
    );
    return () => { active = false; };
  }, [Plot, failed]);

  if (failed) return <div className="chart-message" role="alert">
    <p>{Plot ? '그래프를 표시하지 못했습니다.' : '그래프를 불러오지 못했습니다.'}</p>
    <button type="button" onClick={() => setFailed(false)}>그래프 다시 불러오기</button>
  </div>;
  if (Plot) return <Plot {...props} onError={error => {
    setFailed(true);
    props.onError?.(error);
  }} />;
  return <div className="chart-message" role="status">그래프를 불러오는 중입니다.</div>;
}
