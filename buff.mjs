#!/usr/bin/env node
/**
 * BMH Cloud invite buff.
 * Mỗi lượt: đăng ký account mới với referral -> verify OTP.
 *
 * Nhận OTP theo 2 kiểu:
 *   --provider hook      đọc mail hook (mails.jsonl) như cũ
 *   --provider tempmail  hộp thư tạm tempmail.plus (domain fexsend.com)
 *
 * Turnstile: tự click checkbox khi widget hiện ra (cần Chrome headful + xvfb).
 * Browser: ưu tiên rebrowser-puppeteer-core (vá leak CDP), fallback puppeteer-core.
 *
 * Dùng:
 *   xvfb-run -a node buff.mjs --count 5 --ref LMEAKK665B
 *   xvfb-run -a node buff.mjs --count 5 --ref LMEAKK665B --tor-rotate
 *   xvfb-run -a node buff.mjs --count 5 --ref LMEAKK665B --proxy-file proxies.txt
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';

const args = process.argv.slice(2);
const arg = (name, def) => {
  const i = args.indexOf('--' + name);
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : def;
};
const flag = (name) => args.includes('--' + name);

const COUNT = Number(arg('count', 1));
const REF = arg('ref', 'LMEAKK665B');
const PROVIDER = arg('provider', process.env.MAIL_PROVIDER || 'ws'); // ws | hook | tempmail
const DOMAIN = arg('domain', 'hquaml.de5.net');
const TEMPMAIL_DOMAIN = arg('tempmail-domain', process.env.TEMPMAIL_DOMAIN || '');
const WS_URL = arg('ws-url', process.env.WS_URL || 'wss://snowy-cloud-f577.qu4n5s.workers.dev/ws');
const WS_KEY = arg('ws-key', process.env.WS_KEY || 'asynctas');
const SITE = arg('site', 'https://cloud.bmhien.xyz');
const MAIL_FILE = arg('mail-file', process.env.MAIL_FILE || 'mails.jsonl');
const OUT = arg('out', 'accounts.txt');
const BROWSER_PATH = arg('browser', process.env.BROWSER_PATH || '');
const PROXY_FILE = arg('proxy-file', '');
const PROXY = arg('proxy', '');
const DELAY_MS = Number(arg('delay', 3000));
const RESTART_EVERY = Math.max(1, Number(arg('restart-every', 1)));
const MAX_TRIES = Math.max(1, Number(arg('tries', 4)));
const TOR_ROTATE = flag('tor-rotate');
const TOR_PORT = Number(arg('tor-port', 9050));
const TOR_DATA = arg('tor-data', `/tmp/bmh-tor-${TOR_PORT}`);
const TOR_LOG = arg('tor-log', `/tmp/tor-${TOR_PORT}.log`);
const TAG = arg('tag', '');
const OTP_TIMEOUT = Number(arg('otp-timeout', 240000));
const REG_TIMEOUT = Number(arg('reg-timeout', 60000));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toTimeString().slice(0, 8), TAG ? `[${TAG}]` : '', ...a);

const proxies = PROXY_FILE && fs.existsSync(PROXY_FILE)
  ? fs.readFileSync(PROXY_FILE, 'utf8').split(/\r?\n/).map((x) => x.trim()).filter(Boolean)
  : (PROXY ? [PROXY] : []);

function randomPassword() {
  const chars = 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const pick = (n) => Array.from({ length: n }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
  return 'Bmh@' + pick(8) + 'A1';
}

function findBrowser() {
  if (BROWSER_PATH && fs.existsSync(BROWSER_PATH)) return BROWSER_PATH;
  const candidates = [];
  const pwDir = path.join(process.env.HOME || '', '.cache/ms-playwright');
  if (fs.existsSync(pwDir)) {
    for (const d of fs.readdirSync(pwDir).filter((x) => x.startsWith('chromium-')).sort().reverse()) {
      candidates.push(path.join(pwDir, d, 'chrome-linux64', 'chrome'));
    }
  }
  candidates.push(
    '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser',
    '/opt/google/chrome/chrome',
  );
  const hit = candidates.find((p) => fs.existsSync(p));
  if (!hit) throw new Error('không tìm thấy Chrome, truyền --browser /đường/dẫn/chrome');
  return hit;
}

async function loadPuppeteer() {
  for (const name of ['rebrowser-puppeteer-core', 'puppeteer-core']) {
    try {
      const mod = await import(name);
      const p = mod.default || mod;
      if (p?.launch) return p;
    } catch { /* thử package tiếp theo */ }
  }
  throw new Error('thiếu puppeteer-core: npm install');
}

const puppeteer = await loadPuppeteer();
const CHROME = findBrowser();
if (!['ws', 'hook', 'tempmail'].includes(PROVIDER)) throw new Error(`provider không hợp lệ: ${PROVIDER}`);
if (PROVIDER === 'tempmail' && !TEMPMAIL_DOMAIN) throw new Error('--provider tempmail cần --tempmail-domain <domain có MX>');
log(`browser: ${CHROME}`);

/* ---------------- mail ---------------- */

function readMails() {
  if (!fs.existsSync(MAIL_FILE)) return [];
  return fs.readFileSync(MAIL_FILE, 'utf8').trim().split('\n').filter(Boolean)
    .map((l) => { try { return JSON.parse(l); } catch { return null; } })
    .filter(Boolean);
}

// Đọc tăng dần: nhiều worker cùng tail 1 file, mỗi worker giữ offset riêng.
let mailPos = 0;
function readNewMails() {
  if (!fs.existsSync(MAIL_FILE)) return [];
  const size = fs.statSync(MAIL_FILE).size;
  if (mailPos === 0) mailPos = Math.max(0, size - 1_500_000); // lùi 1.5MB cho mail vừa tới
  if (size < mailPos) mailPos = 0;
  if (size === mailPos) return [];
  const fd = fs.openSync(MAIL_FILE, 'r');
  const buf = Buffer.alloc(size - mailPos);
  let read = 0;
  try { read = fs.readSync(fd, buf, 0, buf.length, mailPos); } finally { fs.closeSync(fd); }
  const chunk = buf.subarray(0, read);
  const cut = chunk.lastIndexOf(0x0a); // chỉ xử lý dòng đã trọn
  if (cut < 0) return [];
  const done = chunk.subarray(0, cut + 1);
  mailPos += done.length;
  return done.toString('utf8').split('\n').filter(Boolean)
    .map((l) => { try { return JSON.parse(l); } catch { return null; } })
    .filter(Boolean);
}

async function hookCode(email, timeoutMs) {
  const t0 = Date.now();
  const needle = email.toLowerCase();
  while (Date.now() - t0 < timeoutMs) {
    await sleep(2000);
    for (const m of readNewMails()) {
      if (!String(m.to || '').toLowerCase().includes(needle)) continue;
      const raw = String(m.raw || '');
      const mm = raw.match(/verification code is (\d{6})/i) || raw.match(/\b(\d{6})\b/);
      if (mm) return mm[1];
    }
  }
  return null;
}

const TM_BASE = 'https://tempmail.plus';
const tmUrl = (email) => `${TM_BASE}/api/mails?email=${encodeURIComponent(email)}&limit=20`;

function extractCode(obj) {
  const strings = [];
  const walk = (v, key = '') => {
    if (typeof v === 'string') strings.push({ k: key, v });
    else if (Array.isArray(v)) v.forEach((x) => walk(x, key));
    else if (v && typeof v === 'object') for (const [k, val] of Object.entries(v)) walk(val, k);
  };
  walk(obj);
  const blob = strings.map((s) => `${s.k}: ${s.v}`).join('\n');
  const m1 = blob.match(/(?:code|código|mã|xác minh|verification)[^\d]{0,80}(\d{6})/i);
  if (m1) return m1[1];
  const skip = new Set([String(obj?.mail_id ?? ''), String(obj?.id ?? '')]);
  for (const m of blob.matchAll(/\b(\d{6})\b/g)) if (!skip.has(m[1])) return m[1];
  return null;
}

async function tempmailCode(email, timeoutMs) {
  const t0 = Date.now();
  const seen = new Set();
  while (Date.now() - t0 < timeoutMs) {
    try {
      const list = await fetch(tmUrl(email), { cache: 'no-store' }).then((r) => r.json());
      for (const m of list.mail_list || []) {
        if (seen.has(m.mail_id)) continue;
        seen.add(m.mail_id);
        const det = await fetch(`${TM_BASE}/api/mails/${m.mail_id}?email=${encodeURIComponent(email)}`, { cache: 'no-store' })
          .then((r) => r.json()).catch(() => null);
        const code = extractCode(det || m);
        if (code) {
          log(`  mail: ${m.subject || m.mail_subject || '(no subject)'} -> code ${code}`);
          return code;
        }
      }
    } catch (e) {
      log(`  poll mail lỗi: ${e.message}`);
    }
    await sleep(4000);
  }
  return null;
}

/* ---------------- mail qua WebSocket (Worker hub) ---------------- */

const wsInbox = []; // mail nhận qua WebSocket, giữ tối đa 1000
let wsConn = null;
let wsPingTimer = null;

function wsConnect() {
  if (wsConn) return;
  const WS = globalThis.WebSocket;
  if (!WS) throw new Error('Node quá cũ: không có WebSocket toàn cục (cần Node >= 22)');
  const url = `${WS_URL}${WS_URL.includes('?') ? '&' : '?'}key=${encodeURIComponent(WS_KEY)}`;
  const s = new WS(url);
  wsConn = s;
  s.onopen = () => {
    clearInterval(wsPingTimer);
    wsPingTimer = setInterval(() => { try { s.send('ping'); } catch { /* ignore */ } }, 25000);
  };
  s.onmessage = (ev) => {
    const data = typeof ev.data === 'string' ? ev.data : (ev.data?.toString?.() ?? '');
    if (data === 'pong') return;
    try {
      const m = JSON.parse(data);
      if (m && m.to) {
        wsInbox.push(m);
        if (wsInbox.length > 1000) wsInbox.splice(0, wsInbox.length - 1000);
      }
    } catch { /* bỏ mail hỏng */ }
  };
  const drop = () => {
    if (wsConn !== s) return;
    clearInterval(wsPingTimer);
    wsConn = null;
    setTimeout(wsConnect, 3000).unref?.();
  };
  s.onclose = drop;
  s.onerror = () => { try { s.close(); } catch { /* ignore */ } drop(); };
}

async function wsCode(email, timeoutMs) {
  wsConnect();
  const needle = email.toLowerCase();
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    for (let i = 0; i < wsInbox.length; i++) {
      const m = wsInbox[i];
      if (!String(m.to || '').toLowerCase().includes(needle)) continue;
      wsInbox.splice(0, i + 1); // bỏ các mail cũ hơn
      const raw = String(m.raw || '');
      const mm = raw.match(/verification code is (\d{6})/i) || raw.match(/\b(\d{6})\b/);
      if (mm) return mm[1];
      break;
    }
    await sleep(1000);
  }
  return null;
}

/* ---------------- browser ---------------- */

async function launch(proxy) {
  const flags = [
    '--no-sandbox',
    '--disable-setuid-sandbox',
    '--disable-dev-shm-usage',
    '--lang=en-US',
    '--window-size=1280,900',
    '--disable-blink-features=AutomationControlled',
    '--webrtc-ip-handling-policy=disable_non_proxied_udp',
    '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
  ];
  if (proxy) flags.push(`--proxy-server=${proxy}`);
  return puppeteer.launch({
    executablePath: CHROME,
    headless: process.env.HEADLESS === '1',
    args: flags,
    ignoreDefaultArgs: ['--enable-automation'],
    defaultViewport: { width: 1280, height: 900 },
  });
}

let torProc = null;

function killOwnTor() {
  if (torProc && torProc.pid) {
    try { process.kill(torProc.pid, 'SIGTERM'); } catch { /* đã chết */ }
  }
}

async function stopOwnTor() {
  const p = torProc;
  torProc = null;
  if (!p || p.exitCode !== null) return;
  await new Promise((resolve) => {
    const t = setTimeout(resolve, 4000);
    p.once('exit', () => { clearTimeout(t); resolve(); });
    try { p.kill('SIGTERM'); } catch { clearTimeout(t); resolve(); }
  });
}

function killTorOnPort(port) {
  // Chỉ dọn tor cũ chiếm đúng port này (worker trước bị kill cứng để lại orphan)
  try { execFileSync('pkill', ['-f', `SocksPort ${port} `], { stdio: 'ignore' }); } catch { /* không có */ }
}

async function rotateTor() {
  await stopOwnTor();
  killTorOnPort(TOR_PORT);
  await sleep(700);
  try { fs.mkdirSync(TOR_DATA, { recursive: true }); } catch { /* ignore */ }
  try { fs.writeFileSync(TOR_LOG, ''); } catch { /* ignore */ }
  const fd = fs.openSync(TOR_LOG, 'a');
  const p = spawn('tor', [
    '--SocksPort', String(TOR_PORT),
    '--ControlPort', '0',
    '--DataDirectory', TOR_DATA,
  ], { stdio: ['ignore', fd, fd] });
  fs.closeSync(fd);
  torProc = p;
  torProc.once('exit', () => { if (torProc === p) torProc = null; });
  for (let i = 0; i < 90; i++) {
    try {
      if (fs.readFileSync(TOR_LOG, 'utf8').includes('Bootstrapped 100')) return;
    } catch { /* chưa có file */ }
    if (p.exitCode !== null) {
      let tail = '';
      try { tail = fs.readFileSync(TOR_LOG, 'utf8').slice(-300); } catch { /* ignore */ }
      throw new Error(`tor exit ${p.exitCode}: ${tail}`);
    }
    await sleep(1000);
  }
  throw new Error('tor không bootstrap được');
}

async function solveTurnstile(page, index) {
  const deadline = Date.now() + 150000;
  let clicks = 0;
  let lastClick = 0;
  while (Date.now() < deadline) {
    const st = await page.evaluate(() => {
      const input = document.querySelector('input[name="cf-turnstile-response"]');
      const r = document.querySelector('.turnstile-host')?.getBoundingClientRect();
      const body = document.body.innerText || '';
      return {
        token: input?.value || '',
        h: r ? r.height : 0, x: r?.x || 0, y: r?.y || 0,
        failed: /Verification failed|Security check could not load/i.test(body),
      };
    }).catch(() => null);
    if (st?.token) return st.token;
    if (st?.failed) throw new Error('turnstile báo lỗi (verification failed)');
    if (st && st.h > 20 && clicks < 5 && Date.now() - lastClick > 7000) {
      const cx = st.x + 38;
      const cy = st.y + st.h / 2;
      await page.mouse.move(cx - 90 - Math.random() * 140, cy - 60 - Math.random() * 100, { steps: 8 }).catch(() => {});
      await page.mouse.move(cx, cy, { steps: 10 }).catch(() => {});
      await sleep(400 + Math.random() * 700);
      await page.mouse.down().catch(() => {});
      await sleep(70 + Math.random() * 80);
      await page.mouse.up().catch(() => {});
      clicks++;
      lastClick = Date.now();
      log(`[${index}] turnstile: click #${clicks}`);
    }
    await sleep(1000);
  }
  return '';
}

function clearField(page, selector) {
  return page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return;
    el.focus();
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    setter?.call(el, '');
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }, selector);
}

async function buffOne(index, proxy, browser) {
  const local = 'bmh' + Math.random().toString(36).slice(2, 10);
  const email = `${local}@${PROVIDER === 'tempmail' ? TEMPMAIL_DOMAIN : DOMAIN}`;
  const password = randomPassword();
  if (PROVIDER === 'ws') wsConnect(); // kết nối sớm để không miss OTP đầu tiên
  const page = await browser.newPage();
  try {
    let regReq = null;
    page.on('request', (req) => {
      if (/\/api\/register$/.test(req.url()) && req.method() === 'POST') {
        try { regReq = JSON.parse(req.postData() || '{}'); } catch { /* ignore */ }
      }
    });

    const regUrl = `${SITE}/register?ref=${encodeURIComponent(REF)}`;
    log(`[${index}] ${email} - mở form`);
    await page.goto(regUrl, { waitUntil: 'domcontentloaded', timeout: 150000 });
    await page.waitForSelector('input[name=email]', { timeout: 90000 }).catch(async () => {
      log(`[${index}] chưa thấy form, tải lại...`);
      await page.goto(regUrl, { waitUntil: 'domcontentloaded', timeout: 150000 }).catch(() => {});
      await page.waitForSelector('input[name=email]', { timeout: 90000 });
    });

    await page.type('input[name=email]', email, { delay: 35 });
    await page.type('input[name=password]', password, { delay: 35 });
    if (await page.$('input[name=referral_code]')) {
      await clearField(page, 'input[name=referral_code]');
      await page.type('input[name=referral_code]', REF, { delay: 25 });
      const refVal = await page.$eval('input[name=referral_code]', (el) => el.value).catch(() => '');
      if (refVal !== REF) log(`[${index}] ⚠️ ref trong form = "${refVal}" (mong đợi "${REF}")`);
    }
    await page.evaluate(() => {
      const c = document.querySelector('input[name=accept_terms]');
      if (c && !c.checked) c.click();
    });

    const token = await solveTurnstile(page, index);
    if (!token) throw new Error('turnstile timeout (không có token)');
    log(`[${index}] turnstile ok (${token.length} ký tự), submit`);

    const regWait = page.waitForResponse(
      (r) => /\/api\/register$/.test(r.url()) && r.request().method() === 'POST',
      { timeout: REG_TIMEOUT },
    ).catch(() => null);
    await page.evaluate(() => {
      const b = [...document.querySelectorAll('button')].find((x) => /create account/i.test((x.innerText || '').trim()));
      b?.click();
    });
    const regRes = await regWait;
    if (!regRes) throw new Error('không thấy response /api/register');
    const regBody = await regRes.text().catch(() => '');
    if (regRes.status() !== 202) throw new Error(`register ${regRes.status()}: ${regBody.slice(0, 160)}`);

    const signup = JSON.parse(regBody);
    log(`[${index}] ref gửi lên: ${regReq?.referral_code || '(không có)'} - chờ OTP...`);
    const code = PROVIDER === 'ws'
      ? await wsCode(email, OTP_TIMEOUT)
      : PROVIDER === 'hook' ? await hookCode(email, OTP_TIMEOUT) : await tempmailCode(email, OTP_TIMEOUT);
    if (!code) throw new Error('OTP timeout');

    const out = await page.evaluate(async (signupId, otp) => {
      const r = await fetch('/api/register/verify', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ signup_id: signupId, code: otp, language: 'en', language_chosen: true }),
      });
      return r.status + ' ' + await r.text();
    }, signup.signup_id, code);
    if (!out.startsWith('201') && !out.startsWith('200')) throw new Error('verify: ' + out.slice(0, 200));

    fs.appendFileSync(OUT, `${email}|${password}\n`);
    log(`[${index}] ✅ verified ${email} (proxy: ${proxy || 'direct'})`);
    return { email, password, proxy: proxy || null };
  } finally {
    await page.close().catch(() => {});
  }
}

/* ---------------- main ---------------- */

const results = [];
let browser = null;
let currentProxy = null;
let needFresh = true;

async function closeBrowser() {
  if (browser) await browser.close().catch(() => {});
  browser = null;
  currentProxy = null;
}

try {
  for (let i = 1; i <= COUNT; i++) {
    const proxy = TOR_ROTATE ? `socks5://127.0.0.1:${TOR_PORT}` : (proxies.length ? proxies[(i - 1) % proxies.length] : null);
    let ok = false;
    for (let attempt = 1; attempt <= MAX_TRIES && !ok; attempt++) {
      try {
        if (needFresh || !browser || proxy !== currentProxy) {
          await closeBrowser();
          if (TOR_ROTATE) {
            log(`[${i}] đổi Tor exit...`);
            await rotateTor();
          }
          browser = await launch(proxy);
          currentProxy = proxy;
          needFresh = false;
        }
        results.push(await buffOne(i, proxy, browser));
        ok = true;
      } catch (e) {
        log(`[${i}] ❌ try ${attempt}/${MAX_TRIES}: ${e.message}`);
        // mọi lỗi đều thử lại với browser/exit mới
        needFresh = true;
        await closeBrowser();
        if (attempt < MAX_TRIES) await sleep(1500 + Math.random() * 2500);
      }
    }
    if (!ok) results.push({ ok: false });
    if (i % RESTART_EVERY === 0) needFresh = true;
    if (i < COUNT) await sleep(DELAY_MS);
  }
} finally {
  await closeBrowser();
  killOwnTor();
  try { wsConn?.close(); } catch { /* ignore */ }
}
const okCount = results.filter((r) => r && r.email).length;
log(`Xong: ${okCount}/${COUNT} thành công -> ${path.resolve(OUT)}`);
process.exit(okCount === COUNT ? 0 : 1);
