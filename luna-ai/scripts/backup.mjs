// Cópia de segurança dos dados da Luna para outro HD. Roda todo dia pelo timer luna-backup (root).
// Uso: node scripts/backup.mjs <pasta dos dados> <pasta de destino> [arquivo .env]
//
// O que vai:
//  - diario/AAAA-MM-DD/: banco (cópia consistente), todos os .json dos módulos (Luiza, carro, gatos…),
//    o .env (chaves; a pasta é só do root) e pastas pequenas. Guarda os últimos 30 dias.
//  - arquivos/: fotos e anexos (álbum, fotos dos gatos e aparelhos, notas do carro, recados), copiados
//    só quando mudam. O que foi apagado na Luna continua guardado aqui.
// O que não vai (dá para refazer ou é grande demais): gravações das câmeras, miniaturas, cache,
// modelos de IA baixados, eventos das câmeras e os backups antigos do banco.
// No fim grava <dados>/backup-status.json, que a Luna lê para mostrar e avisar se falhar.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const [dataDir, destRoot, envFile] = process.argv.slice(2);
const KEEP_DAYS = Number(process.env.BACKUP_KEEP_DAYS || 30);
const MIRROR = ['photos', 'device-photos', 'cat-photos', 'car-notes', 'recados'];
const SKIP = new Set(['backups', 'thumbs', 'gravacoes-cache', 'models', 'events', 'go2rtc.pid', 'diag.log', 'backup-status.json', 'lost+found']);
const statusFile = dataDir ? path.join(dataDir, 'backup-status.json') : null;
const started = Date.now();
const pad = (n) => String(n).padStart(2, '0');
const now = new Date();
const day = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;

function writeStatus(s) {
  if (!statusFile) return;
  try {
    let prev = {};
    try {
      prev = JSON.parse(fs.readFileSync(statusFile, 'utf8'));
    } catch {
      /* primeira vez */
    }
    // Se falhar, os números da última cópia boa continuam (a tela mostra o que está guardado)
    const base = s.ok ? s : { ...prev, ...s };
    const out = { ...base, at: new Date().toISOString(), lastOk: s.ok ? new Date().toISOString() : (prev.lastOk ?? null), seconds: Math.round((Date.now() - started) / 1000) };
    fs.writeFileSync(statusFile, JSON.stringify(out, null, 1), { mode: 0o644 });
    // A Luna roda com o usuário dela: o arquivo fica com o mesmo dono da pasta de dados
    const st = fs.statSync(dataDir);
    fs.chownSync(statusFile, st.uid, st.gid);
  } catch (e) {
    console.error('Não consegui gravar o status:', e.message);
  }
}
function fail(msg) {
  console.error('✗ ' + msg);
  writeStatus({ ok: false, error: msg, dest: destRoot ?? null });
  process.exit(1);
}

if (!dataDir || !destRoot) fail('Uso: node scripts/backup.mjs <dados> <destino> [.env]');
if (!fs.existsSync(dataDir)) fail(`Pasta dos dados não encontrada: ${dataDir}`);
if (!fs.existsSync(destRoot)) fail(`O HD da cópia não está montado (${destRoot} não existe).`);
// Precisa ser OUTRO disco: no mesmo disco a cópia não protege de nada
const dev = (p) => fs.statSync(p).dev;
if (process.env.BACKUP_ALLOW_SAME_DISK !== '1' && dev(destRoot) === dev(dataDir)) fail(`${destRoot} está no mesmo disco dos dados. Monte o outro HD (ou ele não foi montado depois de religar).`);

const dest = path.join(destRoot, 'LunaBackup');
const dailyRoot = path.join(dest, 'diario');
const today = path.join(dailyRoot, day);
const tmp = today + '.parcial';
fs.mkdirSync(dailyRoot, { recursive: true, mode: 0o700 });
fs.chmodSync(dest, 0o700);
fs.rmSync(tmp, { recursive: true, force: true });
fs.mkdirSync(tmp, { recursive: true, mode: 0o700 });

let files = 0;
let bytes = 0;
const copyFile = (from, to) => {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
  const st = fs.statSync(from);
  fs.utimesSync(to, st.atime, st.mtime);
  files++;
  bytes += st.size;
};
const copyTree = (from, to) => {
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    const a = path.join(from, e.name);
    const b = path.join(to, e.name);
    if (e.isDirectory()) copyTree(a, b);
    else if (e.isFile()) copyFile(a, b);
  }
};

// 1) Banco: cópia consistente mesmo com a Luna rodando
function backupDb(src, to) {
  try {
    execFileSync('sqlite3', [src, `.backup '${to.replace(/'/g, "''")}'`], { stdio: 'pipe' });
    return 'sqlite3';
  } catch {
    /* sem sqlite3 no ZimaOS: usa o SQLite que vem no Node */
  }
  try {
    const { DatabaseSync } = sqliteModule();
    const db = new DatabaseSync(src);
    db.exec(`VACUUM INTO '${to.replace(/'/g, "''")}'`);
    db.close();
    return 'node:sqlite';
  } catch {
    fs.copyFileSync(src, to);
    for (const ext of ['-wal', '-shm']) if (fs.existsSync(src + ext)) fs.copyFileSync(src + ext, to + ext);
    return 'cópia simples';
  }
}
/** SQLite que vem no Node 22.13+ (sem ele, lança e cai na cópia simples) */
function sqliteModule() {
  const m = process.getBuiltinModule?.('node:sqlite');
  if (!m) throw new Error('sem node:sqlite');
  return m;
}

try {
  let dbHow = null;
  for (const e of fs.readdirSync(dataDir, { withFileTypes: true })) {
    if (SKIP.has(e.name) || MIRROR.includes(e.name)) continue;
    const a = path.join(dataDir, e.name);
    const b = path.join(tmp, e.name);
    if (e.isFile() && /\.db$/.test(e.name)) {
      dbHow = backupDb(a, b);
      files++;
      bytes += fs.statSync(b).size;
    } else if (e.isFile() && /\.db-(wal|shm|journal)$/.test(e.name)) continue;
    else if (e.isFile()) copyFile(a, b);
    else if (e.isDirectory()) copyTree(a, b);
  }
  if (envFile && fs.existsSync(envFile)) {
    copyFile(envFile, path.join(tmp, 'env.txt'));
    fs.chmodSync(path.join(tmp, 'env.txt'), 0o600);
  }
  fs.rmSync(today, { recursive: true, force: true });
  fs.renameSync(tmp, today);
  const dailyBytes = bytes;

  // 2) Fotos e anexos: só o que é novo ou mudou
  let mirrored = 0;
  let mirrorBytes = 0;
  const mirror = (from, to) => {
    for (const e of fs.readdirSync(from, { withFileTypes: true })) {
      const a = path.join(from, e.name);
      const b = path.join(to, e.name);
      if (e.isDirectory()) mirror(a, b);
      else if (e.isFile()) {
        const sa = fs.statSync(a);
        mirrorBytes += sa.size;
        let same = false;
        try {
          const sb = fs.statSync(b);
          same = sb.size === sa.size && Math.abs(sb.mtimeMs - sa.mtimeMs) < 2000;
        } catch {
          /* ainda não existe */
        }
        if (!same) {
          copyFile(a, b);
          mirrored++;
        }
      }
    }
  };
  for (const d of MIRROR) {
    const a = path.join(dataDir, d);
    if (fs.existsSync(a)) mirror(a, path.join(dest, 'arquivos', d));
  }

  // 3) Dias antigos saem (mantém os últimos KEEP_DAYS)
  const days = fs
    .readdirSync(dailyRoot)
    .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
    .sort();
  for (const old of days.slice(0, Math.max(0, days.length - KEEP_DAYS))) fs.rmSync(path.join(dailyRoot, old), { recursive: true, force: true });
  for (const d of fs.readdirSync(dailyRoot)) if (d.endsWith('.parcial')) fs.rmSync(path.join(dailyRoot, d), { recursive: true, force: true });

  let free = null;
  let total = null;
  try {
    const s = fs.statfsSync(destRoot);
    free = s.bavail * s.bsize;
    total = s.blocks * s.bsize;
  } catch {
    /* Node antigo */
  }
  const keptDays = days.slice(Math.max(0, days.length - KEEP_DAYS));
  const kept = keptDays.length;
  writeStatus({
    ok: true,
    error: null,
    dest,
    day,
    files,
    bytes,
    mirrored,
    kept,
    keepDays: KEEP_DAYS,
    oldest: keptDays[0] ?? day,
    // Tamanho de uma cópia completa: o dia de hoje + todas as fotos e anexos guardados
    sizeBytes: dailyBytes + mirrorBytes,
    freeBytes: free,
    totalBytes: total,
    db: dbHow,
  });
  console.log(`✓ Cópia de ${day} em ${dest}: ${files} arquivos (${(bytes / 1024 ** 2).toFixed(1)} MB), ${mirrored} fotos/anexos novos, ${kept} dias guardados. Banco: ${dbHow ?? 'nenhum'}.`);
} catch (e) {
  fs.rmSync(tmp, { recursive: true, force: true });
  fail(`A cópia falhou: ${e.code === 'ENOSPC' ? 'o HD da cópia está cheio' : e.message}`);
}
