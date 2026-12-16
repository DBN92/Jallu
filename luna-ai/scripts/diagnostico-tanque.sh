#!/usr/bin/env bash
# Mostra o que a ponte do carro (tablet) já leu sobre o tanque: se o carro respondeu com a ignição
# ligada, quais informações ele diz ter e o que veio do nível do combustível. Somente leitura.
# Uso: sudo bash scripts/diagnostico-tanque.sh
set -euo pipefail
cd "$(dirname "$0")/.."
. scripts/lib.sh
FILE="$(data_dir)/car.json"
[ -f "$FILE" ] || fail "Não encontrei $FILE"
NODE=./runtime/node/bin/node
[ -x "$NODE" ] || NODE=node
CAR_FILE="$FILE" TZ_LUNA="$(env_get TZ)" "$NODE" - <<'JS'
(() => {
const s = JSON.parse(require('fs').readFileSync(process.env.CAR_FILE, 'utf8'));
const tz = process.env.TZ_LUNA || 'America/Sao_Paulo';
const h = (iso) => (iso ? new Intl.DateTimeFormat('pt-BR', { timeZone: tz, dateStyle: 'short', timeStyle: 'short' }).format(new Date(iso)) : '-');
const o = s.obd;
if (!o) return console.log('A ponte ainda não mandou nenhuma leitura.');
const l = o.last, f = o.lastFull;
console.log('Última leitura:            ', h(l?.at), l?.ecu ? '(carro respondeu)' : '(só o adaptador: ignição desligada?)', 'bateria', l?.battery ?? '-', 'V');
if (!f) return console.log('\nO carro NUNCA respondeu com a ignição ligada. Ligue a ignição, toque em "Ler agora" e espere 2 min.');
console.log('Última com o carro ligado: ', h(f.at), 'protocolo', f.protocol ?? '-', '· adaptador', f.adapter ?? '-');
console.log('Informações que o carro diz ter (PIDs):', f.pids ? f.pids.join(' ') : '(não veio a lista: app do tablet antigo? precisa 1.0.34+)');
console.log('Tem a faixa 21–40 (onde fica o tanque):', f.pids ? (f.pids.includes('20') ? 'sim' : 'não') : '?');
console.log('Nível do tanque (PID 2F):', f.fuel != null ? f.fuel + ' %' : 'não veio', '· informa o tanque:', f.fuelSupported ?? o.fuelSupported ?? 'ainda não sei');
console.log('Km desde que apagaram os códigos (31):', f.sinceClear ?? 'não veio', '· hodômetro (A6):', f.odometer ?? 'não veio');
console.log('Pontos de combustível guardados:', (o.fuelLog || []).length, '· último nível:', o.fuelNow ? `${o.fuelNow.fuel} % em ${h(o.fuelNow.at)}` : '-');
})();
JS
