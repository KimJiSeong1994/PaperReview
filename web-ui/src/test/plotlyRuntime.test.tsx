import { StrictMode } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const factory = vi.hoisted(() => vi.fn(() => ({ data, onError }: { data: unknown[]; onError?: (e: Error) => void }) => (
  <div data-testid="rendered-chart" onClick={() => onError?.(new Error('private rendering error'))}>{data.length}</div>
)));
vi.mock('react-plotly.js/factory', () => ({ default: factory }));
vi.mock('plotly.js-basic-dist-min', () => ({ default: {} }));

const runtime = () => Array.from(document.querySelectorAll<HTMLScriptElement>('script[data-plotly]'));
let Chart: typeof import('../PlotlyChart').default;

beforeEach(async () => {
  vi.resetModules();
  factory.mockClear();
  Chart = (await import('../PlotlyChart')).default;
});
afterEach(() => {
  runtime().forEach(node => node.remove());
  vi.unstubAllGlobals();
});

function ready() {
  vi.stubGlobal('Plotly', { react: vi.fn(), purge: vi.fn() });
  fireEvent.load(runtime()[0]);
}

it('loads the local renderer once across charts and passes only current props', async () => {
  expect(factory).not.toHaveBeenCalled();
  expect(runtime()).toHaveLength(0);
  const view = render(<StrictMode><Chart data={[]} layout={{}} /><Chart data={[]} layout={{}} /></StrictMode>);
  expect(runtime()).toHaveLength(1);
  expect(new URL(runtime()[0].src).origin).toBe(location.origin);
  view.rerender(<StrictMode><Chart data={[{}]} layout={{}} /><Chart data={[]} layout={{}} /></StrictMode>);
  ready();
  const charts = await screen.findAllByTestId('rendered-chart');
  expect(charts.map(c => c.textContent)).toEqual(['1', '0']);
  expect(factory).toHaveBeenCalledTimes(1);
  view.unmount();
  render(<Chart data={[]} layout={{}} />);
  expect(await screen.findByTestId('rendered-chart')).toBeInTheDocument();
  expect(factory).toHaveBeenCalledTimes(1);
});

it('can retry a failed file without reloading the search or using a stale global', async () => {
  render(<Chart data={[]} layout={{}} />);
  expect(runtime()).toHaveLength(1);
  fireEvent.error(runtime()[0]);
  expect(await screen.findByRole('alert')).toBeVisible();
  expect(runtime()).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: '그래프 다시 불러오기' }));
  expect(runtime()).toHaveLength(1);
  fireEvent.load(runtime()[0]);
  expect(await screen.findByRole('alert')).toBeVisible();
  expect(factory).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '그래프 다시 불러오기' }));
  ready();
  await waitFor(() => expect(screen.getByTestId('rendered-chart')).toBeInTheDocument());
});

it('does not publish to a chart that was removed while loading', async () => {
  const view = render(<Chart data={[]} layout={{}} />);
  expect(runtime()).toHaveLength(1);
  view.unmount();
  await act(async () => ready());
  expect(screen.queryByTestId('rendered-chart')).toBeNull();
});

it('recovers from an asynchronous plot failure without downloading the library again', async () => {
  const onError = vi.fn();
  render(<Chart data={[{}]} layout={{}} onError={onError} />);
  ready();
  fireEvent.click(await screen.findByTestId('rendered-chart'));
  expect(onError).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('alert')).not.toHaveTextContent('private rendering error');
  fireEvent.click(screen.getByRole('button', { name: '그래프 다시 불러오기' }));
  expect(await screen.findByTestId('rendered-chart')).toHaveTextContent('1');
  expect(runtime()).toHaveLength(0);
  expect(factory).toHaveBeenCalledTimes(1);
});
