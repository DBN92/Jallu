// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SystemBar } from './SystemBar';
import { useSettings } from '../stores/settings';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const GB = 1024 ** 3;
const status = (temperatureC = 52) => ({ uptimeHours: 50, cpu: { cores: 4, usagePct: 18, load1: 0.7 }, memory: { totalBytes: 16 * GB, availableBytes: 10 * GB, usedPct: 38 }, temperatureC, disks: [] });
const reply = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
let fetchMock: ReturnType<typeof vi.fn>;
let root: ReturnType<typeof createRoot>;
let el: HTMLElement;
const mount = async () => {
  el = document.body.appendChild(document.createElement('div'));
  root = createRoot(el);
  await act(async () => root.render(<SystemBar />));
  await act(async () => vi.advanceTimersByTimeAsync(0));
};

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  useSettings.setState({ calmMotion: false, sysBarPaused: false });
  fetchMock = vi.fn(async () => reply(status()));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  act(() => root.unmount());
  el.remove();
  document.documentElement.classList.remove('ambient-on');
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('SystemBar', () => {
  it('vem desligada de fábrica', async () => {
    await mount();
    expect(useSettings.getInitialState().sysBar).toBe(false);
  });

  it('rola com a cópia escondida do leitor de tela, e pausa guardando a escolha', async () => {
    await mount();
    expect(el.querySelectorAll('.sb-group')).toHaveLength(2);
    expect(el.querySelectorAll('.sb-group')[1]!.getAttribute('aria-hidden')).toBe('true');
    const btn = el.querySelector<HTMLButtonElement>('.sb-btn')!;
    act(() => btn.click());
    expect(el.querySelector('.sb')!.classList.contains('off')).toBe(true);
    expect(btn.getAttribute('aria-label')).toBe('Rolar a barra do sistema');
    expect(localStorage.getItem('luna.sysBarPaused')).toBe('true');
  });

  it('com “Reduzir animações” fica parada, sem cópia nem botão', async () => {
    useSettings.setState({ calmMotion: true });
    await mount();
    expect(el.querySelector('.sb')!.classList.contains('still')).toBe(true);
    expect(el.querySelectorAll('.sb-group')).toHaveLength(1);
    expect(el.querySelector('.sb-btn')).toBeNull();
  });

  it('prende o alerta e não o repete na parte que rola', async () => {
    fetchMock.mockImplementation(async () => reply(status(87)));
    await mount();
    expect(el.querySelector('.sb-pin')!.textContent).toBe('Temperatura87 °Ccrítico');
    expect(el.querySelector('.sb-view')!.textContent).not.toContain('Temperatura');
    expect(el.querySelector('[role=status]')!.textContent).toBe('Temperatura: crítico');
  });

  it('uma falha solta mantém os números; falhando sempre, avisa', async () => {
    await mount();
    fetchMock.mockImplementation(async () => Promise.reject(new TypeError('rede')));
    await act(async () => vi.advanceTimersByTimeAsync(15_000));
    expect(el.textContent).toContain('18%');
    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    expect(el.querySelector('.sb-msg')!.textContent).toMatch(/^Sem dados do servidor · última leitura às \d\dh\d\d$/);
    expect(el.textContent).not.toContain('18%');
  });

  it('não consulta o servidor com a tela tapada pelo descanso', async () => {
    await mount();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    document.documentElement.classList.add('ambient-on');
    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
