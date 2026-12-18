// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { stillInUse, useIdleHome } from './useIdleHome';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let path = '';
function Probe() {
  useIdleHome(60_000);
  path = useLocation().pathname;
  return <input aria-label="campo" />;
}
let root: ReturnType<typeof createRoot> | null = null;
const mount = (at: string) => {
  const el = document.body.appendChild(document.createElement('div'));
  root = createRoot(el);
  act(() =>
    root!.render(
      <MemoryRouter initialEntries={[at]}>
        <Routes>
          <Route path="*" element={<Probe />} />
        </Routes>
      </MemoryRouter>,
    ),
  );
  return el;
};

describe('volta sozinho para a tela inicial', () => {
  afterEach(() => {
    act(() => root?.unmount());
    document.body.innerHTML = '';
    vi.useRealTimers();
  });

  it('depois de 1 minuto sem uso fora da tela inicial', () => {
    vi.useFakeTimers();
    mount('/cameras');
    act(() => void vi.advanceTimersByTime(55_000));
    expect(path).toBe('/cameras');
    act(() => void vi.advanceTimersByTime(10_000));
    expect(path).toBe('/');
  });

  it('um toque recomeça a contagem', () => {
    vi.useFakeTimers();
    mount('/clima');
    act(() => void vi.advanceTimersByTime(40_000));
    act(() => void window.dispatchEvent(new Event('pointerdown')));
    act(() => void vi.advanceTimersByTime(40_000));
    expect(path).toBe('/clima');
    act(() => void vi.advanceTimersByTime(25_000));
    expect(path).toBe('/');
  });

  it('não sai enquanto a pessoa escreve num campo', () => {
    vi.useFakeTimers();
    const el = mount('/configuracoes');
    act(() => el.querySelector('input')!.focus());
    expect(stillInUse()).toBe(true);
    act(() => void vi.advanceTimersByTime(120_000));
    expect(path).toBe('/configuracoes');
  });
});
