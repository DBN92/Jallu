/**
 * Instalar um app da Luna na tela de início. O Android/Chrome avisa que dá para instalar
 * (beforeinstallprompt) logo ao abrir a página: guardamos o aviso aqui, antes de a tela carregar.
 */
interface InstallPrompt extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}
let pending: InstallPrompt | null = null;
const subs = new Set<() => void>();
if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    pending = e as InstallPrompt;
    subs.forEach((f) => f());
  });
  window.addEventListener('appinstalled', () => {
    pending = null;
    subs.forEach((f) => f());
  });
}
export const canPromptInstall = () => !!pending;
export function onInstallChange(f: () => void) {
  subs.add(f);
  return () => void subs.delete(f);
}
/** Abre o “Instalar app” do Chrome; true se a pessoa aceitou */
export async function promptInstall() {
  const p = pending;
  if (!p) return false;
  pending = null;
  await p.prompt();
  return (await p.userChoice).outcome === 'accepted';
}
