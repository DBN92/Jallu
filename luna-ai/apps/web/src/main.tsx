import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
import { installViewportFix } from './lib/viewport';
import './lib/install';
import './styles/index.css';
import './styles/themes.css';
import { applyCalmMotion, applyTheme } from './lib/theme';
import { useSettings } from './stores/settings';
import { diag, startDiag } from './lib/diag';
import { watchMotion } from './lib/smooth';
import { usePresenceStore } from './hooks/usePresence';

// Mudanças da tela que podem escurecer tudo
usePresenceStore.subscribe((s, p) => {
  if (s.dimmed !== p.dimmed) diag(`escurecida: ${s.dimmed}`);
  if (s.sleeping !== p.sleeping) diag(`tela apagada pelo app: ${s.sleeping}`);
  if (s.status !== p.status) diag(`presença: ${s.status}`);
});

// Diagnóstico (o que a tela fez, em ordem) — para investigar problemas que só acontecem no tablet
startDiag(__LUNA_BUILD__);
watchMotion();
navigator.serviceWorker?.addEventListener('controllerchange', () => diag('versão nova da tela: recarregando'));
// Atualização automática: o iPhone e o tablet deixam o app aberto em segundo plano por dias e só procuram
// versão nova ao abrir do zero. Então procura também ao voltar para o app e a cada 15 min; achou, a
// versão nova assume e a tela recarrega sozinha (modo autoUpdate), em todos os apps (Luna, Carro, Luiza).
registerSW({
  immediate: true,
  onRegisteredSW(_url, reg) {
    if (!reg) return;
    let last = Date.now();
    const check = () => {
      if (Date.now() - last < 60_000 || !navigator.onLine) return;
      last = Date.now();
      reg.update().catch(() => undefined);
    };
    document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && check());
    window.addEventListener('focus', check);
    window.addEventListener('pageshow', check);
    setInterval(check, 15 * 60_000);
  },
});
// Tema antes do primeiro desenho (sem “piscar” o tema antigo)
applyTheme(useSettings.getState().theme);
applyCalmMotion(useSettings.getState().calmMotion);
installViewportFix();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
