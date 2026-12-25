import { afterEach, describe, expect, it } from 'vitest';
import { makeApp, type TestCtx } from './helpers';
import { GeminiLiveClient, toFunctionDeclarations, toGeminiSchema } from '../src/integrations/gemini/live.client';
import { TOOL_DEFINITIONS } from '../src/modules/ai/tools';

let ctx: TestCtx;
afterEach(async () => ctx?.app.close());

/** Google simulado: guarda o pedido do token e devolve um token falso */
function fakeGoogle(status = 200) {
  const calls: { url: string; headers: Record<string, string>; body: Record<string, any> }[] = [];
  const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), headers: init?.headers as Record<string, string>, body: JSON.parse(String(init?.body ?? '{}')) });
    if (status !== 200) return new Response('{"error":{"message":"API key not valid: chave-secreta-gemini"}}', { status });
    return new Response(JSON.stringify({ name: 'auth_tokens/token-temporario-123' }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof globalThis.fetch;
  return { fetch: fakeFetch, calls };
}

describe('Gemini Live: conversão das ferramentas', () => {
  it('tipos em maiúsculas, com enum, itens e obrigatórios', () => {
    expect(toGeminiSchema({ type: 'object', properties: { a: { type: 'string', enum: ['x'] }, b: { type: 'array', items: { type: 'string' } }, n: { type: 'integer', minimum: 0, maximum: 100 } }, required: ['a'] })).toEqual({
      type: 'OBJECT',
      properties: { a: { type: 'STRING', enum: ['x'] }, b: { type: 'ARRAY', items: { type: 'STRING' } }, n: { type: 'INTEGER', minimum: 0, maximum: 100 } },
      required: ['a'],
    });
  });

  it('ferramenta sem parâmetros vai sem "parameters" (o Gemini recusa objeto vazio)', () => {
    expect(toFunctionDeclarations([{ name: 'get_datetime', description: 'hora', parameters: { type: 'object', properties: {} } }])).toEqual([{ name: 'get_datetime', description: 'hora' }]);
  });

  it('todas as ferramentas da Luna convertem sem sobrar campo de JSON Schema que o Gemini não conhece', () => {
    const json = JSON.stringify(toFunctionDeclarations(TOOL_DEFINITIONS));
    expect(json).not.toMatch(/"type":"[a-z]/);
    expect(json).not.toMatch(/additionalProperties|\$schema|default/);
    expect(toFunctionDeclarations(TOOL_DEFINITIONS).map((t) => t.name)).not.toContain('open_gate');
  });
});

describe('Gemini Live: token temporário', () => {
  it('chave só no cabeçalho para o Google; uso único; configuração travada no token', async () => {
    const g = fakeGoogle();
    const client = new GeminiLiveClient('chave-secreta-gemini', 'gemini-live-1', g.fetch);
    const now = Date.parse('2026-12-17T12:00:00Z');
    const r = await client.createSession({ instructions: 'Você é a Luna.', voice: 'Kore', tools: [{ name: 'get_datetime', description: 'hora' }] }, now);
    expect(g.calls[0]!.url).toBe('https://generativelanguage.googleapis.com/v1beta/auth_tokens');
    expect(g.calls[0]!.headers['x-goog-api-key']).toBe('chave-secreta-gemini');
    expect(g.calls[0]!.body).toMatchObject({ uses: 1, expireTime: '2026-12-17T12:30:00.000Z', newSessionExpireTime: '2026-12-17T12:01:00.000Z' });
    const setup = g.calls[0]!.body.bidiGenerateContentSetup;
    expect(setup).toMatchObject({ model: 'models/gemini-live-1', generationConfig: { responseModalities: ['AUDIO'], speechConfig: { languageCode: 'pt-BR', voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Kore' } } } } });
    expect(setup.systemInstruction.parts[0].text).toBe('Você é a Luna.');
    expect(r).toMatchObject({ provider: 'gemini', token: 'auth_tokens/token-temporario-123', setup });
    expect(r.wsUrl).toContain('BidiGenerateContentConstrained');
    expect(JSON.stringify(r)).not.toContain('chave-secreta-gemini');
  });
});

describe('Gemini Live: rotas de voz', () => {
  it('com GEMINI_API_KEY a voz em tempo real usa o Gemini, com as ferramentas da casa e sem expor a chave', async () => {
    const g = fakeGoogle();
    ctx = await makeApp({ GEMINI_API_KEY: 'chave-secreta-gemini', OPENAI_API_KEY: '' }, { login: true, geminiFetch: g.fetch });
    const caps = (await ctx.inject('GET', '/api/voice/capabilities')).json as any;
    expect(caps).toMatchObject({ realtime: true, realtimeProvider: 'gemini' });
    expect(caps.realtimeVoices).toContain('Kore');
    const s = await ctx.inject('POST', '/api/voice/realtime/session', {});
    expect(s.status).toBe(200);
    expect(s.json).toMatchObject({ provider: 'gemini', token: 'auth_tokens/token-temporario-123' });
    expect(JSON.stringify(s.json)).not.toContain('chave-secreta-gemini');
    const names = g.calls[0]!.body.bidiGenerateContentSetup.tools[0].functionDeclarations.map((f: { name: string }) => f.name);
    expect(names).toEqual(expect.arrayContaining(['control_device', 'luna_comando', 'get_weather']));
    expect(g.calls[0]!.body.bidiGenerateContentSetup.systemInstruction.parts[0].text).toContain('português do Brasil');
    // Transcrição salva com o provedor certo
    const t = await ctx.inject('POST', '/api/voice/transcript', { role: 'assistant', text: 'Pronto, acendi.' });
    expect(t.status).toBe(200);
    const msg = await ctx.app.db.message.findFirst({ where: { content: 'Pronto, acendi.' } });
    expect(msg?.provider).toBe('gemini-realtime');
  });

  it('a ferramenta pedida pelo Gemini passa pela mesma validação do servidor', async () => {
    ctx = await makeApp({ GEMINI_API_KEY: 'chave-secreta-gemini' }, { login: true, geminiFetch: fakeGoogle().fetch });
    expect((await ctx.inject('POST', '/api/voice/tools', { name: 'shell', arguments: { cmd: 'rm -rf /' } })).status).toBe(400);
    const r = await ctx.inject('POST', '/api/voice/tools', { name: 'get_datetime', arguments: {} });
    expect(r.status).toBe(200);
  });

  it('Google recusa a chave: erro claro em português, sem a chave na resposta', async () => {
    ctx = await makeApp({ GEMINI_API_KEY: 'chave-secreta-gemini' }, { login: true, geminiFetch: fakeGoogle(400).fetch });
    const s = await ctx.inject('POST', '/api/voice/realtime/session', {});
    expect(s.status).toBe(502);
    expect(JSON.stringify(s.json)).toContain('O Google recusou a sessão de voz (400)');
    expect(JSON.stringify(s.json)).not.toContain('chave-secreta-gemini');
  });

  it('sem GEMINI_API_KEY nada muda: continua a OpenAI', async () => {
    ctx = await makeApp({}, { login: true, geminiFetch: fakeGoogle().fetch });
    const caps = (await ctx.inject('GET', '/api/voice/capabilities')).json as any;
    expect(caps).toMatchObject({ realtime: true, realtimeProvider: 'openai' });
    expect(caps.realtimeVoices).toContain('marin');
  });

  it('modo local recusa a voz na nuvem também no Gemini', async () => {
    ctx = await makeApp({ GEMINI_API_KEY: 'chave-secreta-gemini' }, { login: true, geminiFetch: fakeGoogle().fetch });
    await ctx.inject('PATCH', '/api/settings', { aiMode: 'local' });
    expect((await ctx.inject('POST', '/api/voice/realtime/session', {})).status).toBe(409);
  });
});
