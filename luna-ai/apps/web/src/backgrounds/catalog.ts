/**
 * Fundos animados da tela inicial (tema Painel). Catálogo leve: os desenhos ficam em engines.ts,
 * carregado só quando algum fundo está ligado.
 */
export type LiveBgId = 'aurora' | 'nebulosa' | 'tempestade' | 'liquida' | 'constelacao' | 'oceano' | 'natal';
export type LiveBgChoice = 'off' | 'auto' | LiveBgId;
export type LiveBgStrength = 'suave' | 'forte';

export const LIVE_BGS: { id: LiveBgId; name: string; hint: string }[] = [
  { id: 'aurora', name: 'Aurora boreal', hint: 'cortinas de luz azul e verde-água' },
  { id: 'nebulosa', name: 'Nebulosa', hint: 'nuvens de cor, estrelas e estrela cadente' },
  { id: 'tempestade', name: 'Tempestade', hint: 'chuva, névoa e relâmpagos' },
  { id: 'liquida', name: 'Luz líquida', hint: 'bolhas de luz que seguem o dedo' },
  { id: 'constelacao', name: 'Constelação', hint: 'pontos ligados que fogem do dedo' },
  { id: 'oceano', name: 'Oceano', hint: 'ondas de cor subindo' },
  { id: 'natal', name: 'Natal', hint: 'pisca-pisca, luzes coloridas e neve' },
];

export const isLiveBgChoice = (v: unknown): v is LiveBgChoice => v === 'off' || v === 'auto' || LIVE_BGS.some((b) => b.id === v);

/**
 * “Conforme o tempo”: código do tempo (padrão WMO, o mesmo da previsão) → fundo.
 * Chuva e trovoada = tempestade; céu limpo de dia = aurora, de noite = nebulosa; nublado/neblina = luz líquida.
 */
export function liveBgForWeather(code: number | undefined, isDay: boolean | undefined): LiveBgId {
  if (code === undefined) return isDay === false ? 'nebulosa' : 'aurora';
  if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82) || code >= 95) return 'tempestade';
  if (code <= 1) return isDay ? 'aurora' : 'nebulosa';
  return 'liquida';
}
