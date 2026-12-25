#!/usr/bin/env bash
# Mostra como está a conversa por voz com a Luna no tablet: quantas vezes o "Oi, Luna" foi aceito ou
# recusado, quantos chamados ficaram sem pedido, o tempo até a resposta e até a voz começar, e quais
# peças de voz estão configuradas no servidor (só diz sim/não, nunca mostra chave). Somente leitura.
# Uso: sudo bash scripts/diagnostico-voz.sh [dias]   (padrão: 7 dias)
set -euo pipefail
cd "$(dirname "$0")/.."
. scripts/lib.sh
DIAS="${1:-7}"
LOG="$(data_dir)/diag.log"
NODE=./runtime/node/bin/node
[ -x "$NODE" ] || NODE=node

info "Peças de voz configuradas no servidor"
tem() { [ -n "$(env_get "$1" 2>/dev/null || true)" ] && echo sim || echo não; }
echo "  Groq (transcrição e conversa grátis): $(tem GROQ_API_KEY) · OpenAI (pago): $(tem OPENAI_API_KEY)"
echo "  Gemini Live (voz em tempo real grátis): $(tem GEMINI_API_KEY)"
echo "  Voz Piper no servidor: $(tem PIPER_MODEL) · modelo local Ollama: $(env_get OLLAMA_MODEL 2>/dev/null || echo '-')"
modo="$(env_get LUNA_AI_MODE 2>/dev/null || true)"; echo "  Modo de IA padrão: ${modo:-hybrid (padrão)}"

[ -f "$LOG" ] || fail "Não encontrei $LOG (o tablet ainda não mandou diagnóstico?)"
info "Últimos $DIAS dias no tablet"
DIAS="$DIAS" LOG="$LOG" "$NODE" - <<'JS'
(() => {
const fs = require('fs');
const desde = Date.now() - Number(process.env.DIAS) * 864e5;
const linhas = fs.readFileSync(process.env.LOG, 'utf8').split('\n').filter((l) => {
  const t = Date.parse(l.slice(0, 24));
  return t >= desde && /\[(app |web app-android)/.test(l);
});
const conta = (re) => linhas.filter((l) => re.test(l)).length;
const nums = (re) => linhas.map((l) => l.match(re)).filter(Boolean).map((m) => Number(m[1])).sort((a, b) => a - b);
const meio = (a, p) => (a.length ? a[Math.min(a.length - 1, Math.floor(a.length * p))] : null);
const seg = (ms) => (ms == null ? '-' : (ms / 1000).toFixed(1).replace('.', ',') + ' s');
const aceitos = conta(/chamado aceito/), recusados = conta(/chamado recusado/), vazios = conta(/chamado sem pedido/);
const entendidos = conta(/pedido entendido:/);
const resp = nums(/resposta do servidor em (\d+) ms/), voz = nums(/voz da Luna começou em (\d+) ms/);
const rtAbre = nums(/voz em tempo real: pronta em (\d+) ms/), rtResp = nums(/voz em tempo real: respondeu em (\d+) ms/);
console.log(`  "Oi, Luna": ${aceitos} aceitos · ${recusados} recusados (quase chamado) · ${vazios} sem pedido depois`);
console.log(`  Pedidos entendidos: ${entendidos}`);
console.log(`  Resposta do servidor: típica ${seg(meio(resp, 0.5))} · nas piores ${seg(meio(resp, 0.9))} (${resp.length} medidas)`);
console.log(`  Voz da Luna começar a falar: típica ${seg(meio(voz, 0.5))} · nas piores ${seg(meio(voz, 0.9))} (${voz.length} medidas)`);
if (rtAbre.length || rtResp.length) {
  console.log(`  Tempo real · conversa abrir depois do chamado: típica ${seg(meio(rtAbre, 0.5))} · nas piores ${seg(meio(rtAbre, 0.9))} (${rtAbre.length} medidas)`);
  console.log(`  Tempo real · Luna começar a responder depois da sua fala: típica ${seg(meio(rtResp, 0.5))} · nas piores ${seg(meio(rtResp, 0.9))} (${rtResp.length} medidas)`);
}
const falhas = linhas.filter((l) => /escuta: (não ligou|o Android recusou|sem permissão)/.test(l));
if (falhas.length) console.log(`  Problemas da escuta: ${falhas.length} (último: ${falhas.at(-1).slice(25, 160)})`);
const ult = linhas.filter((l) => /pedido (entendido|junto do chamado)|chamado sem pedido|tempo:/.test(l)).slice(-12);
if (ult.length) { console.log('\n  Últimos eventos de voz (para comparar com o que você falou):'); for (const l of ult) console.log('   ', l.slice(11, 19), l.replace(/^\S+ \[[^\]]*\] /, '').slice(0, 150)); }
if (!linhas.length) console.log('  Nada do tablet neste período. Ligue o diagnóstico em Ajustes › Android ou aumente os dias.');
})();
JS
