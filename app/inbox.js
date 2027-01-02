"use strict";

/**
 * v0.2 票据箱（本地）：投递文件 → 填/确认要素 → 四道关判定 → 三色出口。
 *
 * 四道关（设计稿 5.2 / 5.3、14.6）：
 *   关一 主体路由  R01 购方税号不在配置主体白名单 / R02 抬头缺名称或税号
 *   关二 指纹去重  R03 指纹已入账（重复） / R04 同销方同日同额 / R16 同商户同日连号 / R20 同一文件
 *   关三 归类      R21 用途缺失或不在本空间清单 / R22 必填组备注缺对象+事由 / R24 用途与票种矛盾
 *                  R25 兜底词无备注 / N01 备注超配置上限
 *   关四 闭环校验  R05 价税合计≠不含税+税额 / R06 作废或红冲 / R07 跨年或超 12 个月
 *                  R18 金额为 0 或负数 / R19 没有挂原始文件
 *
 * 三色出口：绿 = 直接入账（booked）；黄 = 待认领（补填，或确认无误后带留痕强制入账）；红 = 处理清单（改要素 / 退回 / 剔除）。
 * 所有数据只存本机 userData/inbox.json 与 userData/inbox_files/。
 */

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const P = require("./presets");

const INBOX_VERSION = 1;
const STATUS = { STAGED: "staged", BOOKED: "booked", RETURNED: "returned", REJECTED: "rejected" };
const COLOR = { GREEN: "green", YELLOW: "yellow", RED: "red" };
const FALLBACK_PURPOSES = ["日常经营费用", "其他"];
const ALLOW_TYPES = [".pdf", ".jpg", ".jpeg", ".png", ".bmp"];

/* ---------------- 金额：一律以「分」存整数 ---------------- */
function parseMoney(v) {
  if (v == null || v === "") return null;
  if (typeof v === "number") return isFinite(v) ? Math.round(v * 100) : NaN;
  let s = String(v).trim().replace(/[¥￥,\s]/g, "");
  if (!s) return null;
  if (!/^-?\d+(\.\d{1,2})?$/.test(s)) return NaN;
  const neg = s.charAt(0) === "-";
  if (neg) s = s.slice(1);
  const parts = s.split(".");
  const cents = parseInt(parts[0], 10) * 100 + parseInt(((parts[1] || "") + "00").slice(0, 2), 10);
  return neg ? -cents : cents;
}
function money(cents) {
  const n = Number(cents) || 0;
  const neg = n < 0;
  const a = Math.abs(n);
  return (neg ? "-" : "") + Math.floor(a / 100) + "." + String(a % 100).padStart(2, "0");
}

/* ---------------- 字段规范化 ---------------- */
const TEXT_FIELDS = [
  "ticket_type", "invoice_no", "invoice_date", "seller_name", "seller_tax",
  "buyer_name", "buyer_tax", "status", "purpose", "note", "item", "tax_rate"
];

function normalizeFields(f) {
  const src = f || {};
  const out = {};
  for (const k of TEXT_FIELDS) out[k] = src[k] == null ? "" : String(src[k]).trim();
  out.seller_tax = out.seller_tax.toUpperCase();
  out.buyer_tax = out.buyer_tax.toUpperCase();
  out.invoice_no = out.invoice_no.replace(/\s+/g, "");
  if (!out.status) out.status = "正常";
  out.amount_total = parseMoney(src.amount_total);
  out.amount_net = parseMoney(src.amount_net);
  out.tax = parseMoney(src.tax);
  return out;
}

function parseDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s || "")) return null;
  const d = new Date(s + "T00:00:00");
  if (isNaN(d.getTime())) return null;
  if (d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0") !== s) return null;
  return d;
}

function fingerprint(f) {
  if (!f) return null;
  if (f.invoice_no) return "inv:" + f.invoice_no.toUpperCase();
  if (f.seller_name && f.invoice_date && f.amount_total != null) return "rec:" + f.seller_name + "|" + f.invoice_date + "|" + f.amount_total;
  return null;
}

function spaceName(profile, key) {
  if (key === "personal") return "个人报销";
  if (key === "company") return "一人公司";
  return key || "";
}

/* ---------------- 四道关 ---------------- */
function runGates(fields, ctx) {
  const f = fields || {};
  const profile = (ctx && ctx.profile) || {};
  const spaces = profile.spaces || {};
  const others = ((ctx && ctx.tickets) || []).filter((t) => t && t.id !== ctx.selfId && t.status !== STATUS.REJECTED && t.status !== STATUS.RETURNED);
  const now = (ctx && ctx.now) || new Date();
  const rules = [];
  const add = (gate, code, level, msg) => rules.push({ gate, code, level, msg });

  // 刚投递还没录要素的票：不是红灯，是「待填」
  const blank = !f.buyer_tax && !f.buyer_name && !f.invoice_no && !f.seller_name && !f.ticket_type && f.amount_total == null && !f.purpose;
  if (blank) {
    add(0, "待填", "yellow", "还没录票面要素：点「去补填」照票面抄一遍，填完自动判定");
    return { color: COLOR.YELLOW, space: null, rules };
  }

  /* 关一 主体路由 */
  let space = null;
  const enabled = ["personal", "company"].filter((k) => spaces[k] && spaces[k].enabled);
  const byTax = {};
  for (const k of enabled) {
    const t = String(((spaces[k].entity || {}).tax_id) || "").toUpperCase();
    if (t) byTax[t] = k;
  }
  if (!f.buyer_tax) {
    add(1, "R02", "red", "抬头缺购方税号，认不出是哪个主体的票");
  } else if (!byTax[f.buyer_tax]) {
    const hint = enabled.map((k) => spaceName(profile, k) + " " + (((spaces[k].entity || {}).tax_id) || "（未填税号）")).join("、");
    add(1, "R01", "red", "购方税号 " + f.buyer_tax + " 不在你配置的主体里（" + hint + "）");
  } else {
    space = byTax[f.buyer_tax];
    const ename = String(((spaces[space].entity || {}).name) || "").trim();
    if (!f.buyer_name) add(1, "R02", "red", "抬头缺购方名称（只有税号不行）");
    else if (ename && f.buyer_name.replace(/\s+/g, "") !== ename.replace(/\s+/g, "")) add(1, "R01", "red", "购方名称「" + f.buyer_name + "」与配置主体「" + ename + "」对不上，抬头可能写错了");
  }

  /* 关二 指纹去重 */
  const fp = fingerprint(f);
  if (fp) {
    const dup = others.find((t) => t.status !== STATUS.REJECTED && fingerprint(t.fields) === fp);
    if (dup) {
      const where = dup.status === STATUS.BOOKED ? "已入账" : "还在票据箱";
      add(2, "R03", "red", "重复票：同指纹的票" + where + "（" + (dup.fields.invoice_no || "收据指纹") + "）。确认重复就剔除");
    }
  }
  if (f.seller_name && f.invoice_date && f.amount_total != null && f.amount_total > 0) {
    const r04 = others.find((t) => t.fields.seller_name === f.seller_name && t.fields.invoice_date === f.invoice_date &&
      t.fields.amount_total === f.amount_total && (t.fields.invoice_no || "") !== (f.invoice_no || ""));
    if (r04) add(2, "R04", "yellow", "同销方、同一天、同一金额还有一张（票号 " + (r04.fields.invoice_no || "未填") + "），疑似拆票/重开");
    if (/^\d{6,}$/.test(f.invoice_no || "")) {
      // 数电票 20 位超过 JS 安全整数（9e15），必须用 BigInt 比相邻
      let n = null;
      try { n = BigInt(f.invoice_no); } catch (e) { n = null; }
      const r16 = n == null ? null : others.find((t) => {
        if (t.fields.seller_name !== f.seller_name || t.fields.invoice_date !== f.invoice_date) return false;
        if (!/^\d{6,}$/.test(t.fields.invoice_no || "")) return false;
        try { const m = BigInt(t.fields.invoice_no); return (m > n ? m - n : n - m) === 1n; } catch (e) { return false; }
      });
      if (r16) add(2, "R16", "yellow", "同商户同一天票号连着（与 " + r16.fields.invoice_no + " 相邻），拆票嫌疑");
    }
  }
  if (ctx && ctx.fileSha) {
    const r20 = others.find((t) => t.file && t.file.sha256 === ctx.fileSha);
    if (r20) add(2, "R20", "yellow", "同一份文件已经投递过（在票据箱 " + (r20.id || "") + "），别重复记账");
  }

  /* 关三 归类 */
  const spCfg = space ? (spaces[space] || {}) : {};
  const purList = Array.isArray(spCfg.purposes) && spCfg.purposes.length ? spCfg.purposes : [];
  const maxChars = (() => {
    const n = Number((((spCfg.note || {}).max_chars)) || ((profile.note || {}).max_chars) || 80);
    return n >= 10 && n <= 200 ? n : 80;
  })();
  const reqPurposes = ((((profile.note || {}).required_purposes) || []).length ? profile.note.required_purposes : P.DEFAULT_NOTE.required_purposes);

  if (!f.purpose) {
    add(3, "R21", "yellow", "还没选用途（转账和记账都要用），选一个");
  } else if (space && purList.length && purList.indexOf(f.purpose) < 0) {
    add(3, "R21", "yellow", "用途「" + f.purpose + "」不在「" + spaceName(profile, space) + "」的清单里，换一个或去配置里加");
  }
  if (f.purpose && f.purpose.length && FALLBACK_PURPOSES.indexOf(f.purpose) >= 0 && !f.note) {
    add(3, "R25", "red", "兜底用途「" + f.purpose + "」必须写备注：写清是什么钱（对象+事由+期间）");
  }
  if (f.purpose && reqPurposes.indexOf(f.purpose) >= 0) {
    // 备注规范「用途-对象-期间[-单号]」：按 - / 空格 / 顿号 拆，至少要有 3 段（用途 + 对象 + 事由/期间）
    const parts = String(f.note || "").split(/[-－—/、,，\s]+/).filter((x) => x.length >= 1);
    if (!f.note || parts.length < 3) add(3, "R22", "yellow", "「" + f.purpose + "」的备注要写清对象和事由（例：" + f.purpose + "-客户张总-12月）");
  }
  if (f.note && f.note.length > maxChars) add(3, "N01", "yellow", "备注 " + f.note.length + " 字，超过上限 " + maxChars + " 字，银行里写不下，请删短");
  const contra = contradiction(f.ticket_type, f.purpose);
  if (contra) add(3, "R24", "yellow", "用途「" + f.purpose + "」和票种「" + f.ticket_type + "」对不上：这张票一般是「" + contra + "」");

  /* 关四 闭环校验 */
  if (f.amount_total == null) add(4, "R18", "yellow", "价税合计还没填，填了才能入账");
  else if (isNaN(f.amount_total) || f.amount_total <= 0) add(4, "R18", "red", "价税合计是 0、负数或不是数字，不能入账");
  if (f.amount_net != null && f.tax != null && !isNaN(f.amount_net) && !isNaN(f.tax) && f.amount_total != null && !isNaN(f.amount_total)) {
    if (f.amount_net + f.tax !== f.amount_total) add(4, "R05", "red", "价税合计 " + money(f.amount_total) + " ≠ 不含税 " + money(f.amount_net) + " + 税额 " + money(f.tax) + "（差 " + money(f.amount_total - f.amount_net - f.tax) + "）");
  }
  if (f.status === "作废" || f.status === "红冲") add(4, "R06", "red", "票面状态是「" + f.status + "」，不能当正常票入账（红冲走红字冲减）");
  const d = parseDate(f.invoice_date);
  if (f.invoice_date && !d) {
    add(4, "R07", "yellow", "开票日期格式不对（要 2027-01-05 这样）");
  } else if (d) {
    const days = Math.floor((now.getTime() - d.getTime()) / 86400000);
    if (days > 365) add(4, "R07", "yellow", "开票日期 " + f.invoice_date + " 超过 12 个月（" + days + " 天），留意税前扣除");
    else if (d.getFullYear() !== now.getFullYear()) add(4, "R07", "info", "跨年票：开票日期 " + f.invoice_date + " 在 " + d.getFullYear() + " 年，归发生月记（不判黄）");
  }
  if (!(ctx && ctx.hasFile)) add(4, "R19", "yellow", "这张票没有挂原始文件（照片/PDF），入账前最好补上");

  const hasRed = rules.some((r) => r.level === "red");
  const hasYellow = rules.some((r) => r.level === "yellow"); // info 级只提示，不影响颜色
  return { color: hasRed ? COLOR.RED : hasYellow ? COLOR.YELLOW : COLOR.GREEN, space, rules };
}

function contradiction(ticketType, purpose) {
  if (!ticketType || !purpose) return null;
  const map = {
    "餐饮票": { bad: ["办公费", "采购货款", "工程款", "运费", "租赁费", "水电费", "通讯费"], good: "餐费" },
    "住宿票": { bad: ["办公费", "采购货款", "工程款", "运费"], good: "差旅费" },
    "过路费票": { bad: ["办公费", "采购货款", "工程款", "采购货款"], good: "交通费" },
    "加油票": { bad: ["办公费", "采购货款", "工程款"], good: "交通费" },
    "销售发票": { bad: ["办公费", "餐费", "差旅费", "住宿", "日常报销费用", "垫付资金"], good: "销售结算类用途" }
  };
  const m = map[ticketType];
  if (m && m.bad.indexOf(purpose) >= 0) return m.good;
  return null;
}

/* ---------------- 本地存储 ---------------- */
function inboxPath(dir) { return path.join(dir, "inbox.json"); }
function filesDir(dir) { return path.join(dir, "inbox_files"); }

function loadInbox(dir) {
  const file = inboxPath(dir);
  if (!fs.existsSync(file)) return { ok: true, tickets: [] };
  let raw;
  try { raw = fs.readFileSync(file, "utf8"); } catch (e) { return { ok: false, errors: [{ message: "票据箱文件读不出来：" + (e.message || e) }], tickets: [] }; }
  let obj;
  try { obj = JSON.parse(raw); } catch (e) { return { ok: false, errors: [{ message: "票据箱文件坏了（不是合法 JSON），没有改动它" }], tickets: [] }; }
  if (!obj || !Array.isArray(obj.tickets)) return { ok: false, errors: [{ message: "票据箱文件结构不对，没有改动它" }], tickets: [] };
  return { ok: true, tickets: obj.tickets, version: obj.version || INBOX_VERSION };
}

function saveInbox(dir, tickets) {
  fs.mkdirSync(dir, { recursive: true });
  const file = inboxPath(dir);
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify({ version: INBOX_VERSION, updated_at: new Date().toISOString(), tickets }, null, 2), "utf8");
  fs.renameSync(tmp, file);
  return { ok: true };
}

function nextId(tickets) {
  const day = new Date();
  const p = (n) => String(n).padStart(2, "0");
  const prefix = "T" + day.getFullYear() + p(day.getMonth() + 1) + p(day.getDate()) + "-";
  let max = 0;
  for (const t of tickets) {
    if (t && typeof t.id === "string" && t.id.indexOf(prefix) === 0) {
      const n = parseInt(t.id.slice(prefix.length), 10);
      if (n > max) max = n;
    }
  }
  return prefix + String(max + 1).padStart(3, "0");
}

function sha256File(file) {
  const h = crypto.createHash("sha256");
  h.update(fs.readFileSync(file));
  return h.digest("hex");
}

function newTicket(tickets, fileInfo) {
  const now = new Date().toISOString();
  return {
    id: nextId(tickets),
    created_at: now,
    updated_at: now,
    file: fileInfo || null,
    fields: normalizeFields({}),
    space: null,
    color: null,
    rules: [],
    status: STATUS.STAGED,
    override: null,
    decisions: [],
    booked_at: null
  };
}

function gateTicket(t, all, profile) {
  const g = runGates(t.fields, { profile, tickets: all, selfId: t.id, fileSha: t.file ? t.file.sha256 : null, hasFile: !!(t.file && t.file.sha256), now: new Date() });
  t.space = g.space;
  t.color = g.color;
  t.rules = g.rules;
  return t;
}

/* v0.2.22 双空间分家：票据投递/手填时落在哪扇门就归哪扇门（空白票保留归属，不在两扇门里两头露）；
   一旦录了要素，最终归属仍由购方税号判定（R01）。 */
function isBlankTicket(t) {
  return !!(t && t.rules && t.rules.length === 1 && t.rules[0].code === "待填");
}
function stampSpace(t, space) {
  if ((space === "personal" || space === "company") && isBlankTicket(t)) t.space = space;
}
function gateKeep(t, all, profile) {
  const before = t.space;
  gateTicket(t, all, profile);
  if (!t.space && before && isBlankTicket(t)) t.space = before;
}

/* ---------------- 对外操作 ---------------- */
function listInbox(dir) {
  const r = loadInbox(dir);
  const tickets = r.tickets || [];
  const counts = { all: 0, green: 0, yellow: 0, red: 0, booked: 0, returned: 0, rejected: 0, staged: 0 };
  for (const t of tickets) {
    if (t.status === STATUS.BOOKED) { counts.booked++; counts.green++; }
    else if (t.status === STATUS.RETURNED) counts.returned++;
    else if (t.status === STATUS.REJECTED) counts.rejected++;
    else { counts.staged++; if (t.color === COLOR.RED) counts.red++; else if (t.color === COLOR.YELLOW) counts.yellow++; else counts.green++; }
    counts.all++;
  }
  return { ok: r.ok !== false, errors: r.errors || [], tickets, counts };
}

function importFiles(dir, profile, filePaths, space) {
  const r = loadInbox(dir);
  if (r.ok === false) return { ok: false, errors: r.errors };
  const tickets = r.tickets;
  const added = [], merged = [], skipped = [];
  const fd = filesDir(dir);
  fs.mkdirSync(fd, { recursive: true });
  for (const src of filePaths || []) {
    const base = path.basename(src);
    const ext = path.extname(src).toLowerCase();
    if (ALLOW_TYPES.indexOf(ext) < 0) { skipped.push({ name: base, reason: "只收 PDF / JPG / PNG / BMP" }); continue; }
    let sha, size;
    try { sha = sha256File(src); size = fs.statSync(src).size; } catch (e) { skipped.push({ name: base, reason: "读不了这个文件：" + (e.message || e) }); continue; }
    if (size > 30 * 1024 * 1024) { skipped.push({ name: base, reason: "文件超过 30MB" }); continue; }
    const prev = tickets.find((t) => t.file && t.file.sha256 === sha && t.status !== STATUS.REJECTED);
    if (prev) { merged.push({ name: base, existing: prev.id }); continue; }
    const dst = path.join(fd, sha + ext);
    try { if (!fs.existsSync(dst)) fs.copyFileSync(src, dst); } catch (e) { skipped.push({ name: base, reason: "复制失败：" + (e.message || e) }); continue; }
    const t = newTicket(tickets, { name: base, ext: ext.slice(1), sha256: sha, size });
    gateTicket(t, tickets, profile);
    stampSpace(t, space);
    tickets.push(t);
    added.push(t);
  }
  // 新票可能与既有票重复（R03/R04/R16），重判一遍待认领的票，保证列表颜色准（已入账的不动）
  for (const t of tickets) {
    if (t.status === STATUS.STAGED) gateKeep(t, tickets, profile);
  }
  saveInbox(dir, tickets);
  return { ok: true, added, merged, skipped };
}

function createEmpty(dir, profile, space) {
  const r = loadInbox(dir);
  if (r.ok === false) return { ok: false, errors: r.errors };
  const t = newTicket(r.tickets, null);
  gateTicket(t, r.tickets, profile);
  stampSpace(t, space);
  r.tickets.push(t);
  saveInbox(dir, r.tickets);
  return { ok: true, ticket: t };
}

function saveTicket(dir, profile, payload) {
  const r = loadInbox(dir);
  if (r.ok === false) return { ok: false, errors: r.errors };
  const t = r.tickets.find((x) => x.id === (payload && payload.id));
  if (!t) return { ok: false, error: "找不到这张票（可能已被剔除）" };
  if (t.status === STATUS.BOOKED) return { ok: false, error: "这张票已经入账了，要改先退回或剔除" };
  if (t.status !== STATUS.STAGED) return { ok: false, error: "这张票已退回/剔除，先点「放回待认领」再改" };
  const f = normalizeFields(payload.fields);
  if (f.amount_total != null && isNaN(f.amount_total)) return { ok: false, error: "价税合计填得不对：只能填数字，最多两位小数" };
  if (f.amount_net != null && isNaN(f.amount_net)) return { ok: false, error: "不含税金额填得不对" };
  if (f.tax != null && isNaN(f.tax)) return { ok: false, error: "税额填得不对" };
  t.fields = f;
  t.updated_at = new Date().toISOString();
  // 重新判定：这张票 + 其他还在待认领的票（已入账/退回/剔除的不动）
  for (const x of r.tickets) { if (x.status === STATUS.STAGED) gateKeep(x, r.tickets, profile); }
  const g = t;
  if (g.status === STATUS.STAGED && g.color === COLOR.GREEN) {
    g.status = STATUS.BOOKED;
    g.booked_at = new Date().toISOString();
    g.decisions.push({ at: g.booked_at, action: "book", note: "绿：四道关无告警，直接入账" });
  }
  saveInbox(dir, r.tickets);
  return { ok: true, ticket: g, autoBooked: g.status === STATUS.BOOKED };
}

function decide(dir, profile, payload) {
  const r = loadInbox(dir);
  if (r.ok === false) return { ok: false, errors: r.errors };
  const t = r.tickets.find((x) => x.id === (payload && payload.id));
  if (!t) return { ok: false, error: "找不到这张票" };
  const act = payload && payload.action;
  const now = new Date().toISOString();
  if (act === "book") {
    if (t.color === COLOR.RED) return { ok: false, error: "红票不能入账：先把告警改掉（改完重判），或退回 / 剔除" };
    if (t.color === COLOR.YELLOW && !(payload.note && String(payload.note).trim())) return { ok: false, error: "黄票强制入账要写一句原因（留痕）" };
    if (t.status === STATUS.BOOKED) return { ok: false, error: "已经入账了" };
    t.status = STATUS.BOOKED;
    t.booked_at = now;
    if (t.color === COLOR.YELLOW) t.override = { at: now, rules: (t.rules || []).map((x) => x.code), note: String(payload.note || "").trim() };
    t.decisions.push({ at: now, action: "book", note: t.color === COLOR.YELLOW ? "黄票确认入账：" + String(payload.note).trim() : "入账" });
    t.updated_at = now;
    saveInbox(dir, r.tickets);
    return { ok: true, ticket: t };
  }
  if (act === "return") {
    if (t.status === STATUS.BOOKED) return { ok: false, error: "已入账的票不能直接退回，先剔除再重投" };
    t.status = STATUS.RETURNED;
    t.decisions.push({ at: now, action: "return", note: String(payload.note || "退回重开") });
    t.updated_at = now;
    saveInbox(dir, r.tickets);
    return { ok: true, ticket: t };
  }
  if (act === "reject") {
    if (t.status === STATUS.BOOKED) return { ok: false, error: "已入账的票不能直接剔除，先退回" };
    t.status = STATUS.REJECTED;
    t.decisions.push({ at: now, action: "reject", note: String(payload.note || "剔除") });
    t.updated_at = now;
    saveInbox(dir, r.tickets);
    return { ok: true, ticket: t };
  }
  if (act === "reopen") {
    if (t.status === STATUS.BOOKED) return { ok: false, error: "已入账的票不能放回待认领" };
    t.status = STATUS.STAGED;
    gateKeep(t, r.tickets, profile);
    t.decisions.push({ at: now, action: "reopen", note: "放回待认领重新判定" });
    t.updated_at = now;
    saveInbox(dir, r.tickets);
    return { ok: true, ticket: t };
  }
  return { ok: false, error: "不认识的动作：" + act };
}

function filePathOf(dir, ticket) {
  if (!ticket || !ticket.file || !ticket.file.sha256) return null;
  return path.join(filesDir(dir), ticket.file.sha256 + "." + (ticket.file.ext || "pdf"));
}

module.exports = {
  INBOX_VERSION, STATUS, COLOR, ALLOW_TYPES,
  parseMoney, money, normalizeFields, fingerprint, parseDate,
  runGates, contradiction,
  loadInbox, saveInbox, listInbox, importFiles, createEmpty, saveTicket, decide, filePathOf
};
