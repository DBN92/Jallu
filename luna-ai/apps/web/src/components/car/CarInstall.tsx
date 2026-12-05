import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Check, Copy, Share, Smartphone, SquarePlus } from 'lucide-react';
import { isIOS, isStandalone } from '../../hooks/speech';
import { canPromptInstall, onInstallChange, promptInstall } from '../../lib/install';
import { Sheet } from './CarSheets';

export const carAppUrl = () => `${window.location.origin}/carro/app?instalar=1`;

/**
 * Na Luna: instalar o app do Carro no celular. No tablet, um QR Code para a câmera do iPhone (abre
 * direto no Safari); no próprio iPhone, abre a página de instalação; dentro do app da Luna o iPhone
 * não deixa instalar outro app, então copia o endereço para colar no Safari.
 */
export function CarInstallSheet({ onClose }: { onClose: () => void }) {
  const url = carAppUrl();
  const [qr, setQr] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const ios = isIOS();
  const inApp = isStandalone();
  useEffect(() => {
    void QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#070b14', light: '#e0f2fe' } }).then(setQr);
  }, [url]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url.replace('?instalar=1', ''));
      setCopied(true);
    } catch {
      /* sem área de transferência: o endereço está escrito na tela */
    }
  };
  return (
    <Sheet title="App no celular" onClose={onClose}>
      <p className="cr-note" style={{ marginTop: 0 }}>
        O app <b>Carro</b> fica na tela de início do celular, com ícone e avisos próprios (óleo, seguro, IPVA). Mesma conta da Luna.
      </p>
      {ios && !inApp ? (
        <button className="cr-go" onClick={() => (window.location.href = url)}>
          Abrir e instalar
        </button>
      ) : ios && inApp ? (
        <>
          <p className="cr-hint" style={{ textAlign: 'left' }}>
            Dentro do app da Luna o iPhone não deixa instalar outro app. Copie o endereço e cole no <b>Safari</b>.
          </p>
          <button className="cr-go" onClick={() => void copy()}>
            {copied ? (
              <>
                <Check size={16} style={{ display: 'inline', verticalAlign: '-3px' }} /> Copiado — cole no Safari
              </>
            ) : (
              <>
                <Copy size={16} style={{ display: 'inline', verticalAlign: '-3px' }} /> Copiar endereço
              </>
            )}
          </button>
        </>
      ) : (
        <>
          <div className="cr-qr">
            {qr ? <span dangerouslySetInnerHTML={{ __html: qr }} /> : <span />}
            <div>
              <b>
                <Smartphone size={16} style={{ display: 'inline', verticalAlign: '-3px' }} /> iPhone
              </b>
              <p>Aponte a câmera do iPhone para o código e toque no link: abre no Safari, já com o passo a passo.</p>
            </div>
          </div>
          <button className="cr-ghost" onClick={() => window.open(url, '_blank', 'noopener')}>
            Instalar neste aparelho
          </button>
        </>
      )}
      <p className="cr-note" style={{ wordBreak: 'break-all' }}>{url.replace('?instalar=1', '')}</p>
    </Sheet>
  );
}

/**
 * No app do Carro aberto no navegador: como pôr na tela de início. No Android, o botão Instalar do
 * Chrome; no iPhone, o caminho pelo Compartilhar do Safari (o iPhone não tem botão para isso).
 */
export function InstallGuide() {
  const forced = new URLSearchParams(window.location.search).has('instalar');
  const [hidden, setHidden] = useState(() => {
    try {
      return !forced && !!localStorage.getItem('carro-install-skip');
    } catch {
      return false;
    }
  });
  const [, tick] = useState(0);
  useEffect(() => onInstallChange(() => tick((n) => n + 1)), []);
  if (isStandalone() || hidden) return null;
  const ios = isIOS();
  const android = canPromptInstall();
  if (!ios && !android) return null;
  const skip = () => {
    try {
      localStorage.setItem('carro-install-skip', '1');
    } catch {
      /* sem armazenamento */
    }
    setHidden(true);
  };
  return (
    <div className="cr-card cr-install">
      <div className="cr-label">
        Instalar o app Carro
        <button onClick={skip}>Agora não</button>
      </div>
      {ios ? (
        <ol>
          <li>
            Toque em <Share size={16} /> <b>Compartilhar</b> na barra do Safari
          </li>
          <li>
            Escolha <SquarePlus size={16} /> <b>Adicionar à Tela de Início</b>
          </li>
          <li>
            Toque em <b>Adicionar</b> — o ícone Carro aparece na tela de início
          </li>
        </ol>
      ) : (
        <button className="cr-go" style={{ marginTop: 4 }} onClick={() => void promptInstall().then((ok) => ok && setHidden(true))}>
          Instalar
        </button>
      )}
    </div>
  );
}
