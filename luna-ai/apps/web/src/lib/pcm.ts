/**
 * Conversões de áudio da voz em tempo real do Gemini: o microfone vai em PCM 16 bits, 16 kHz, mono
 * (base64) e a voz da Luna volta em PCM 16 bits, 24 kHz. Funções puras (testadas em pcm.test.ts).
 */

/** Reduz a taxa de amostragem pela média de cada janela (suficiente para voz). */
export function downsample(input: Float32Array, fromRate: number, toRate = 16000): Float32Array {
  if (fromRate === toRate) return input;
  if (fromRate < toRate) throw new Error('Taxa do microfone menor que a pedida.');
  const ratio = fromRate / toRate;
  const out = new Float32Array(Math.floor(input.length / ratio));
  for (let i = 0; i < out.length; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(input.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    for (let k = start; k < end; k++) sum += input[k]!;
    out[i] = sum / Math.max(1, end - start);
  }
  return out;
}

/** Float32 (-1..1) → PCM 16 bits little-endian em base64. */
export function floatToPcm16Base64(samples: Float32Array): string {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]!));
    view.setInt16(i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** PCM 16 bits little-endian em base64 → Float32 (-1..1). */
export function pcm16Base64ToFloat(b64: string): Float32Array<ArrayBuffer> {
  const bin = atob(b64);
  const n = Math.floor(bin.length / 2);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let v = bin.charCodeAt(i * 2) | (bin.charCodeAt(i * 2 + 1) << 8);
    if (v >= 0x8000) v -= 0x10000;
    out[i] = v / 0x8000;
  }
  return out;
}

/** Taxa de amostragem de um mimeType como "audio/pcm;rate=24000" (padrão 24 kHz). */
export function rateOf(mimeType: string | undefined, fallback = 24000): number {
  const m = /rate=(\d+)/.exec(mimeType ?? '');
  return m ? Number(m[1]) : fallback;
}
