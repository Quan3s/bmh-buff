#!/usr/bin/env node
/**
 * BMH Cloud buff đa luồng.
 *
 * Mỗi "lane" là một process buff.mjs độc lập:
 *   - 1 Tor SOCKS port riêng (port-base + i), DataDirectory riêng
 *   - 1 Chrome riêng, tự xoay exit + browser mỗi account
 *   - cùng ghi vào 1 file OUT (append, mỗi dòng email|password)
 *
 * Orchestrator chia quota, chạy song song các lane, xong vòng nào thì
 * đếm lại file OUT và chạy bù phần còn thiếu tới khi đủ --count.
 *
 * Dùng:
 *   HEADLESS=0 xvfb-run -a node buff-multi.mjs --count 100 --threads 4 \
 *     --ref LMEAKK665B --out accounts_100.txt
 *
 * Lưu ý: --count là TỔNG số account muốn có trong OUT (không phải số thêm).
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const arg = (name, def) => {
  const i = args.indexOf('--' + name);
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : def;
};

const COUNT = Math.max(1, Number(arg('count', 40)));
const THREADS = Math.max(1, Number(arg('threads', 4)));
const REF = arg('ref', 'LMEAKK665B');
const OUT = arg('out', 'accounts.txt');
const PROVIDER = arg('provider', 'ws');
const DOMAIN = arg('domain', 'hquaml.de5.net');
const MAIL_FILE = arg('mail-file', process.env.MAIL_FILE || 'mails.jsonl');
const WS_URL = arg('ws-url', process.env.WS_URL || 'wss://snowy-cloud-f577.qu4n5s.workers.dev/ws');
const WS_KEY = arg('ws-key', process.env.WS_KEY || 'asynctas');
const PORT_BASE = Number(arg('port-base', 9051));
const OTP_TIMEOUT = arg('otp-timeout', '180000');
const TRIES = arg('tries', '4');
const DELAY = arg('delay', '1500');
const MAX_ROUNDS = Number(arg('max-rounds', 60));
const STALL_LIMIT = Number(arg('stall-limit', 5));
const HEALTH = arg('health', process.env.HOOK_HEALTH || 'http://127.0.0.1:8080/health');
const START_FROM = Number(arg('start-from', 0)); // line index bắt đầu đếm (nếu file có sẵn acc ngoài phạm vi)

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toTimeString().slice(0, 8), ...a);

const children = new Set();
let shuttingDown = false;

function doneCount() {
  try {
    const lines = fs.readFileSync(OUT, 'utf8').split('\n').filter(Boolean);
    return Math.max(0, lines.length - START_FROM);
  } catch {
    return 0;
  }
}

async function healthOk() {
  try {
    const r = await fetch(HEALTH, { signal: AbortSignal.timeout(8000) });
    return r.ok;
  } catch {
    return false;
  }
}

function prefixLines(stream, prefix) {
  let buf = '';
  stream.setEncoding('utf8');
  stream.on('data', (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      process.stdout.write(`${prefix} ${line}\n`);
    }
  });
  stream.on('end', () => {
    if (buf.trim()) process.stdout.write(`${prefix} ${buf}\n`);
    buf = '';
  });
}

function killAll(reason) {
  if (shuttingDown) return;
  shuttingDown = true;
  log(`dừng: ${reason}`);
  for (const c of children) {
    try { c.kill('SIGTERM'); } catch { /* ignore */ }
  }
  try { execFileSync('pkill', ['-f', 'bmh-tor-'], { stdio: 'ignore' }); } catch { /* ignore */ }
  setTimeout(() => process.exit(130), 3000).unref();
}

process.on('SIGINT', () => killAll('SIGINT'));
process.on('SIGTERM', () => killAll('SIGTERM'));

function runLane(index, quota) {
  const port = PORT_BASE + index;
  const child = spawn(process.execPath, [
    path.join(__dirname, 'buff.mjs'),
    '--count', String(quota),
    '--ref', REF,
    '--provider', PROVIDER,
    '--domain', DOMAIN,
    '--mail-file', MAIL_FILE,
    '--ws-url', WS_URL,
    '--ws-key', WS_KEY,
    '--out', OUT,
    '--tor-rotate',
    '--tor-port', String(port),
    '--tor-log', `/tmp/buff-lane-${port}.tor.log`,
    '--tries', String(TRIES),
    '--otp-timeout', String(OTP_TIMEOUT),
    '--delay', String(DELAY),
    '--restart-every', '1',
  ], { stdio: ['ignore', 'pipe', 'pipe'], env: process.env });

  children.add(child);
  prefixLines(child.stdout, `[L${index + 1}]`);
  prefixLines(child.stderr, `[L${index + 1}]`);
  return new Promise((resolve) => {
    child.on('exit', (code, signal) => {
      children.delete(child);
      resolve({ code, signal });
    });
  });
}

/* ---------------- preflight ---------------- */
if (!fs.existsSync(path.join(__dirname, 'buff.mjs'))) {
  console.error('không thấy buff.mjs cùng thư mục');
  process.exit(1);
}
try {
  execFileSync('which', ['tor'], { stdio: 'ignore' });
} catch {
  console.error('thiếu tor: sudo apt-get install -y tor');
  process.exit(1);
}
// Dọn tor mồ côi của run đa luồng trước (DataDirectory /tmp/bmh-tor-*)
try { execFileSync('pkill', ['-f', 'bmh-tor-'], { stdio: 'ignore' }); } catch { /* không có */ }

if (!(await healthOk()) && PROVIDER === 'hook') {
  console.error(`mail hook không trả lời: ${HEALTH} — bật mail-server + tunnel trước đã`);
  process.exit(2);
}

log(`count=${COUNT} threads=${THREADS} ref=${REF} out=${path.resolve(OUT)}`);
log(`đã có ${doneCount()} account trong file, cần thêm ${Math.max(0, COUNT - doneCount())}`);

/* ---------------- vòng chạy ---------------- */
let rounds = 0;
let stall = 0;

while (true) {
  const have = doneCount();
  const need = COUNT - have;
  if (need <= 0) break;
  if (rounds >= MAX_ROUNDS) {
    log(`hết ${MAX_ROUNDS} vòng, dừng ở ${have}/${COUNT}`);
    break;
  }
  if (stall >= STALL_LIMIT) {
    log(`kẹt ${stall} vòng liền, dừng ở ${have}/${COUNT} — kiểm tra hook/tor/tunnel`);
    break;
  }
  if (PROVIDER === 'hook' && !(await healthOk())) {
    log('mail hook không ok, chờ 20s...');
    await sleep(20000);
    continue;
  }

  const lanes = Math.min(THREADS, need);
  const base = Math.floor(need / lanes);
  const extra = need % lanes;
  const quotas = Array.from({ length: lanes }, (_, i) => base + (i < extra ? 1 : 0));

  log(`vòng ${rounds + 1}: ${have}/${COUNT}, chạy ${lanes} lane [${quotas.join(',')}]`);
  const t0 = Date.now();
  await Promise.all(quotas.map((q, i) => runLane(i, q)));

  const now = doneCount();
  log(`vòng ${rounds + 1} xong sau ${Math.round((Date.now() - t0) / 1000)}s: ${now}/${COUNT} (+${now - have})`);
  if (now <= have) stall++; else stall = 0;
  rounds++;
  if (now < COUNT) await sleep(3000);
}

const final = doneCount();
log(`DONE ${final}/${COUNT} -> ${path.resolve(OUT)}`);
try { execFileSync('pkill', ['-f', 'bmh-tor-'], { stdio: 'ignore' }); } catch { /* ignore */ }
process.exit(final >= COUNT ? 0 : 1);
