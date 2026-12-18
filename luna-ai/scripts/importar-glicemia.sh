#!/usr/bin/env bash
# Importa medidas de glicemia anotadas no caderno para o histórico do app Luiza.
# Os valores vêm pela entrada (não ficam no repositório). Uma linha por dia:
#   DD/MM  jejum  pós-café  pós-almoço  pós-jantar      (use - quando não mediu)
# Ex.: sudo bash scripts/importar-glicemia.sh <<'FIM'
#      25/11 101 110 123 114
#      15/12 -   -   -   110
#      FIM
# Não duplica: se já existe medida no mesmo dia e momento, mantém a que está no app.
# Para a Luna um instante, guarda uma cópia do arquivo antes (luiza.json.antes-importar) e liga de novo.
set -euo pipefail
cd "$(dirname "$0")/.."
. scripts/lib.sh
[ -f .env ] || fail "Arquivo .env não encontrado em $(pwd)"
[ -t 0 ] && fail "Mande as linhas pela entrada (veja o exemplo no começo deste arquivo)."
DIR="$(data_dir)"
FILE="$DIR/luiza.json"
[ -f "$FILE" ] || fail "Não encontrei $FILE (o app Luiza já foi aberto?)"
LINHAS="$(cat)"
NODE=./runtime/node/bin/node
[ -x "$NODE" ] || NODE=node

parar=0
if has_systemd_unit && systemctl is-active --quiet "$LUNA_SERVICE"; then
  info "Parando a Luna um instante…"
  as_root systemctl stop "$LUNA_SERVICE"
  parar=1
fi
religar() { if [ "$parar" = 1 ]; then as_root systemctl start "$LUNA_SERVICE" && ok "Luna ligada de novo."; fi; }
trap religar EXIT

cp -p "$FILE" "$FILE.antes-importar"
TZ_LUNA="$(env_get TZ)"
export LUIZA_FILE="$FILE" LINHAS TZ_LUNA
"$NODE" - <<'JS'
const fs = require('fs');
const crypto = require('crypto');
const file = process.env.LUIZA_FILE;
const tz = process.env.TZ_LUNA || 'America/Sao_Paulo';
const s = JSON.parse(fs.readFileSync(file, 'utf8'));
const defaults = { jejum: '06:45', cafe: '08:30', almoco: '13:30', jantar: '21:00' };
const rem = (s.gluSettings && s.gluSettings.reminders) || {};
const hora = (m) => (rem[m] && rem[m].at) || defaults[m];
const moments = ['jejum', 'cafe', 'almoco', 'jantar'];
const nomes = { jejum: 'jejum', cafe: 'pós-café', almoco: 'pós-almoço', jantar: 'pós-jantar' };

const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const parts = (d) => Object.fromEntries(fmt.formatToParts(d).map((p) => [p.type, p.value]));
const dayOf = (iso) => { const p = parts(new Date(iso)); return `${p.year}-${p.month}-${p.day}`; };
/** Data e hora locais (fuso da Luna) → ISO */
function toIso(day, hm) {
  const [y, mo, d] = day.split('-').map(Number);
  const [h, mi] = hm.split(':').map(Number);
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  const p = parts(new Date(guess));
  const off = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute) - guess;
  return new Date(guess - off).toISOString();
}

const hoje = parts(new Date());
const list = (s.glucose = s.glucose || []);
const have = new Set(list.map((g) => `${dayOf(g.at)}|${g.moment}`));
let added = 0, kept = 0, bad = 0;
for (const raw of process.env.LINHAS.split('\n')) {
  const line = raw.trim();
  if (!line) continue;
  const [dm, ...vals] = line.split(/\s+/);
  const m = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?$/.exec(dm || '');
  if (!m || vals.length > 4) { console.log(`  ignorada (não entendi): ${line}`); bad++; continue; }
  const dd = +m[1], mm = +m[2];
  let yy = m[3] ? +m[3] : +hoje.year;
  if (!m[3] && mm > +hoje.month) yy--; // dezembro anotado em janeiro
  const day = `${yy}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
  vals.forEach((v, i) => {
    if (/^[-–—_]+$/.test(v)) return;
    const n = Number(v.replace(',', '.'));
    if (!Number.isFinite(n) || n < 20 || n > 600) { console.log(`  ignorado ${dm} ${nomes[moments[i]]}: “${v}”`); bad++; return; }
    const key = `${day}|${moments[i]}`;
    if (have.has(key)) { kept++; return; }
    list.push({ id: crypto.randomBytes(6).toString('hex'), at: toIso(day, hora(moments[i])), value: Math.round(n), moment: moments[i], note: 'do caderno', source: 'digitado', by: 'Mamãe' });
    have.add(key);
    added++;
  });
}
list.sort((a, b) => a.at.localeCompare(b.at));
fs.writeFileSync(file, JSON.stringify(s, null, 1), { mode: 0o600 });
console.log(`✓ ${added} medida(s) importada(s)` + (kept ? ` · ${kept} já estavam no app (mantidas)` : '') + (bad ? ` · ${bad} com problema (acima)` : ''));
JS
