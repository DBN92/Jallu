import { ServiceUnavailableError } from '../../lib/errors';
import { cleanRead } from './car.fuel';

type FetchLike = typeof fetch;
export interface ReaderConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  fetch?: FetchLike;
}

const PROMPT = `Esta é a foto do visor de uma bomba de combustível de um posto no Brasil.
Leia os números do visor e responda SOMENTE com JSON:
{"total": número em reais (TOTAL A PAGAR / VALOR), "litros": número (LITROS / VOLUME), "preco_litro": número (PREÇO POR LITRO), "combustivel": "gasolina" | "etanol" | "diesel" | "gnv" | null}
Use ponto como separador decimal. Se um número não estiver visível ou você não tiver certeza, use null. Não invente números.`;

/**
 * Lê litros, total e preço por litro da foto do visor da bomba com um modelo de visão da Groq (só esta
 * foto sai do servidor, para a leitura; nada é guardado lá). A foto vem já reduzida pelo app (≤1600 px).
 */
export async function readPump(jpeg: Buffer, cfg: ReaderConfig) {
  if (!cfg.apiKey) throw new ServiceUnavailableError('groq', 'Leitura de foto indisponível: configure GROQ_API_KEY no servidor.');
  const res = await (cfg.fetch ?? fetch)(`${cfg.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${cfg.apiKey}`, 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(30_000),
    body: JSON.stringify({
      model: cfg.model,
      temperature: 0,
      max_tokens: 200,
      response_format: { type: 'json_object' },
      messages: [{ role: 'user', content: [{ type: 'text', text: PROMPT }, { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${jpeg.toString('base64')}` } }] }],
    }),
  }).catch(() => null);
  if (!res) throw new ServiceUnavailableError('groq', 'Sem conexão com a Groq para ler a foto.');
  if (res.status === 404 || res.status === 400) {
    const t = await res.text().catch(() => '');
    if (/model/i.test(t)) throw new ServiceUnavailableError('groq', `O modelo de visão ${cfg.model} não está disponível na Groq. Troque GROQ_VISION_MODEL no .env.`);
    throw new ServiceUnavailableError('groq', 'A Groq não conseguiu ler esta foto.');
  }
  if (res.status === 401) throw new ServiceUnavailableError('groq', 'Chave da Groq inválida.');
  if (res.status === 429) throw new ServiceUnavailableError('groq', 'Limite da Groq atingido agora; tente de novo em um minuto ou digite os números.');
  if (!res.ok) throw new ServiceUnavailableError('groq', `A Groq respondeu ${res.status}.`);
  const data = (await res.json().catch(() => null)) as { choices?: { message?: { content?: string } }[] } | null;
  const text = data?.choices?.[0]?.message?.content ?? '';
  let raw: Record<string, unknown> = {};
  try {
    raw = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)) as Record<string, unknown>;
  } catch {
    /* resposta fora do formato: volta vazio e o usuário digita */
  }
  return cleanRead(raw);
}
