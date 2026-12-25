/**
 * Tela de voz aberta: o resto da página (escondido atrás dela) e o reconhecimento de gestos param,
 * para o aparelho inteiro ficar com a animação e o áudio. O reconhecedor de gestos (MediaPipe) roda na
 * mesma thread do desenho: no tablet cada análise segurava a animação por vários quadros.
 */
let open = false;
const subs = new Set<() => void>();

export const voiceOpen = () => open;

export function setVoiceOpen(v: boolean) {
  if (open === v) return;
  open = v;
  for (const f of [...subs]) f();
}

export function onVoiceScreen(f: () => void): () => void {
  subs.add(f);
  return () => void subs.delete(f);
}
