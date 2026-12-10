import { useEffect, useState } from 'react';
import { api, errorMessage } from '../services/api';

type Folder = { path: string; label: string; photos: boolean };

/**
 * Ajustes › Servidor e fotos: as pastas que a Luna pode consultar (só leitura) para responder sobre
 * arquivos e mostrar fotos. Pastas do sistema nunca são aceitas.
 */
export function ServerFilesSettings({ isAdmin }: { isAdmin: boolean }) {
  const [folders, setFolders] = useState<Folder[] | null>(null);
  const [count, setCount] = useState(0);
  const [draft, setDraft] = useState<Folder>({ path: '', label: '', photos: true });
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  // Escolher a pasta navegando (sem precisar saber o caminho)
  const [nav, setNav] = useState<{ path: string; parent: string | null; dirs: string[] } | null>(null);
  const browse = async (path: string) => {
    setError(null);
    try {
      setNav(await api(`/api/files/browse?path=${encodeURIComponent(path)}`));
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  const load = () =>
    api<{ folders: Folder[]; photos: number }>('/api/files/folders').then(
      (r) => {
        setFolders(r.folders);
        setCount(r.photos);
      },
      (e) => setError(errorMessage(e)),
    );
  useEffect(() => {
    void load();
  }, []);
  const save = async (next: Folder[]) => {
    setError(null);
    setMsg(null);
    try {
      const r = await api<{ folders: Folder[]; photos: number }>('/api/files/folders', { method: 'PUT', body: { folders: next } });
      setFolders(r.folders);
      setCount(r.photos);
      setMsg('Salvo. As fotos novas entram na busca em alguns minutos.');
      return true;
    } catch (e) {
      setError(errorMessage(e));
      return false;
    }
  };
  const input = 'w-full rounded-xl border border-white/10 bg-black/20 px-3 py-2 text-base text-white outline-none focus:border-sky-300/50';
  return (
    <div className="space-y-3 p-4 text-sm">
      <p className="text-xs text-white/50">
        Pergunte à Luna sobre o servidor (“quanto espaço livre tem?”, “o que está rodando?”) e sobre seus arquivos e fotos (“me mostra as fotos do Natal”, “fotos de Ubatuba”). Ela só <b>consulta</b> — não apaga nem muda nada — e só nas pastas liberadas aqui. Fotos são buscadas pela data e pelo lugar gravados pelo celular.
      </p>
      {folders?.map((f, i) => (
        <div key={f.path} className="flex items-center gap-3 rounded-xl border border-white/10 px-3 py-2">
          <span className="text-lg">{f.photos ? '🖼' : '📁'}</span>
          <div className="min-w-0 flex-1">
            <p className="font-semibold text-white">{f.label}</p>
            <p className="truncate text-xs text-white/50">
              {f.path}
              {f.photos ? ' · fotos na busca' : ''}
            </p>
          </div>
          {isAdmin && (
            <button className="text-xs text-rose-300" onClick={() => void save(folders.filter((_, k) => k !== i))}>
              Remover
            </button>
          )}
        </div>
      ))}
      {folders && <p className="text-xs text-white/45">{count ? `${count.toLocaleString('pt-BR')} fotos na busca.` : 'Nenhuma foto na busca ainda.'}</p>}
      {isAdmin && folders && (
        <div className="space-y-2 rounded-xl border border-sky-300/25 p-3">
          <div className="flex gap-2">
            <input className={input} value={draft.path} onChange={(e) => setDraft({ ...draft, path: e.target.value })} placeholder="Pasta (ex.: /DATA/Gallery)" autoCapitalize="none" />
            <button className="shrink-0 rounded-xl border border-sky-300/40 px-3 text-xs text-sky-100" onClick={() => void browse(draft.path || '/DATA')}>
              Escolher
            </button>
          </div>
          {nav && (
            <div className="rounded-xl border border-white/10 bg-black/20">
              <div className="flex items-center gap-2 border-b border-white/10 px-3 py-2 text-xs">
                {nav.parent && (
                  <button className="text-sky-300" onClick={() => void browse(nav.parent!)} aria-label="Voltar">
                    ‹ voltar
                  </button>
                )}
                <span className="min-w-0 flex-1 truncate text-white/70">{nav.path}</span>
              </div>
              <div className="max-h-56 overflow-y-auto">
                {nav.dirs.map((d) => (
                  <button key={d} className="flex w-full items-center gap-2 px-3 py-2.5 text-left text-sm text-white/85 active:bg-white/5" onClick={() => void browse(`${nav.path}/${d}`)}>
                    📁 <span className="truncate">{d}</span>
                  </button>
                ))}
                {!nav.dirs.length && <p className="px-3 py-2 text-xs text-white/45">Sem subpastas.</p>}
              </div>
              <div className="flex gap-2 border-t border-white/10 px-3 py-2">
                <button
                  className="rounded-full bg-sky-300 px-3 py-1.5 text-xs font-semibold text-black"
                  onClick={() => {
                    setDraft({ ...draft, path: nav.path, label: draft.label || nav.path.split('/').pop() || '' });
                    setNav(null);
                  }}
                >
                  Usar esta pasta
                </button>
                <button className="text-xs text-white/60" onClick={() => setNav(null)}>
                  Cancelar
                </button>
              </div>
            </div>
          )}
          <input className={input} value={draft.label} onChange={(e) => setDraft({ ...draft, label: e.target.value })} placeholder="Nome (ex.: Fotos da família)" maxLength={40} />
          <label className="flex items-center gap-2 text-xs text-white/75">
            <input type="checkbox" checked={draft.photos} onChange={(e) => setDraft({ ...draft, photos: e.target.checked })} />
            Tem fotos (entra na busca de fotos)
          </label>
          <button
            className="rounded-full bg-sky-300 px-4 py-2 text-xs font-semibold text-black disabled:opacity-50"
            disabled={!draft.path.trim()}
            onClick={async () => {
              if (await save([...folders, draft])) setDraft({ path: '', label: '', photos: true });
            }}
          >
            Liberar pasta
          </button>
        </div>
      )}
      {msg && <p className="text-xs text-emerald-300">{msg}</p>}
      {error && <p className="text-xs text-rose-300">{error}</p>}
    </div>
  );
}
