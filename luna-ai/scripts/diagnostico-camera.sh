#!/usr/bin/env bash
# Mostra a “conversa” RTSP entre a Luna e uma câmera direta (para descobrir por que ela recusa o vídeo).
# Somente leitura. Tira a senha e o cabeçalho de autorização de tudo que aparece.
# Uso: sudo bash scripts/diagnostico-camera.sh "Entrada"
set -euo pipefail
cd "$(dirname "$0")/.."
NODE=./runtime/node/bin/node
[ -x "$NODE" ] || NODE=node
[ -f .env ] || { echo "Arquivo .env não encontrado em $(pwd)"; exit 1; }
export CAMERA_NOME="${1:-}"

"$NODE" - <<'JS'
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const env = {};
for (const line of fs.readFileSync('.env', 'utf8').split('\n')) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
  if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
}
const ffmpeg = [env.FFMPEG_PATH, path.resolve('runtime/ffmpeg/ffmpeg'), '/usr/bin/ffmpeg', '/usr/local/bin/ffmpeg'].find((p) => p && fs.existsSync(p));
if (!ffmpeg) { console.log('ffmpeg não encontrado (rode: sudo bash scripts/ffmpeg-setup.sh)'); process.exit(1); }

(async () => {
  const url0 = env.DATABASE_URL || 'file:./data/luna.db';
  const rel = url0.replace(/^file:/, '');
  const db = [rel, path.join('apps/api', rel), path.join('apps/api/prisma', rel)].map((p) => path.resolve(p)).find((p) => fs.existsSync(p));
  if (!db) { console.log('Banco da Luna não encontrado.'); process.exit(1); }
  const { PrismaClient } = require(path.resolve('node_modules/@prisma/client'));
  const prisma = new PrismaClient({ datasources: { db: { url: 'file:' + db } } });
  const cams = await prisma.directCamera.findMany({ orderBy: { name: 'asc' } });
  await prisma.$disconnect();
  const want = (process.env.CAMERA_NOME || '').toLowerCase();
  const list = want ? cams.filter((c) => c.name.toLowerCase().includes(want)) : cams;
  if (!list.length) { console.log('Câmeras diretas cadastradas: ' + (cams.map((c) => c.name).join(', ') || '(nenhuma)')); return; }
  const secrets = [];
  for (const c of list) {
    if (c.url.startsWith('tuya://')) { console.log(`\n== ${c.name}: câmera pela nuvem Tuya (sem RTSP direto) ==`); continue; }
    const u = new URL(c.url);
    if (c.username) u.username = encodeURIComponent(c.username);
    if (c.password) { u.password = encodeURIComponent(c.password); secrets.push(c.password, encodeURIComponent(c.password)); }
    const clean = (t) => {
      let s = t.replace(/(rtsps?):\/\/[^@\s'"]*@/g, '$1://');
      for (const x of secrets) if (x) s = s.split(x).join('***');
      return s.replace(/^.*Authorization:.*$/gim, '    Authorization: (oculto)');
    };
    console.log(`\n== ${c.name} · ${clean(c.url)} · salvo: ${c.transport.toUpperCase()} · usuário: ${c.username ? 'sim' : 'não'} · senha: ${c.password ? 'sim' : 'não'} ==`);
    for (const t of ['udp', 'tcp']) {
      const r = spawnSync(ffmpeg, ['-hide_banner', '-nostdin', '-loglevel', 'trace', '-rtsp_transport', t, '-timeout', '8000000', '-i', u.toString(), '-map', '0:v:0', '-frames:v', '1', '-f', 'null', '-'], { encoding: 'utf8', timeout: 20000 });
      const out = clean((r.stderr || '') + (r.error ? `\n${r.error.message}` : ''));
      const keep = out.split('\n').filter((l) => /OPTIONS|DESCRIBE|SETUP|PLAY|RTSP\/1\.0|CSeq|Transport|Content-Base|Session:|WWW-Authenticate|Authorization|a=control|m=video|m=audio|Server:|line=|Sending|Bad Request|Unauthorized|Stream #|Error|error|failed/i.test(l));
      console.log(`\n--- ${t.toUpperCase()} (${r.status === 0 ? 'IMAGEM OK' : 'falhou'}) ---`);
      console.log(keep.slice(0, 80).join('\n') || out.split('\n').slice(-15).join('\n'));
    }
  }
})().catch((e) => { console.log('Erro:', e.message); process.exit(1); });
JS
