import { useEffect, useRef } from 'react';

/** Mede quanto o nome passa da largura do botão (0 se couber). */
function overflow(b: HTMLElement): number {
  const s = b.firstElementChild as HTMLElement | null;
  if (!s) return 0;
  const cs = getComputedStyle(b);
  const px = (v: string) => parseFloat(v) || 0;
  const w = b.getBoundingClientRect().width - px(cs.borderLeftWidth) - px(cs.borderRightWidth) - px(cs.paddingLeft) - px(cs.paddingRight);
  const over = s.getBoundingClientRect().width - w;
  return over > 0.01 ? Math.ceil(over) + 12 : 0;
}

function play(b: HTMLElement, animate: boolean) {
  const d = overflow(b);
  b.style.setProperty('--mq-d', `${d}px`);
  b.style.setProperty('--mq-t', `${Math.min(7, 2.6 + d / 30)}s`);
  if (!d) { b.classList.remove('mq-run'); return; }
  if (!animate) return;
  b.classList.remove('mq-run');
  void b.offsetWidth; // reinicia a animação
  b.classList.add('mq-run');
}

/**
 * Nome do botão do Painel. Se não couber, desliza uma vez até o fim e volta
 * (ao abrir e quando o aparelho liga/desliga). Sem repetição; Reduzir animações desliga.
 */
export function KeyName({ name, on }: { name: string; on: boolean }) {
  const ref = useRef<HTMLElement>(null);

  useEffect(() => {
    const b = ref.current;
    if (!b) return;
    let alive = true;
    const go = () => alive && play(b, true);
    const fonts = (document as Document & { fonts?: FontFaceSet }).fonts;
    if (fonts?.ready) fonts.ready.then(go, go);
    else go();
    return () => { alive = false; };
  }, [name, on]);

  useEffect(() => {
    const b = ref.current;
    if (!b || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => play(b, false));
    ro.observe(b);
    return () => ro.disconnect();
  }, []);

  return (
    <b ref={ref} className="mq-box" onAnimationEnd={(e) => e.currentTarget.classList.remove('mq-run')}>
      <span className="mq">{name}</span>
    </b>
  );
}
