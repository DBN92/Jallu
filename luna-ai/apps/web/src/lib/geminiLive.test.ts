import { describe, expect, it } from 'vitest';
import { closeReason, parseLiveMessage } from './geminiLive';

describe('mensagens do Gemini Live', () => {
  it('setupComplete abre a conversa', () => {
    expect(parseLiveMessage({ setupComplete: {} }).setupComplete).toBe(true);
    expect(parseLiveMessage({}).setupComplete).toBe(false);
  });

  it('áudio da Luna: todos os pedaços, com a taxa do mimeType', () => {
    const ev = parseLiveMessage({ serverContent: { modelTurn: { parts: [{ inlineData: { data: 'AAA=', mimeType: 'audio/pcm;rate=24000' } }, { text: 'oi' }, { inlineData: { data: 'BBB=' } }] } } });
    expect(ev.audio).toEqual([{ data: 'AAA=', rate: 24000 }, { data: 'BBB=', rate: 24000 }]);
  });

  it('transcrições, fim de turno e interrupção', () => {
    const ev = parseLiveMessage({ serverContent: { inputTranscription: { text: 'acende a luz' }, outputTranscription: { text: 'Pronto' }, turnComplete: true, interrupted: true } });
    expect(ev).toMatchObject({ inputText: 'acende a luz', outputText: 'Pronto', turnComplete: true, interrupted: true });
  });

  it('pedido de ferramenta vira chamada com id, nome e argumentos', () => {
    const ev = parseLiveMessage({ toolCall: { functionCalls: [{ id: 'f1', name: 'control_device', args: { device: 'luz da sala', action: 'turn_on' } }] } });
    expect(ev.calls).toEqual([{ id: 'f1', name: 'control_device', args: { device: 'luz da sala', action: 'turn_on' } }]);
  });

  it('mensagem estranha não quebra', () => {
    expect(parseLiveMessage(null)).toMatchObject({ audio: [], calls: [], inputText: '', goAway: false });
    expect(parseLiveMessage({ goAway: { timeLeft: '10s' } }).goAway).toBe(true);
  });

  it('motivos de fechamento em português', () => {
    expect(closeReason(1000, '')).toBeNull();
    expect(closeReason(1007, 'invalid voice')).toContain('GEMINI_LIVE_MODEL');
    expect(closeReason(1008, 'token expired')).toContain('expirou');
    expect(closeReason(1011, 'quota')).toContain('cota');
    expect(closeReason(1006, '')).toBe('A conexão de voz caiu.');
  });
});
