#!/usr/bin/env node
/**
 * BMH Cloud invite buff.
 * Mỗi lượt: đăng ký account mới (email @domain) với referral -> verify OTP đọc từ mail hook.
 *
 * Dùng:
 *   node buff.mjs --count 5 --ref LMEAKK665B
 *   node buff.mjs --count 5 --proxy-file proxies.txt
 */
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const arg = (name, def) => {
  const i = args.indexOf('--' + name);
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : def;
};

const COUNT = Number(arg('count', 1));
const REF = arg('ref', 'LMEAKK665B');
const DOMAIN = arg('domain', 'hquaml.de5.net');
const SITE = arg('site', 'https://cloud.bmhien.xyz');
const MAIL_FILE = arg('mail-file', process.env.MAIL_FILE || '/app/vmos/mails.jsonl');
const OUT = arg('out', 'accounts.txt');
const BROWSER_PATH = arg('browser', process.env.BROWSER_PATH || '/opt/pw-browsers/chrome/linux-158.0.8127.107/chrome-linux64/chrome');
const PROXY_FILE = arg('proxy-file', '');
const PROXY = arg('proxy', '');
const DELAY_MS = Number(arg('delay', 3000));
const RESTART_EVERY = Math.max(1, Number(arg('restart-every', 1)));
const FORM_TIMEOUT = Number(arg('form-timeout', 45000));
const WORKERS = Math.max(1, Number(arg('workers', process.env.WORKERS || 1)));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toTimeString().slice(0, 8), ...a);

const proxies = PROXY_FILE && fs.existsSync(PROXY_FILE)
  ? fs.readFileSync(PROXY_FILE, 'utf8').split(/\r?\n/).map((x) => x.trim()).filter(Boolean)
  : (PROXY ? [PROXY] : []);

function randomPassword() {
  const chars = 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const pick = (n) => Array.from({ length: n }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
  return 'Bmh@' + pick(8) + 'A1';
}

function readMails() {
  if (!fs.existsSync(MAIL_FILE)) return [];
  return fs.readFileSync(MAIL_FILE, 'utf8').trim().split('\n').filter(Boolean)
    .map((l) => { try { return JSON.parse(l); } catch { return null; } })
    .filter(Boolean);
}

async function waitCode(email, timeoutMs = 120000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    await sleep(3000);
    // tìm theo địa chỉ (duy nhất) thay vì theo index -> tránh miss mail đến sớm
    const mails = readMails();
    for (const m of mails.reverse()) {
      if (!String(m.to || '').includes(email)) continue;
      const mm = String(m.raw || '').match(/verification code is (\d{6})/i) || String(m.raw || '').match(/\b(\d{6})\b/);
      if (mm) return mm[1];
    }
  }
  return null;
}

async function launch(proxy) {
  const args = ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--disable-blink-features=AutomationControlled'];
  if (proxy) args.push(`--proxy-server=${proxy}`);
  return puppeteer.launch({
    executablePath: BROWSER_PATH,
    headless: process.env.HEADLESS !== '0',
    args,
    ignoreDefaultArgs: ['--enable-automation'],
  });
}

async function buffOne(index, proxy, browser) {
  const local = 'bmh' + Math.random().toString(36).slice(2, 10);
  const email = `${local}@${DOMAIN}`;
  const password = randomPassword();

  const context = browser.defaultBrowserContext();
  await context.clearPermissionOverrides?.().catch(() => {});
  const page = await browser.newPage();
  try {
    await page.setViewport({ width: 1280, height: 900 });
    let reg = null;
    let regReq = null;
    page.on('request', (req) => {
      if (/\/api\/register$/.test(req.url())) {
        try { regReq = JSON.parse(req.postData() || '{}'); } catch { /* ignore */ }
      }
    });
    page.on('response', async (res) => {
      if (/\/api\/register$/.test(res.url())) {
        try { reg = { status: res.status(), body: await res.text() }; } catch { /* ignore */ }
      }
    });

    const regUrl = `${SITE}/register?ref=${encodeURIComponent(REF)}`;
    await page.goto(regUrl, { waitUntil: 'domcontentloaded', timeout: 120000 });
    // Cloudflare có thể chậm -> chờ selector, thử lại 1 lần
    await page.waitForSelector('input[name=email]', { timeout: FORM_TIMEOUT }).catch(async () => {
      log(`[${index}] chưa thấy form, tải lại...`);
      await page.goto(regUrl, { waitUntil: 'domcontentloaded', timeout: 120000 }).catch(() => {});
      await page.waitForSelector('input[name=email]', { timeout: FORM_TIMEOUT });
    });

    await page.type('input[name=email]', email, { delay: 10 });
    await page.type('input[name=password]', password, { delay: 10 });
    const hasRef = await page.$('input[name=referral_code]');
    if (hasRef) {
      // trang có thể đã prefill ref từ ?ref= -> xoá trước khi nhập để tránh bị nối chuỗi
      await page.click('input[name=referral_code]', { clickCount: 3 }).catch(() => {});
      await page.keyboard.press('Backspace').catch(() => {});
      await page.type('input[name=referral_code]', REF, { delay: 10 });
      const refVal = await page.$eval('input[name=referral_code]', (el) => el.value).catch(() => '');
      if (refVal !== REF) log(`[${index}] ⚠️ ref trong form = "${refVal}" (mong đợi "${REF}")`);
    }
    await page.click('input[name=accept_terms]').catch(() => {});

    // chờ Turnstile token
    for (let i = 0; i < 60; i++) {
      const token = await page.evaluate(() => document.querySelector('input[name="cf-turnstile-response"]')?.value || '').catch(() => '');
      if (token) break;
      await sleep(1000);
    }
    await page.evaluate(() => {
      const b = [...document.querySelectorAll('button')].find((x) => /create account/i.test((x.innerText || '').trim()));
      b?.click();
    });

    const t0 = Date.now();
    while (!reg && Date.now() - t0 < 40000) await sleep(500);
    if (!reg) throw new Error('không thấy response /api/register');
    if (reg.status !== 202) throw new Error(`register ${reg.status}: ${reg.body.slice(0, 160)}`);

    const signup = JSON.parse(reg.body);
    log(`[${index}] ref gửi lên: ${regReq?.referral_code || '(không có)'}`);
    log(`[${index}] ${email} - chờ OTP...`);
    const code = await waitCode(email);
    if (!code) throw new Error('OTP timeout');
    const out = await page.evaluate(async (signupId, code) => {
      const r = await fetch('/api/register/verify', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ signup_id: signupId, code }),
      });
      return r.status + ' ' + await r.text();
    }, signup.signup_id, code);
    if (!out.startsWith('201') && !out.startsWith('200')) throw new Error('verify: ' + out.slice(0, 200));

    const me = await page.evaluate(async () => {
      const r = await fetch('/api/me');
      return r.ok ? await r.json() : { status: r.status };
    }).catch(() => null);
    log(`[${index}] me: ${JSON.stringify(me).slice(0, 400)}`);

    fs.appendFileSync(OUT, `${email}|${password}\n`);
    log(`[${index}] ✅ ${email}|${password} (proxy: ${proxy || 'direct'})`);
    return { email, password, proxy: proxy || null };
  } finally {
    await page.close().catch(() => {});
  }
}

const results = [];
let nextIndex = 1;
let proxySeq = 0;

/** Mỗi worker có browser riêng, lấy account kế tiếp từ hàng đợi chung. */
async function worker(id) {
  let browser = null;
  let currentProxy = null;
  let done = 0;
  try {
    while (true) {
      const i = nextIndex++;
      if (i > COUNT) break;
      const proxy = proxies.length ? proxies[(proxySeq++) % proxies.length] : null;
      // restart định kỳ: browser chạy lâu dễ bị Cloudflare kẹt challenge
      if (browser && done > 0 && done % RESTART_EVERY === 0) {
        await browser.close().catch(() => {});
        browser = null; currentProxy = null;
      }
      if (!browser || proxy !== currentProxy) {
        if (browser) await browser.close().catch(() => {});
        browser = await launch(proxy);
        currentProxy = proxy;
      }
      try {
        const r = await buffOne(i, proxy, browser);
        results.push(r);
        done++;
      } catch (e) {
        log(`[${i}] ❌ ${e.message}`);
        results.push({ ok: false, error: e.message });
        if (/proxy|net::|Target closed|Session closed|Waiting for selector|không thấy response|chưa thấy form/i.test(e.message)) {
          await browser.close().catch(() => {});
          browser = null; currentProxy = null;
        }
      }
      if (i < COUNT) await sleep(DELAY_MS);
    }
  } finally {
    if (browser) await browser.close().catch(() => {});
  }
}

log(`Chạy ${COUNT} account, ${WORKERS} worker${WORKERS > 1 ? 's' : ''}${proxies.length ? `, ${proxies.length} proxy` : ''}`);
await Promise.all(Array.from({ length: Math.min(WORKERS, COUNT) }, (_, k) => worker(k + 1)));
const ok = results.filter((r) => r && r.email).length;
log(`Xong: ${ok}/${COUNT} thành công -> ${path.resolve(OUT)}`);
process.exit(ok === COUNT ? 0 : 1);
