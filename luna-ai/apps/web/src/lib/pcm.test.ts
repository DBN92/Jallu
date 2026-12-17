import { describe, expect, it } from 'vitest';
import { downsample, floatToPcm16Base64, pcm16Base64ToFloat, rateOf } from './pcm';

describe('áudio PCM da voz em tempo real', () => {
  it('ida e volta preserva o sinal (com a precisão de 16 bits)', () => {
    const s = new Float32Array([0, 0.5, -0.5, 1, -1, 0.25]);
    const back = pcm16Base64ToFloat(floatToPcm16Base64(s));
    expect(back).toHaveLength(s.length);
    s.forEach((v, i) => expect(back[i]).toBeCloseTo(v, 3));
  });

  it('corta valores fora de -1..1 sem estourar', () => {
    const back = pcm16Base64ToFloat(floatToPcm16Base64(new Float32Array([2, -2])));
    expect(back[0]).toBeCloseTo(1, 3);
    expect(back[1]).toBeCloseTo(-1, 3);
  });

  it('gera little-endian: 0.5 vira 0xFF 0x3F', () => {
    expect(atob(floatToPcm16Base64(new Float32Array([0.5])))).toBe(String.fromCharCode(0xff, 0x3f));
  });

  it('48 kHz → 16 kHz: um terço das amostras, média de cada janela', () => {
    const out = downsample(new Float32Array([0.3, 0.3, 0.3, -0.6, -0.6, -0.6]), 48000);
    expect(Array.from(out)).toEqual([expect.closeTo(0.3, 5), expect.closeTo(-0.6, 5)]);
    expect(downsample(new Float32Array(4800), 48000)).toHaveLength(1600);
  });

  it('mesma taxa devolve o próprio áudio; taxa menor é erro', () => {
    const s = new Float32Array([0.1]);
    expect(downsample(s, 16000)).toBe(s);
    expect(() => downsample(s, 8000)).toThrow();
  });

  it('lê a taxa do mimeType', () => {
    expect(rateOf('audio/pcm;rate=24000')).toBe(24000);
    expect(rateOf('audio/pcm')).toBe(24000);
    expect(rateOf(undefined, 16000)).toBe(16000);
  });
});
