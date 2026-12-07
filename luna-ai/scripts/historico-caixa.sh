#!/usr/bin/env bash
# Mostra, lado a lado, o que a caixa de areia mandou ao Home Assistant e as visitas que a Luna
# registrou — para conferir e acertar a contagem por gato. Somente leitura; não mostra o token.
# Uso: sudo bash scripts/historico-caixa.sh [horas]   (padrão: 48 horas)
set -euo pipefail
cd "$(dirname "$0")/.."
NODE=./runtime/node/bin/node
[ -x "$NODE" ] || NODE=node
[ -f .env ] || { echo "Arquivo .env não encontrado em $(pwd)"; exit 1; }
export HORAS="${1:-48}"

"$NODE" - <<'JS'
const fs = require('fs');
const path = require('path');
const env = {};
for (const line of fs.readFileSync('.env', 'utf8').split('\n')) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
  if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
}
const tz = env.TZ || 'America/Sao_Paulo';
const hora = (d) => new Intl.DateTimeFormat('pt-BR', { timeZone: tz, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(new Date(d));
const horas = Number(process.env.HORAS) || 48;
const start = new Date(Date.now() - horas * 3600_000).toISOString();
const end = new Date().toISOString(); // sem o fim, o Home Assistant devolve só 24 h a partir do início
const ha = env.HA_URL.replace(/\/$/, '');
const auth = { headers: { Authorization: 'Bearer ' + env.HA_TOKEN } };

(async () => {
  const states = await (await fetch(ha + '/api/states', auth)).json();
  const weights = states.filter((s) => s.entity_id.startsWith('sensor.') && s.entity_id.endsWith('_cat_weight'));
  if (!weights.length) return console.log('Não encontrei a caixa de areia (sensor …_cat_weight) no Home Assistant.');
  const prefix = weights[0].entity_id.slice('sensor.'.length, -'_cat_weight'.length);
  const ids = states.map((s) => s.entity_id).filter((id) => id.split('.')[1].startsWith(prefix + '_'));

  // 1) O que a caixa mandou (histórico do Home Assistant)
  const url = `${ha}/api/history/period/${encodeURIComponent(start)}?filter_entity_id=${ids.join(',')}&end_time=${encodeURIComponent(end)}&no_attributes&significant_changes_only=0`;
  const hist = await (await fetch(url, auth)).json();
  const rows = [];
  for (const serie of hist) for (const s of serie) rows.push([s.last_changed, s.entity_id.split('.')[1].slice(prefix.length + 1), s.state]);
  rows.sort((a, b) => a[0].localeCompare(b[0]));
  console.log(`== O que a caixa mandou ao Home Assistant (últimas ${horas} h) ==`);
  let prev = {};
  for (const [t, k, v] of rows) {
    if (prev[k] === v) continue;
    prev[k] = v;
    console.log(`${hora(t)}  ${k.padEnd(22)} ${v}`);
  }

  // 2) O que a Luna registrou
  console.log(`\n== Visitas registradas pela Luna (últimas ${horas} h) ==`);
  try {
    const url0 = env.DATABASE_URL || 'file:./data/luna.db';
    const rel = url0.replace(/^file:/, '');
    const candidates = [rel, path.join('apps/api', rel), path.join('apps/api/prisma', rel)].map((p) => path.resolve(p));
    const db = candidates.find((p) => fs.existsSync(p));
    if (!db) throw new Error('banco da Luna não encontrado');
    const { PrismaClient } = require(path.resolve('node_modules/@prisma/client'));
    const prisma = new PrismaClient({ datasources: { db: { url: 'file:' + db } } });
    const visits = await prisma.litterVisit.findMany({ where: { at: { gte: new Date(start) } }, orderBy: { at: 'asc' }, include: { cat: true } });
    for (const v of visits) console.log(`${hora(v.at)}  peso=${v.weightKg ?? '-'} kg  duração=${v.durationS ?? '-'} s  gato=${v.cat?.name ?? '(não reconhecido)'}`);
    if (!visits.length) console.log('(nenhuma)');
    const cats = await prisma.litterCat.findMany({ orderBy: { slot: 'asc' } });
    console.log('\n== Gatos e peso de referência ==');
    for (const c of cats) console.log(`${c.name.padEnd(10)} ${c.weightKg ?? '(aprendendo)'} kg${c.weightSet ? ' (informado)' : ''}`);
    await prisma.$disconnect();
  } catch (e) {
    console.log('Não consegui ler as visitas da Luna:', e.message);
  }

  // 3) O registro da própria caixa na nuvem Tuya (o mesmo do Diário do Smart Life)
  console.log(`\n== Registro da caixa na nuvem Tuya (últimas ${horas} h) ==`);
  if (!env.TUYA_ACCESS_ID || !env.TUYA_ACCESS_SECRET) return console.log('(nuvem Tuya não configurada no .env)');
  try {
    const crypto = require('crypto');
    const base = (env.TUYA_ENDPOINT || 'https://openapi.tuyaus.com').replace(/\/$/, '');
    let token = '';
    const call = async (p) => {
      const [pp, q] = p.split('?');
      const signed = q ? `${pp}?${q.split('&').sort().join('&')}` : pp;
      const t = String(Date.now()), nonce = crypto.randomUUID();
      const str = ['GET', crypto.createHash('sha256').update('').digest('hex'), '', signed].join('\n');
      const sign = crypto.createHmac('sha256', env.TUYA_ACCESS_SECRET).update(env.TUYA_ACCESS_ID + token + t + nonce + str).digest('hex').toUpperCase();
      const h = { client_id: env.TUYA_ACCESS_ID, t, nonce, sign_method: 'HMAC-SHA256', sign };
      if (token) h.access_token = token;
      const j = await (await fetch(base + signed, { headers: h })).json();
      if (!j.success) throw new Error(`a nuvem recusou ${pp.replace(/[a-z0-9]{16,}/gi, '…')}: código ${j.code} ${j.msg}`);
      return j.result;
    };
    token = (await call('/v1.0/token?grant_type=1')).access_token;
    const r = await call('/v1.0/iot-01/associated-users/devices?size=100');
    const devs = Array.isArray(r) ? r : r.devices || [];
    const box = devs.find((d) => d.category === 'msp') || devs.find((d) => /litter|areia|caixa/i.test(d.name || ''));
    if (!box) return console.log('Não achei a caixa de areia na conta ligada à nuvem.');
    const model = JSON.parse((await call(`/v2.0/cloud/thing/${box.id}/model`)).model || '{}');
    const props = (model.services || []).flatMap((s) => s.properties || []);
    const codes = props.map((p) => p.code).filter((c) => /weight|excretion|times|duration/i.test(c));
    console.log('Códigos da caixa:', codes.join(', ') || '(nenhum)');
    if (!codes.length) return;
    const now = Date.now();
    const logs = (await call(`/v2.0/cloud/thing/${box.id}/report-logs?codes=${codes.join(',')}&end_time=${now}&size=100&start_time=${now - horas * 3600_000}`)).logs || [];
    logs.sort((a, b) => a.event_time - b.event_time);
    for (const l of logs) console.log(`${hora(l.event_time)}  ${l.code.padEnd(22)} ${l.value}`);
    if (!logs.length) console.log('(nada no registro)');
  } catch (e) {
    console.log('Não consegui ler a nuvem Tuya:', e.message);
  }
})().catch((e) => { console.log('Erro:', e.message); process.exit(1); });
JS

echo
echo "== O que a Luna anotou no log (última hora) =="
journalctl -u luna-ai --since "1 hour ago" --no-pager 2>/dev/null | grep "caixa de areia" | tail -n 20 || true
