// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { installedApp } from './push';

const manifest = (href: string) => {
  document.head.innerHTML = `<link rel="manifest" href="${href}">`;
};

describe('avisos: qual app instalado está rodando', () => {
  afterEach(() => (document.head.innerHTML = ''));
  it('pelo manifesto que o servidor entregou, não pela tela aberta', () => {
    manifest('/manifest.webmanifest');
    expect(installedApp()).toBeNull();
    manifest('/carro.webmanifest');
    history.replaceState(null, '', '/luiza'); // dentro do app do Carro, na tela da Luiza: continua Carro
    expect(installedApp()).toBe('Carro');
    manifest('/luiza.webmanifest');
    expect(installedApp()).toBe('Luiza');
  });
});
