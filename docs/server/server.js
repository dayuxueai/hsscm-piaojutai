#!/usr/bin/env node
'use strict';
/*
 * 票搭子（汉塑供应链智能体-票据台）· 注册发码服务端
 * 零依赖：只用 Node 内置模块（http / tls / crypto / dns / node:sqlite）。
 * 运行：node server.js   （读取 ../secrets/.env，数据落 ../data/auth.db）
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const tls = require('node:tls');
const dns = require('node:dns');
const { DatabaseSync } = require('node:sqlite');

const APP_VERSION = '1.0.0';
const APP_DIR = __dirname;
const ROOT = path.resolve(APP_DIR, '..');
const DATA_DIR = path.join(ROOT, 'data');
const LOGS_DIR = path.join(ROOT, 'logs');
const BACKUP_DIR = path.join(ROOT, 'backups');
const SECRETS_FILE = path.join(ROOT, 'secrets', '.env');

/* ------------------------------ 配置 ------------------------------ */
function loadEnvFile(file) {
  const out = {};
  let txt = '';
  try { txt = fs.readFileSync(file, 'utf8'); } catch (e) { return out; }
  for (const raw of txt.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const i = line.indexOf('=');
    if (i < 0) continue;
    const k = line.slice(0, i).trim();
    let v = line.slice(i + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    out[k] = v;
  }
  return out;
}
const fileEnv = loadEnvFile(SECRETS_FILE);
function E(k, d) {
  // .env 优先：避免机器上残留的系统环境变量（如 PORT）把服务带偏
  const f = fileEnv[k];
  if (f !== undefined && f !== '') return f;
  const v = process.env[k];
  return v !== undefined && v !== '' ? v : d;
}
const ENV_OVERRIDES = Object.keys(fileEnv).filter((k) => process.env[k] !== undefined && process.env[k] !== '' && process.env[k] !== fileEnv[k]);

const CFG = {
  HOST: E('HOST', '0.0.0.0'),
  PORT: Number(E('PORT', '8787')) || 8787,
  PUBLIC_BASE_URL: E('PUBLIC_BASE_URL', ''),
  SMTP_HOST: E('SMTP_HOST', 'smtp.qq.com'),
  SMTP_PORT: Number(E('SMTP_PORT', '465')) || 465,
  SMTP_USER: E('SMTP_USER', ''),
  SMTP_PASS: E('SMTP_PASS', ''),
  ADMIN_EMAIL: E('ADMIN_EMAIL', ''),
  MAIL_FROM_NAME: E('MAIL_FROM_NAME', '票搭子'),
  REVIEW_MODE: String(E('REVIEW_MODE', 'auto')).toLowerCase() === 'manual' ? 'manual' : 'auto',
  HMAC_SECRET: E('HMAC_SECRET', ''),
  TOKEN_SECRET: E('TOKEN_SECRET', ''),
  AGREEMENT_VERSION: E('AGREEMENT_VERSION', '2026-12-31'),
  TRUST_PROXY: E('TRUST_PROXY', '1') !== '0',
  SKIP_MX: E('SKIP_MX', '0') === '1',
  SMTP_DISABLED: E('SMTP_DISABLED', '0') === '1',
  CODE_TTL_MIN: 10,
  SESSION_TTL_DAYS: 7
};
if (!CFG.HMAC_SECRET) CFG.HMAC_SECRET = crypto.randomBytes(32).toString('hex');
if (!CFG.TOKEN_SECRET) CFG.TOKEN_SECRET = crypto.randomBytes(32).toString('hex');
if (!CFG.ADMIN_EMAIL) CFG.ADMIN_EMAIL = CFG.SMTP_USER;

for (const d of [DATA_DIR, LOGS_DIR, BACKUP_DIR]) { try { fs.mkdirSync(d, { recursive: true }); } catch (e) {} }

/* ------------------------------ 日志 ------------------------------ */
function nowISO() { return new Date().toISOString(); }
function isoAgo(ms) { return new Date(Date.now() - ms).toISOString(); }
function beijingTime(d) {
  try {
    return new Date(d || Date.now()).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });
  } catch (e) { return nowISO(); }
}
function logLine(file, msg) {
  try { fs.appendFileSync(path.join(LOGS_DIR, file), '[' + nowISO() + '] ' + msg + '\n'); } catch (e) {}
}
function log(msg) { console.log('[' + nowISO() + '] ' + msg); logLine('server.log', msg); }

/* ------------------------------ 加密工具 ------------------------------ */
function sha256hex(s) { return crypto.createHash('sha256').update(String(s), 'utf8').digest('hex'); }
function hmacHex(msg, secret) { return crypto.createHmac('sha256', String(secret)).update(String(msg), 'utf8').digest('hex'); }
function safeEqualHex(a, b) {
  const ba = Buffer.from(String(a), 'hex'); const bb = Buffer.from(String(b), 'hex');
  return ba.length > 0 && ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}
function codeHash(code) { return hmacHex('code:' + code, CFG.HMAC_SECRET); }
function ipHashOf(ip) { return hmacHex('ip:' + (ip || ''), CFG.TOKEN_SECRET).slice(0, 32); }
function emailBanHash(emailNorm) { return hmacHex('ban:' + emailNorm, CFG.TOKEN_SECRET); }

function hashPassword(pw) {
  const N = 16384, r = 8, p = 1, keylen = 64;
  const salt = crypto.randomBytes(16);
  const dk = crypto.scryptSync(pw, salt, keylen, { N, r, p, maxmem: 64 * 1024 * 1024 });
  return ['scrypt', N, r, p, salt.toString('base64'), dk.toString('base64')].join('$');
}
function verifyPassword(pw, stored) {
  try {
    const parts = String(stored).split('$');
    if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
    const N = Number(parts[1]), r = Number(parts[2]), p = Number(parts[3]);
    const salt = Buffer.from(parts[4], 'base64');
    const expect = Buffer.from(parts[5], 'base64');
    const dk = crypto.scryptSync(pw, salt, expect.length, { N, r, p, maxmem: 64 * 1024 * 1024 });
    return dk.length === expect.length && crypto.timingSafeEqual(dk, expect);
  } catch (e) { return false; }
}

/* ------------------------------ 数据库 ------------------------------ */
const dbPath = path.join(DATA_DIR, 'auth.db');
const db = new DatabaseSync(dbPath);
db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;');
db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL,
  email_norm TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  pwd_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL,
  verified_at TEXT,
  agreed_at TEXT NOT NULL,
  agreed_ver TEXT NOT NULL,
  last_login_at TEXT,
  last_ip_hash TEXT
);
CREATE TABLE IF NOT EXISTS pending (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL,
  email_norm TEXT NOT NULL,
  name TEXT NOT NULL,
  purpose TEXT,
  screen_result TEXT NOT NULL,
  screen_flags TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  submit_ip_hash TEXT,
  ua_hash TEXT,
  submitted_at TEXT NOT NULL,
  decided_at TEXT,
  decided_via TEXT,
  token_hash TEXT,
  token_expires TEXT
);
CREATE INDEX IF NOT EXISTS idx_pending_email ON pending(email_norm, submitted_at);
CREATE INDEX IF NOT EXISTS idx_pending_ip ON pending(submit_ip_hash, submitted_at);
CREATE INDEX IF NOT EXISTS idx_pending_token ON pending(token_hash);
CREATE TABLE IF NOT EXISTS codes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email_norm TEXT NOT NULL,
  purpose TEXT NOT NULL DEFAULT 'register',
  code_hash TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  consumed_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_codes_email ON codes(email_norm, id);
CREATE TABLE IF NOT EXISTS bans (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email_hash TEXT NOT NULL,
  reason TEXT,
  until TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_bans_email ON bans(email_hash);
CREATE TABLE IF NOT EXISTS sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  ip_hash TEXT
);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL,
  ad_id TEXT,
  device_hash TEXT,
  at TEXT NOT NULL
);
`);

/* ------------------------------ 邮箱筛选 ------------------------------ */
const DISPOSABLE_DOMAINS = new Set([
  'mailinator.com', '10minutemail.com', '10minutemail.net', 'guerrillamail.com', 'guerrillamail.net',
  'sharklasers.com', 'grr.la', 'tempmail.com', 'temp-mail.org', 'tempmail.net', 'yopmail.com',
  'yopmail.fr', 'dispostable.com', 'trashmail.com', 'trashmail.de', 'throwawaymail.com',
  'getnada.com', 'nada.email', 'maildrop.cc', 'fakeinbox.com', '33mail.com', 'mailnesia.com',
  'spamgourmet.com', 'mytemp.email', 'moakt.com', 'linshiyouxiang.net', 'tempinbox.com',
  'mailcatch.com', 'mintemail.com', 'discard.email', 'emailondeck.com', 'mohmal.com',
  'mail.tm', 'mail.cx', 'tmpmail.org', 'burnermail.io', 'tempmailaddress.com', 'mailto.plus',
  'inboxkitten.com', 'mailsac.com', 'harakirimail.com', 'maildrop.com', 'snapmail.cc'
]);
const EMAIL_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
function normalizeEmail(raw) {
  const s = String(raw || '').trim().toLowerCase();
  const at = s.lastIndexOf('@');
  if (at <= 0) return s;
  let local = s.slice(0, at); let domain = s.slice(at + 1);
  const plus = local.indexOf('+');
  if (plus > 0) local = local.slice(0, plus);
  if (domain === 'gmail.com' || domain === 'googlemail.com' || domain === 'outlook.com' || domain === 'hotmail.com' || domain === 'live.com') {
    local = local.replace(/\./g, '');
  }
  return local + '@' + domain;
}
function isDisposable(emailNorm) {
  const d = emailNorm.split('@')[1] || '';
  if (DISPOSABLE_DOMAINS.has(d)) return true;
  for (const bad of DISPOSABLE_DOMAINS) { if (d.endsWith('.' + bad)) return true; }
  return false;
}
async function mxOk(domain) {
  if (CFG.SKIP_MX) return true;
  try {
    const r = await Promise.race([
      dns.promises.resolveMx(domain),
      new Promise((res) => setTimeout(() => res(null), 2500))
    ]);
    if (r === null) return true; // 超时不误杀
    return Array.isArray(r) && r.length > 0;
  } catch (e) {
    if (e && (e.code === 'ENOTFOUND' || e.code === 'ENODATA')) return false;
    return true; // DNS 异常不误杀
  }
}
const SENSITIVE_WORDS = ['加微信', '代开', '刷单', '兼职', '贷款', '网贷', '博彩', '赌博', '色情', '暴恐', '诈骗', '引流', '二维码', '威信'];
function screenText(name, purpose) {
  const flags = [];
  const s = (String(name || '') + ' ' + String(purpose || '')).trim();
  if (/https?:\/\/|www\./i.test(s)) flags.push('url');
  if (/1[3-9]\d{9}/.test(s)) flags.push('phone');
  if (/微信|weixin|wechat|vx|v信|qq|扣扣|加我|扫码/i.test(s)) flags.push('contact');
  for (const w of SENSITIVE_WORDS) { if (s.includes(w)) flags.push('word:' + w); }
  return Array.from(new Set(flags));
}

/* ------------------------------ SMTP 发信 ------------------------------ */
function delay(ms) { return new Promise((res) => setTimeout(res, ms)); }
function encWords(s) {
  const bufAll = Buffer.from(String(s), 'utf8');
  if (bufAll.length <= 30) return '=?UTF-8?B?' + bufAll.toString('base64') + '?=';
  const parts = [];
  for (let i = 0; i < bufAll.length; i += 30) {
    parts.push('=?UTF-8?B?' + bufAll.slice(i, i + 30).toString('base64') + '?=');
  }
  return parts.join('\r\n ');
}
function buildMime(to, subject, text) {
  const bodyB64 = Buffer.from(String(text).replace(/\r?\n/g, '\r\n'), 'utf8').toString('base64').replace(/(.{76})/g, '$1\r\n');
  return [
    'From: ' + encWords(CFG.MAIL_FROM_NAME) + ' <' + CFG.SMTP_USER + '>',
    'To: <' + to + '>',
    'Subject: ' + encWords(subject),
    'Date: ' + new Date().toUTCString(),
    'Message-ID: <' + crypto.randomUUID() + '@piaodazi.local>',
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    bodyB64
  ].join('\r\n');
}
class SmtpConn {
  constructor(sock) {
    this.sock = sock; this.buf = ''; this.queue = []; this.waiters = []; this.error = null;
    sock.on('data', (d) => { this.buf += d.toString('latin1'); this.parse(); });
    sock.on('error', (e) => { this.error = e; this.failWaiters(); });
    sock.on('close', () => { if (!this.error) this.error = new Error('smtp-closed'); this.failWaiters(); });
  }
  parse() {
    for (;;) {
      const lines = this.buf.split('\r\n');
      let end = -1;
      for (let i = 0; i < lines.length - 1; i++) { if (/^\d{3} /.test(lines[i])) { end = i; break; } }
      if (end < 0) return;
      const item = { code: parseInt(lines[end].slice(0, 3), 10), text: lines.slice(0, end + 1).join('\n') };
      this.buf = lines.slice(end + 1).join('\r\n');
      if (this.waiters.length) this.waiters.shift().resolve(item); else this.queue.push(item);
    }
  }
  next() {
    if (this.queue.length) return Promise.resolve(this.queue.shift());
    if (this.error) return Promise.reject(this.error);
    return new Promise((resolve, reject) => { this.waiters.push({ resolve, reject }); });
  }
  failWaiters() { while (this.waiters.length) this.waiters.shift().reject(this.error); }
  cmd(line) { this.sock.write(line + '\r\n'); }
  async close() { try { this.cmd('QUIT'); await Promise.race([this.next(), delay(800)]); } catch (e) {} try { this.sock.destroy(); } catch (e) {} }
}
async function smtpSend(to, subject, text) {
  if (CFG.SMTP_DISABLED || !CFG.SMTP_USER || !CFG.SMTP_PASS) {
    logLine('smtp.log', 'skipped (smtp not configured) to=' + to + ' subject=' + subject);
    return { skipped: true };
  }
  let conn;
  try {
    conn = await new Promise((resolve, reject) => {
      const s = tls.connect({ host: CFG.SMTP_HOST, port: CFG.SMTP_PORT, servername: CFG.SMTP_HOST }, () => resolve(new SmtpConn(s)));
      s.on('error', reject);
      s.setTimeout(20000, () => { try { s.destroy(new Error('smtp-timeout')); } catch (e) {} });
      s.on('timeout', () => { try { s.destroy(new Error('smtp-timeout')); } catch (e) {} });
    });
    let r = await conn.next(); if (r.code !== 220) throw new Error('greeting ' + r.code);
    conn.cmd('EHLO piaodazi.local'); r = await conn.next(); if (r.code !== 250) throw new Error('ehlo ' + r.code);
    conn.cmd('AUTH LOGIN'); r = await conn.next(); if (r.code !== 334) throw new Error('auth ' + r.code);
    conn.cmd(Buffer.from(CFG.SMTP_USER, 'utf8').toString('base64')); r = await conn.next(); if (r.code !== 334) throw new Error('auth-user ' + r.code);
    conn.cmd(Buffer.from(CFG.SMTP_PASS, 'utf8').toString('base64')); r = await conn.next(); if (r.code !== 235) throw new Error('auth-fail ' + r.code);
    conn.cmd('MAIL FROM:<' + CFG.SMTP_USER + '>'); r = await conn.next(); if (r.code !== 250) throw new Error('mailfrom ' + r.code);
    conn.cmd('RCPT TO:<' + to + '>'); r = await conn.next(); if (r.code !== 250 && r.code !== 251) throw new Error('rcpt ' + r.code);
    conn.cmd('DATA'); r = await conn.next(); if (r.code !== 354) throw new Error('data ' + r.code);
    conn.sock.write(buildMime(to, subject, text) + '\r\n.\r\n');
    r = await conn.next(); if (r.code !== 250) throw new Error('send ' + r.code);
    logLine('smtp.log', 'sent to=' + to + ' subject=' + subject);
    return { ok: true };
  } catch (e) {
    logLine('smtp.log', 'FAIL to=' + to + ' err=' + (e && e.message ? e.message : e));
    throw e;
  } finally {
    if (conn) await conn.close();
  }
}

/* ------------------------------ 邮件模板 ------------------------------ */
function mailApplicant(name, code) {
  return {
    subject: '【票搭子】注册验证码',
    text: [
      (name || '你好') + '：',
      '',
      '你的注册验证码是：' + code,
      '',
      '· 10 分钟内有效，仅用于本次注册；',
      '· 验证码只能使用一次，请勿转发他人；',
      '· 若非本人操作，请忽略本邮件。',
      '',
      '汉塑供应链智能体-票据台 · 票搭子',
      '本邮件由系统自动发出，请勿直接回复。'
    ].join('\n')
  };
}
function mailAdminCopy(p, approveUrl, mode) {
  const flags = p.flags && p.flags.length ? '可疑（命中：' + p.flags.join('、') + '）' : '通过';
  const lines = [
    '【新申请副本】',
    '邮箱：' + p.email,
    '姓名：' + p.name,
    '用途：' + (p.purpose || '（未填）'),
    '初筛：' + flags,
    '提交时间：' + beijingTime(p.at),
    'IP 段哈希：' + String(p.ipHash || '').slice(0, 8),
    '模式：' + (mode === 'manual' ? '先审后发（等你点通过才发验证码）' : '自动过筛即发码（已给申请人发码，此信只作存档）'),
    '',
    '处置页（24 小时内有效，可「停用并拉黑」）：',
    approveUrl
  ];
  return {
    subject: '新申请：' + p.email + ' · ' + beijingTime(p.at),
    text: lines.join('\n')
  };
}
function baseUrlOf(req) {
  if (CFG.PUBLIC_BASE_URL) return CFG.PUBLIC_BASE_URL.replace(/\/+$/, '');
  const host = (req && req.headers && req.headers.host) || ('127.0.0.1:' + CFG.PORT);
  return 'http://' + host;
}

/* ------------------------------ HTTP 工具 ------------------------------ */
function sendJson(res, code, obj) {
  const buf = Buffer.from(JSON.stringify(obj), 'utf8');
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': buf.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(buf);
}
function sendHtml(res, code, html) {
  const buf = Buffer.from(html, 'utf8');
  res.writeHead(code, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': buf.length, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(buf);
}
function readBody(req, limit) {
  limit = limit || 16384;
  return new Promise((resolve, reject) => {
    let n = 0; const chunks = [];
    req.on('data', (c) => {
      n += c.length;
      if (n > limit) { reject(new Error('too-large')); try { req.destroy(); } catch (e) {} return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
function clientIp(req) {
  let ip = (req.socket && req.socket.remoteAddress) || '';
  ip = ip.replace(/^::ffff:/, '');
  if (CFG.TRUST_PROXY && (ip === '127.0.0.1' || ip === '::1' || ip === '')) {
    const cf = req.headers['cf-connecting-ip'];
    const xff = req.headers['x-forwarded-for'];
    if (cf) ip = String(cf).split(',')[0].trim();
    else if (xff) ip = String(xff).split(',')[0].trim();
  }
  return ip;
}
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/* ------------------------------ 业务：申请 ------------------------------ */
const MSG_ACCEPTED_AUTO = '申请已收到。若符合开放范围，6 位验证码会发到你的邮箱（10 分钟内有效）。';
const MSG_ACCEPTED_MANUAL = '申请已收到。审核通过后，6 位验证码会发到你的邮箱。';

function countPendingByEmail(emailNorm, sinceISO) {
  return db.prepare("SELECT COUNT(*) AS c FROM pending WHERE email_norm=? AND submitted_at > ? AND status != 'mail_failed'").get(emailNorm, sinceISO).c;
}
function countPendingByIp(ipHash, sinceISO) {
  return db.prepare("SELECT COUNT(*) AS c FROM pending WHERE submit_ip_hash=? AND submitted_at > ? AND status != 'mail_failed'").get(ipHash, sinceISO).c;
}
function isBanned(emailNorm) {
  const row = db.prepare('SELECT id FROM bans WHERE email_hash=? AND (until IS NULL OR until > ?) LIMIT 1').get(emailBanHash(emailNorm), nowISO());
  return !!row;
}
function issueCode(emailNorm) {
  db.prepare("UPDATE codes SET consumed_at=? WHERE email_norm=? AND purpose='register' AND consumed_at IS NULL").run(nowISO(), emailNorm);
  const code = String(crypto.randomInt(100000, 1000000));
  const expires = new Date(Date.now() + CFG.CODE_TTL_MIN * 60000).toISOString();
  db.prepare("INSERT INTO codes(email_norm, purpose, code_hash, expires_at, attempts, created_at) VALUES(?,?,?,?,0,?)")
    .run(emailNorm, 'register', codeHash(code), expires, nowISO());
  return code;
}

async function handleApply(req, res) {
  let body;
  try { body = JSON.parse((await readBody(req)).toString('utf8') || '{}'); } catch (e) { return sendJson(res, 400, { ok: false, error: 'bad-json' }); }
  if (!body || typeof body !== 'object') return sendJson(res, 400, { ok: false, error: 'bad-json' });

  // 蜜罐：隐藏字段被填 → 静默丢弃，返回同样话术（不告知）
  if (body.hp || body.website) return sendJson(res, 200, { ok: true, message: MSG_ACCEPTED_AUTO });

  const email = String(body.email || '').trim().slice(0, 120);
  const name = String(body.name || '').trim().slice(0, 40);
  const purpose = String(body.purpose || '').trim().slice(0, 50);
  const agree = body.agree === true;
  const ip = clientIp(req);
  const ipHash = ipHashOf(ip);
  const uaHash = sha256hex(String(req.headers['user-agent'] || '')).slice(0, 16);

  if (!EMAIL_RE.test(email)) return sendJson(res, 400, { ok: false, error: 'bad-email', message: '邮箱格式不对' });
  if (name.length < 2 || name.length > 20) return sendJson(res, 400, { ok: false, error: 'bad-name', message: '姓名请填 2–20 个字' });
  if (!agree) return sendJson(res, 400, { ok: false, error: 'no-agree', message: '需先同意用户协议与隐私政策' });

  const emailNorm = normalizeEmail(email);
  const domain = emailNorm.split('@')[1] || '';

  // 第一层：格式与来源（硬拒，统一话术，不解释命中项）
  const reject = (why) => {
    db.prepare("INSERT INTO pending(email, email_norm, name, purpose, screen_result, screen_flags, status, submit_ip_hash, ua_hash, submitted_at, decided_at, decided_via) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)")
      .run(email, emailNorm, name, purpose, 'reject', JSON.stringify([why]), 'rejected', ipHash, uaHash, nowISO(), nowISO(), 'auto');
    logLine('audit.log', 'apply rejected why=' + why + ' iph=' + ipHash.slice(0, 8) + ' email=' + emailNorm);
    return sendJson(res, 403, { ok: false, error: 'not-in-scope', message: '暂不符合开放范围，如为误判请联系 ' + (CFG.ADMIN_EMAIL || '管理员') });
  };

  if (isBanned(emailNorm)) return reject('banned');
  if (isDisposable(emailNorm)) return reject('disposable');
  if (!(await mxOk(domain))) return reject('no-mx');

  // 频控：同邮箱 24h 1 次；同 IP 24h 3 次、1h 6 次
  if (countPendingByEmail(emailNorm, isoAgo(24 * 3600 * 1000)) >= 1) return sendJson(res, 429, { ok: false, error: 'http-429', message: '该邮箱 24 小时内已申请过，请查收邮箱或明天再试。' });
  if (countPendingByIp(ipHash, isoAgo(24 * 3600 * 1000)) >= 3) return sendJson(res, 429, { ok: false, error: 'http-429', message: '提交太频繁了，过一会儿再试。' });
  if (countPendingByIp(ipHash, isoAgo(3600 * 1000)) >= 6) return sendJson(res, 429, { ok: false, error: 'http-429', message: '提交太频繁了，过一会儿再试。' });

  // 第二层：内容层（可疑标记，不拦）
  const flags = screenText(name, purpose);
  const screenResult = flags.length ? 'review' : 'pass';
  const now = nowISO();

  const info = db.prepare(`INSERT INTO pending(email, email_norm, name, purpose, screen_result, screen_flags, status, submit_ip_hash, ua_hash, submitted_at)
    VALUES(?,?,?,?,?,?,?,?,?,?)`).run(email, emailNorm, name, purpose, screenResult, JSON.stringify(flags), 'pending', ipHash, uaHash, now);
  const pendingId = Number(info.lastInsertRowid);

  // 审批页一次性 token（24h）
  const token = crypto.randomBytes(24).toString('hex');
  const tokenHash = sha256hex(token);
  const tokenExpires = new Date(Date.now() + 24 * 3600 * 1000).toISOString();
  db.prepare('UPDATE pending SET token_hash=?, token_expires=? WHERE id=?').run(tokenHash, tokenExpires, pendingId);
  const approveUrl = baseUrlOf(req) + '/approve?t=' + token;

  const copy = mailAdminCopy({ email, name, purpose, flags, ipHash, at: now }, approveUrl, CFG.REVIEW_MODE);

  if (CFG.REVIEW_MODE === 'manual') {
    try { await smtpSend(CFG.ADMIN_EMAIL, copy.subject, copy.text); } catch (e) { logLine('smtp.log', 'admin copy failed: ' + e.message); }
    logLine('audit.log', 'apply pending(id=' + pendingId + ') email=' + emailNorm + ' screen=' + screenResult);
    return sendJson(res, 200, { ok: true, message: MSG_ACCEPTED_MANUAL });
  }

  // 自动模式：过筛即发码
  const code = issueCode(emailNorm);
  const m = mailApplicant(name, code);
  try {
    await smtpSend(email, m.subject, m.text);
  } catch (e) {
    db.prepare("UPDATE pending SET status='mail_failed' WHERE id=?").run(pendingId);
    logLine('audit.log', 'apply mail_failed(id=' + pendingId + ') email=' + emailNorm + ' err=' + e.message);
    return sendJson(res, 502, { ok: false, error: 'mail-failed', message: '验证码邮件发送失败，请稍后重试。' });
  }
  db.prepare("UPDATE pending SET status='issued', decided_at=?, decided_via='auto' WHERE id=?").run(nowISO(), pendingId);
  try { await smtpSend(CFG.ADMIN_EMAIL, copy.subject, copy.text); } catch (e) { logLine('smtp.log', 'admin copy failed: ' + e.message); }
  logLine('audit.log', 'apply issued(id=' + pendingId + ') email=' + emailNorm + ' screen=' + screenResult + ' flags=' + flags.join(','));
  return sendJson(res, 200, { ok: true, message: MSG_ACCEPTED_AUTO });
}

/* ------------------------------ 业务：验证码 + 设密码 ------------------------------ */
function createSession(userId, ipHash) {
  const token = crypto.randomBytes(32).toString('hex');
  const expires = new Date(Date.now() + CFG.SESSION_TTL_DAYS * 24 * 3600 * 1000).toISOString();
  db.prepare('INSERT INTO sessions(user_id, token_hash, created_at, expires_at, ip_hash) VALUES(?,?,?,?,?)')
    .run(userId, sha256hex(token), nowISO(), expires, ipHash || null);
  return { token, expires };
}

async function handleVerify(req, res) {
  let body;
  try { body = JSON.parse((await readBody(req)).toString('utf8') || '{}'); } catch (e) { return sendJson(res, 400, { ok: false, error: 'bad-json' }); }
  const email = String(body.email || '').trim().slice(0, 120);
  const code = String(body.code || '').trim();
  const password = String(body.password || '');
  if (!EMAIL_RE.test(email)) return sendJson(res, 400, { ok: false, error: 'bad-email' });
  if (!/^\d{6}$/.test(code)) return sendJson(res, 400, { ok: false, error: 'code-wrong', message: '验证码是 6 位数字' });
  if (password.length < 8 || password.length > 128 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) {
    return sendJson(res, 400, { ok: false, error: 'weak-password', message: '密码至少 8 位，且包含字母和数字' });
  }
  const emailNorm = normalizeEmail(email);
  const row = db.prepare("SELECT * FROM codes WHERE email_norm=? AND purpose='register' AND consumed_at IS NULL ORDER BY id DESC LIMIT 1").get(emailNorm);
  if (!row) return sendJson(res, 400, { ok: false, error: 'code-expired', message: '验证码不存在或已失效，请重新申请。' });
  if (row.expires_at < nowISO()) return sendJson(res, 400, { ok: false, error: 'code-expired', message: '验证码已过期，请重新申请。' });
  if (row.attempts >= 5) return sendJson(res, 400, { ok: false, error: 'code-locked', message: '输错次数过多，验证码已作废，请重新申请。' });
  if (!safeEqualHex(codeHash(code), row.code_hash)) {
    db.prepare('UPDATE codes SET attempts=attempts+1 WHERE id=?').run(row.id);
    return sendJson(res, 400, { ok: false, error: 'code-wrong', message: '验证码不对，请检查邮件里的 6 位数字。' });
  }
  const exist = db.prepare('SELECT id, status FROM users WHERE email_norm=?').get(emailNorm);
  if (exist) {
    if (exist.status !== 'active') return sendJson(res, 403, { ok: false, error: 'disabled', message: '该账号已被停用。' });
    db.prepare('UPDATE codes SET consumed_at=? WHERE id=?').run(nowISO(), row.id);
    return sendJson(res, 409, { ok: false, error: 'already-registered', message: '该邮箱已注册，可直接登录。' });
  }
  // 取最近一条 issued 的申请，用它的姓名与协议时间
  const pend = db.prepare("SELECT * FROM pending WHERE email_norm=? AND status IN ('issued','pending','approved') ORDER BY id DESC LIMIT 1").get(emailNorm);
  if (!pend) return sendJson(res, 400, { ok: false, error: 'no-application', message: '没有找到对应申请，请重新申请。' });
  const now = nowISO();
  db.prepare(`INSERT INTO users(email, email_norm, name, pwd_hash, status, created_at, verified_at, agreed_at, agreed_ver, last_login_at, last_ip_hash)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(email, emailNorm, pend.name, hashPassword(password), 'active', now, now, pend.submitted_at, CFG.AGREEMENT_VERSION, now, ipHashOf(clientIp(req)));
  db.prepare('UPDATE codes SET consumed_at=? WHERE id=?').run(now, row.id);
  db.prepare("UPDATE pending SET status='approved', decided_at=?, decided_via='verify' WHERE id=?").run(now, pend.id);
  const user = db.prepare('SELECT id, email, name FROM users WHERE email_norm=?').get(emailNorm);
  const sess = createSession(user.id, ipHashOf(clientIp(req)));
  logLine('audit.log', 'register ok uid=' + user.id + ' email=' + emailNorm);
  return sendJson(res, 200, { ok: true, token: sess.token, expires_at: sess.expires, user: { email: user.email, name: user.name } });
}

/* ------------------------------ 业务：登录 / 登出 / me ------------------------------ */
const loginFails = new Map(); // ipHash -> [timestamps]
function loginLocked(ipHash) {
  const arr = (loginFails.get(ipHash) || []).filter((t) => t > Date.now() - 60000);
  if (arr.length) loginFails.set(ipHash, arr); else loginFails.delete(ipHash);
  return arr.length >= 5;
}
function noteLoginFail(ipHash) {
  const arr = loginFails.get(ipHash) || [];
  arr.push(Date.now());
  loginFails.set(ipHash, arr.slice(-20));
}
function authUser(req) {
  const h = String(req.headers['authorization'] || '');
  const m = /^Bearer\s+([a-f0-9]{64})$/i.exec(h.trim());
  if (!m) return null;
  const row = db.prepare(`SELECT s.id AS sid, s.expires_at, u.id, u.email, u.name, u.status FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=?`).get(sha256hex(m[1]));
  if (!row) return null;
  if (row.expires_at < nowISO()) { db.prepare('DELETE FROM sessions WHERE id=?').run(row.sid); return null; }
  if (row.status !== 'active') return null;
  return row;
}

async function handleLogin(req, res) {
  let body;
  try { body = JSON.parse((await readBody(req)).toString('utf8') || '{}'); } catch (e) { return sendJson(res, 400, { ok: false, error: 'bad-json' }); }
  const ipHash = ipHashOf(clientIp(req));
  if (loginLocked(ipHash)) return sendJson(res, 429, { ok: false, error: 'http-429', message: '尝试次数过多，请 1 分钟后再试。' });
  const email = String(body.email || '').trim().slice(0, 120);
  const password = String(body.password || '');
  if (!EMAIL_RE.test(email) || !password) return sendJson(res, 400, { ok: false, error: 'bad-request' });
  const emailNorm = normalizeEmail(email);
  const user = db.prepare('SELECT * FROM users WHERE email_norm=?').get(emailNorm);
  const ok = !!user && verifyPassword(password, user.pwd_hash);
  if (!ok) { noteLoginFail(ipHash); logLine('audit.log', 'login fail email=' + emailNorm + ' iph=' + ipHash.slice(0, 8)); return sendJson(res, 401, { ok: false, error: 'bad-credentials', message: '邮箱或密码不对。' }); }
  if (user.status !== 'active') return sendJson(res, 403, { ok: false, error: 'disabled', message: '该账号已被停用。' });
  const now = nowISO();
  db.prepare('UPDATE users SET last_login_at=?, last_ip_hash=? WHERE id=?').run(now, ipHash, user.id);
  const sess = createSession(user.id, ipHash);
  logLine('audit.log', 'login ok uid=' + user.id);
  return sendJson(res, 200, { ok: true, token: sess.token, expires_at: sess.expires, user: { email: user.email, name: user.name } });
}

async function handleLogout(req, res) {
  const h = String(req.headers['authorization'] || '');
  const m = /^Bearer\s+([a-f0-9]{64})$/i.exec(h.trim());
  if (m) db.prepare('DELETE FROM sessions WHERE token_hash=?').run(sha256hex(m[1]));
  return sendJson(res, 200, { ok: true });
}

function handleMe(req, res) {
  const u = authUser(req);
  if (!u) return sendJson(res, 401, { ok: false, error: 'unauthorized' });
  return sendJson(res, 200, { ok: true, user: { email: u.email, name: u.name } });
}

/* ------------------------------ 审批页 /approve ------------------------------ */
function renderApprove(p, action, done, msg) {
  const style = 'body{font-family:-apple-system,"Microsoft YaHei",sans-serif;background:#F5F4EF;color:#1B2430;margin:0;padding:32px 16px}.card{max-width:560px;margin:0 auto;background:#fff;border:1px solid #E3E6EA;border-radius:14px;padding:26px 26px 22px}h1{font-size:19px;margin:0 0 14px}p{font-size:14px;line-height:1.8;margin:6px 0;color:#3B4756}table{width:100%;border-collapse:collapse;margin:12px 0;font-size:14px}td{padding:7px 0;border-bottom:1px solid #EEF0F3;vertical-align:top}td:first-child{width:92px;color:#7A8492}button{font-size:14px;padding:10px 18px;border-radius:10px;border:1px solid #D5DAE1;background:#fff;cursor:pointer;margin:14px 8px 0 0}button.primary{background:#24425F;color:#fff;border-color:#24425F}button.danger{background:#B42318;color:#fff;border-color:#B42318}.note{background:#FBF7EC;border:1px solid #EEE3CB;border-radius:10px;padding:12px 14px;font-size:13px;color:#6B5A2E;margin-top:14px}';
  const row = (k, v) => '<tr><td>' + esc(k) + '</td><td>' + esc(v) + '</td></tr>';
  let body;
  if (done) {
    body = '<h1>已处理</h1><p>' + esc(msg) + '</p><p class="note">可以关掉这个页面了。</p>';
  } else if (action === 'invalid') {
    body = '<h1>链接已失效</h1><p>' + esc(msg || '这个审批链接无效或已过期。') + '</p>';
  } else {
    const flags = p.screen_flags && p.screen_flags !== '[]' ? String(p.screen_flags) : '无';
    body = [
      '<h1>新申请 · 审批与处置</h1>',
      '<table>',
      row('邮箱', p.email), row('姓名', p.name), row('用途', p.purpose || '（未填）'),
      row('初筛', p.screen_result === 'review' ? '可疑（标红）' : '通过'), row('命中项', flags),
      row('状态', p.status), row('提交时间', beijingTime(p.submitted_at)), row('IP 哈希', String(p.submit_ip_hash || '').slice(0, 8)),
      '</table>',
      '<form method="POST" action="/approve">',
      '<input type="hidden" name="t" value="' + esc(p._t || '') + '">',
      (p.status === 'pending' ? '<button class="primary" name="action" value="approve">通过并下发验证码</button>' : ''),
      '<button class="danger" name="action" value="ban">停用并拉黑</button>',
      '<button name="action" value="ignore">忽略</button>',
      '</form>',
      '<p class="note">' + (p.status === 'pending' ? '该申请在「先审后发」模式：点「通过」才会给申请人发 6 位验证码。' : '该申请已自动发码（自动过筛即发码模式）；这里只留事后处置：「停用并拉黑」会禁止该邮箱再次申请。') + '</p>'
    ].join('');
  }
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>申请处置 · 票搭子</title><style>' + style + '</style></head><body><div class="card">' + body + '</div></body></html>';
}
function findPendingByToken(t) {
  if (!t || !/^[a-f0-9]{48}$/i.test(String(t))) return null;
  const row = db.prepare('SELECT * FROM pending WHERE token_hash=?').get(sha256hex(String(t)));
  if (!row) return null;
  if (!row.token_expires || row.token_expires < nowISO()) return { expired: true, row };
  row._t = String(t);
  return { expired: false, row };
}

/* ------------------------------ 备份与清理 ------------------------------ */
function pad2(n) { return n < 10 ? '0' + n : '' + n; }
function backupIfNeeded() {
  try {
    const d = new Date();
    const name = 'auth-' + d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) + '.db';
    const target = path.join(BACKUP_DIR, name);
    if (!fs.existsSync(target)) {
      db.exec("VACUUM INTO '" + target.replace(/'/g, "''") + "'");
      log('backup -> ' + name);
    }
    const cutoff = Date.now() - 30 * 24 * 3600 * 1000;
    for (const f of fs.readdirSync(BACKUP_DIR)) {
      const fp = path.join(BACKUP_DIR, f);
      try { if (/^auth-\d{8}\.db$/.test(f) && fs.statSync(fp).mtimeMs < cutoff) fs.unlinkSync(fp); } catch (e) {}
    }
  } catch (e) { log('backup failed: ' + e.message); }
}

/* ------------------------------ 路由 ------------------------------ */
const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url || '/', 'http://localhost');
    const p = u.pathname;
    const m = req.method || 'GET';

    if (m === 'GET' && p === '/health') return sendJson(res, 200, { ok: true, app: 'piaodazi-auth', version: APP_VERSION, time: nowISO(), review_mode: CFG.REVIEW_MODE });
    if (m === 'GET' && p === '/') return sendHtml(res, 200, '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>票搭子 · 注册服务</title></head><body style="font-family:sans-serif;padding:24px"><h3>票搭子 注册服务运行中</h3><p>汉塑供应链智能体-票据台 · 票搭子</p></body></html>');

    if (m === 'GET' && p === '/api/feed') {
      try {
        const feed = fs.readFileSync(path.join(DATA_DIR, 'feed.json'));
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': feed.length });
        return res.end(feed);
      } catch (e) { return sendJson(res, 404, { ok: false, error: 'no-feed' }); }
    }
    if (m === 'POST' && p === '/api/apply') return await handleApply(req, res);
    if (m === 'POST' && p === '/api/verify') return await handleVerify(req, res);
    if (m === 'POST' && p === '/api/login') return await handleLogin(req, res);
    if (m === 'POST' && p === '/api/logout') return await handleLogout(req, res);
    if (m === 'GET' && p === '/api/me') return handleMe(req, res);

    if (m === 'POST' && p === '/api/events') {
      try {
        const b = JSON.parse((await readBody(req, 4096)).toString('utf8') || '{}');
        const type = String(b.type || '').slice(0, 32);
        if (type) {
          db.prepare('INSERT INTO events(type, ad_id, device_hash, at) VALUES(?,?,?,?)').run(type, String(b.ad_id || '').slice(0, 64), String(b.device_hash || '').slice(0, 64), nowISO());
        }
        return sendJson(res, 200, { ok: true });
      } catch (e) { return sendJson(res, 400, { ok: false, error: 'bad-json' }); }
    }

    if (m === 'GET' && p === '/approve') {
      const t = u.searchParams.get('t') || '';
      const found = findPendingByToken(t);
      if (!found) return sendHtml(res, 404, renderApprove({}, 'invalid', false, '审批链接无效。'));
      if (found.expired) return sendHtml(res, 410, renderApprove({}, 'invalid', false, '审批链接已过期（24 小时有效）。'));
      return sendHtml(res, 200, renderApprove(found.row, 'form', false));
    }
    if (m === 'POST' && p === '/approve') {
      let params;
      try { params = new URLSearchParams((await readBody(req, 8192)).toString('utf8')); } catch (e) { return sendHtml(res, 400, renderApprove({}, 'invalid', false, '请求格式不对。')); }
      const t = params.get('t') || '';
      const action = params.get('action') || '';
      const found = findPendingByToken(t);
      if (!found || found.expired) return sendHtml(res, 404, renderApprove({}, 'invalid', false, '审批链接无效或已过期。'));
      const row = found.row;
      if (action === 'approve') {
        if (row.status !== 'pending') return sendHtml(res, 200, renderApprove({}, 'done', true, '该申请已处理过，无需重复操作。'));
        const code = issueCode(row.email_norm);
        const m = mailApplicant(row.name, code);
        try { await smtpSend(row.email, m.subject, m.text); } catch (e) { return sendHtml(res, 500, renderApprove({}, 'done', true, '验证码邮件发送失败：' + e.message)); }
        db.prepare("UPDATE pending SET status='issued', decided_at=?, decided_via='mail_button' WHERE id=?").run(nowISO(), row.id);
        logLine('audit.log', 'approve ok id=' + row.id + ' email=' + row.email_norm);
        return sendHtml(res, 200, renderApprove({}, 'done', true, '已通过，6 位验证码已发到 ' + row.email + '。'));
      }
      if (action === 'ban') {
        db.prepare('INSERT INTO bans(email_hash, reason, until, created_at) VALUES(?,?,?,?)').run(emailBanHash(row.email_norm), 'admin_ban', null, nowISO());
        db.prepare("UPDATE pending SET status='blocked', decided_at=?, decided_via='mail_button' WHERE id=?").run(nowISO(), row.id);
        db.prepare("UPDATE users SET status='disabled' WHERE email_norm=?").run(row.email_norm);
        db.prepare("UPDATE codes SET consumed_at=? WHERE email_norm=? AND consumed_at IS NULL").run(nowISO(), row.email_norm);
        db.prepare('DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE email_norm=?)').run(row.email_norm);
        logLine('audit.log', 'ban ok id=' + row.id + ' email=' + row.email_norm);
        return sendHtml(res, 200, renderApprove({}, 'done', true, '已停用并拉黑 ' + row.email + '。该邮箱后续申请会被直接拒绝。'));
      }
      if (action === 'ignore') {
        return sendHtml(res, 200, renderApprove({}, 'done', true, '已忽略，未做任何改动。'));
      }
      return sendHtml(res, 400, renderApprove({}, 'invalid', false, '未知操作。'));
    }

    return sendJson(res, 404, { ok: false, error: 'not-found' });
  } catch (e) {
    log('ERROR ' + (e && e.stack ? e.stack : e));
    try { if (!res.headersSent) sendJson(res, 500, { ok: false, error: 'server-error' }); else res.end(); } catch (e2) {}
  }
});

/* ------------------------------ 启动 ------------------------------ */
function start() {
  if (ENV_OVERRIDES.length) log('NOTE: system env override ignored, secrets/.env wins for: ' + ENV_OVERRIDES.join(','));
  log('config: host=' + CFG.HOST + ' port=' + CFG.PORT + ' source=' + (fileEnv.PORT ? 'secrets/.env' : (process.env.PORT ? 'system-env' : 'default')) + ' root=' + ROOT);
  server.listen(CFG.PORT, CFG.HOST, () => {
    log('piaodazi-auth v' + APP_VERSION + ' listening on ' + CFG.HOST + ':' + CFG.PORT +
      ' | root=' + ROOT + ' | review_mode=' + CFG.REVIEW_MODE +
      ' | smtp=' + (CFG.SMTP_USER ? CFG.SMTP_USER : 'not-configured') +
      ' | public_base=' + (CFG.PUBLIC_BASE_URL || '(from request host)') +
      ' | node=' + process.version);
    backupIfNeeded();
    setInterval(backupIfNeeded, 30 * 60 * 1000).unref();
    setInterval(() => {
      try {
        const old = isoAgo(30 * 24 * 3600 * 1000);
        db.prepare('DELETE FROM codes WHERE created_at < ?').run(old);
        db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(nowISO());
      } catch (e) {}
    }, 6 * 3600 * 1000).unref();
  });
  server.on('error', (e) => { log('FATAL listen error on port ' + CFG.PORT + ': ' + (e && e.message)); process.exit(1); });
  const stop = () => { try { server.close(); db.close(); } catch (e) {} process.exit(0); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  process.on('uncaughtException', (e) => { log('uncaughtException ' + (e && e.stack)); });
  process.on('unhandledRejection', (e) => { log('unhandledRejection ' + (e && e.stack ? e.stack : e)); });
}

if (require.main === module) start();
module.exports = { server, db, CFG };
