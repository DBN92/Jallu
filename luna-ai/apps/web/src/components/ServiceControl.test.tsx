// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ServiceControl } from './ServiceControl';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const base = { emoji: '🖼', level: 'normal', warning: null, system: null, state: 'ligado', running: 1, total: 1, error: null, last: null };
const data = { available: true, items: [{ ...base, id: 'immich', name: 'Immich' }, { ...base, id: 'beemash', name: 'BeeMash', level: 'forte' }, { ...base, id: 'adguard-home', name: 'AdGuard', level: 'fixo' }, { ...base, id: 'petdia', name: 'PetDia', state: 'desligado', running: 0 }] };
let root: ReturnType<typeof createRoot>;
let el: HTMLElement;
let fetchMock: ReturnType<typeof vi.fn>;
const posts = () => fetchMock.mock.calls.filter((c) => c[1]?.method === 'POST').map((c) => [String(c[0]), JSON.parse(c[1].body)]);
const click = async (name: string) => act(async () => el.querySelector<HTMLButtonElement>(`[aria-label^="${name}:"]`)!.click());

beforeEach(async () => {
  fetchMock = vi.fn(async () => new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } }));
  vi.stubGlobal('fetch', fetchMock);
  el = document.body.appendChild(document.createElement('div'));
  root = createRoot(el);
  await act(async () => root.render(<ServiceControl />));
});
afterEach(() => {
  act(() => root.unmount());
  el.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('ServiceControl', () => {
  it('desligar só depois de confirmar; ligar não pergunta', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    await click('Immich');
    expect(posts()).toEqual([]);
    confirm.mockReturnValue(true);
    await click('Immich');
    await click('PetDia');
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(posts().map((p) => p[1])).toEqual([{ on: false }, { on: true }]);
  });

  it('serviço forte pede o nome; fixo não tem chave', async () => {
    const prompt = vi.spyOn(window, 'prompt').mockReturnValue(null);
    await click('BeeMash');
    expect(posts()).toEqual([]);
    prompt.mockReturnValue('beemash');
    await click('BeeMash');
    expect(posts()[0]![1]).toEqual({ on: false, confirm: 'BeeMash' });
    expect(el.querySelector('[aria-label^="AdGuard:"]')).toBeNull();
  });
});
