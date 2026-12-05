import { useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';

type Photo = { id: string; taken: string; name: string };
const when = (iso: string) => new Date(iso).toLocaleDateString('pt-BR', { day: '2-digit', month: 'short', year: 'numeric' });

/** Fotos que a Luna encontrou no servidor: miniaturas na conversa; tocar abre grande (com ‹ ›). */
export function PhotoStrip({ photos }: { photos: Photo[] }) {
  const [open, setOpen] = useState<number | null>(null);
  if (!photos.length) return null;
  const cur = open !== null ? photos[open] : null;
  return (
    <>
      <div className="ph-grid">
        {photos.map((p, i) => (
          <button key={p.id} onClick={() => setOpen(i)} title={`${p.name} · ${when(p.taken)}`}>
            <img src={`/api/files/photo/${p.id}?size=thumb`} alt="" loading="lazy" />
          </button>
        ))}
      </div>
      {cur &&
        open !== null &&
        // No corpo da página: dentro de uma janela com transform o “fixed” ficaria preso nela
        createPortal(
        <div className="ph-view" onClick={() => setOpen(null)} role="dialog" aria-label="Foto">
          <img src={`/api/files/photo/${cur.id}?size=full`} alt="" onClick={(e) => e.stopPropagation()} />
          <p onClick={(e) => e.stopPropagation()}>
            {when(cur.taken)} · {open + 1} de {photos.length}
          </p>
          <button className="ph-x" onClick={() => setOpen(null)} aria-label="Fechar">
            <X className="h-5 w-5" />
          </button>
          {open > 0 && (
            <button className="ph-nav l" onClick={(e) => (e.stopPropagation(), setOpen(open - 1))} aria-label="Anterior">
              <ChevronLeft className="h-7 w-7" />
            </button>
          )}
          {open < photos.length - 1 && (
            <button className="ph-nav r" onClick={(e) => (e.stopPropagation(), setOpen(open + 1))} aria-label="Próxima">
              <ChevronRight className="h-7 w-7" />
            </button>
          )}
        </div>,
        document.body,
      )}
    </>
  );
}
