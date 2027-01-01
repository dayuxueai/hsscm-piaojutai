"use strict";

/**
 * 票搭子 v0.2 · 对账引擎（纯 JS，通用能力，不含任何一家公司名称）
 *
 * 两条互不相干的线（设计稿第 21.0 节）：
 *   ① 一人公司：银行流水是唯一佐证。手填「未收/待付」只能落「待佐证」，
 *      只有导入新流水后按「金额 + 对方 + 日期窗口」匹配成功，才自动转「已确认」（R47）。
 *      报表头必须有「流水佐证条」，滞后分级提醒（R39–R46），不做「我已更新」假按钮（R40）。
 *   ② 个人报销：没有银行流水，靠「票据 × 行程」核对（设计稿 5.4），
 *      不跑 R39–R47、不显示流水佐证条、不做手填待佐证。
 *
 * 金额一律以「分」存；日期一律 YYYY-MM-DD；流水主键 = 流水号，无流水号用「日期+金额+余额」组合（第 11.1 节）。
 */

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const XLSX = require("./xlsx");

const VERSION = 1;
const MANUAL_PENDING = "待佐证";
const MANUAL_CONFIRMED = "已确认";

/* ------------------------------ 日期与金额工具 ------------------------------ */
function isDate(s) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(s || "")) && !isNaN(dateMs(String(s)));
}
function dateMs(s) {
  return Date.parse(String(s) + "T00:00:00Z");
}
function calDays(a, b) {
  if (!isDate(a) || !isDate(b)) return 0;
  return Math.round((dateMs(b) - dateMs(a)) / 86400000);
}
function addDays(s, n) {
  if (!isDate(s)) return "";
  const d = new Date(dateMs(s) + n * 86400000);
  return d.toISOString().slice(0, 10);
}
function weekday(s) { // 0=周日 .. 6=周六
  return isDate(s) ? new Date(dateMs(s)).getUTCDay() : -1;
}
/** 只数周一至周五（a 之后、到 b 为止的工作日数；周末不算滞后） */
function workdaysBetween(a, b) {
  if (!isDate(a) || !isDate(b)) return 0;
  const diff = calDays(a, b);
  if (diff <= 0) return 0;
  let n = 0;
  for (let i = 1; i <= diff; i++) {
    const w = weekday(addDays(a, i));
    if (w >= 1 && w <= 5) n++;
  }
  return n;
}
function fmtDate(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return String(iso);
  const p = (x) => String(x).padStart(2, "0");
  return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + " " + p(d.getHours()) + ":" + p(d.getMinutes());
}
function todayStr() {
  const d = new Date();
  const p = (x) => String(x).padStart(2, "0");
  return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate());
}
function yuan(cents) {
  const n = Number(cents) || 0, neg = n < 0, a = Math.abs(n);
  return (neg ? "-" : "") + Math.floor(a / 100) + "." + String(a % 100).padStart(2, "0");
}
/** 解析金额到「分」；支持 ¥、逗号、括号负数、中文全角字符 */
function parseCents(v) {
  let s = String(v == null ? "" : v).trim()
    .replace(/[¥￥,，\s\t]/g, "").replace(/。/g, ".")
    .replace(/[０-９．－＋]/g, (c) => "0123456789.-+"["０１２３４５６７８９．－＋".indexOf(c)]);
  if (!s) return null;
  let neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
  if (/^-/.test(s)) { neg = true; s = s.replace(/^-/, ""); }
  if (s.startsWith("+")) s = s.slice(1);
  if (!/^\d+(\.\d{0,4})?$/.test(s)) return null;
  const n = Math.round(parseFloat(s) * 100);
  return neg ? -n : n;
}
function normDate(v) {
  if (v == null) return "";
  if (typeof v === "number" && v > 20000 && v < 80000) { // Excel 日期序列
    const d = new Date(Date.UTC(1899, 11, 30) + Math.round(v) * 86400000);
    return d.toISOString().slice(0, 10);
  }
  let s = String(v).trim();
  if (!s) return "";
  s = s.replace(/[年\/\.]/g, "-").replace(/月/g, "-").replace(/日/g, "").replace(/时.*$/, "");
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (m) return m[1] + "-" + m[2].padStart(2, "0") + "-" + m[3].padStart(2, "0");
  m = /^(\d{4})(\d{2})(\d{2})$/.exec(s);
  if (m) return m[1] + "-" + m[2] + "-" + m[3];
  return "";
}
function cleanName(s) {
  return String(s == null ? "" : s).replace(/\s+/g, "").replace(/[()（）]/g, "").slice(0, 80);
}
function coreName(s) {
  return cleanName(s)
    .replace(/(有限责任|股份|有限公司|公司|个体户|经营部|商行|中心|厂|店)/g, "")
    .slice(0, 40);
}
/** 对方名称匹配：核心名互含（≥2 字）或全称互含 */
function nameMatch(a, b) {
  const ca = coreName(a), cb = coreName(b);
  if (!ca || !cb) return 0;
  if (ca === cb) return 3;
  if (ca.length >= 2 && cb.includes(ca)) return 2;
  if (cb.length >= 2 && ca.includes(cb)) return 2;
  const fa = cleanName(a), fb = cleanName(b);
  if (fa.length >= 2 && fb.includes(fa)) return 1;
  if (fb.length >= 2 && fa.includes(fb)) return 1;
  return 0;
}

/* ------------------------------ 持久化 ------------------------------ */
function emptyState() {
  return {
    version: VERSION,
    updated_at: "",
    company: { latest: null, batches: [], txs: [], manuals: [] },
    personal: { trips: [] }
  };
}
function normalizeState(raw) {
  const s = emptyState();
  if (!raw || typeof raw !== "object") return s;
  const c = raw.company || {}, p = raw.personal || {};
  s.company.latest = c.latest && typeof c.latest === "object" ? c.latest : null;
  s.company.batches = Array.isArray(c.batches) ? c.batches : [];
  s.company.txs = Array.isArray(c.txs) ? c.txs : [];
  s.company.manuals = Array.isArray(c.manuals) ? c.manuals : [];
  s.personal.trips = Array.isArray(p.trips) ? p.trips : [];
  s.updated_at = String(raw.updated_at || "");
  return s;
}
function statePath(dir) { return path.join(dir, "reconcile.json"); }
function loadState(dir) {
  try {
    if (!fs.existsSync(statePath(dir))) return { ok: true, state: emptyState() };
    const s = normalizeState(JSON.parse(fs.readFileSync(statePath(dir), "utf8")));
    return { ok: true, state: s };
  } catch (e) {
    return { ok: false, errors: [{ path: "reconcile.json", message: "对账数据读不出来：" + (e.message || e) }], state: emptyState() };
  }
}
function saveState(dir, state) {
  const s = normalizeState(state);
  s.updated_at = new Date().toISOString();
  const p = statePath(dir);
  const tmp = p + ".tmp";
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(s, null, 2), "utf8");
    fs.renameSync(tmp, p);
    return { ok: true, state: s };
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (er) {}
    return { ok: false, error: "对账数据写不进去：" + (e.message || e) };
  }
}

/* ------------------------------ 流水解析（xlsx / csv） ------------------------------ */
const HEADERS = {
  date: ["交易日期", "记账日期", "交易时间", "入账日期", "日期", "交易年月日", "TIME", "DATE"],
  amount: ["交易金额", "发生额", "收支金额", "金额", "AMOUNT"],
  income: ["收入金额", "收入", "贷方发生额", "转入金额", "进账金额", "CREDIT"],
  expense: ["支出金额", "支出", "借方发生额", "转出金额", "出账金额", "DEBIT"],
  direction: ["收支方向", "收支标志", "借贷标志", "收付标志", "收支类型", "方向", "借贷", "DRCR"],
  counterparty: ["对方户名", "对方名称", "对方账户名称", "交易对手", "交易对方", "往来户名", "对方", "收款人", "付款人", "商户名称"],
  summary: ["摘要", "交易摘要", "用途", "附言", "备注", "交易说明", "DESCRIPTION"],
  balance: ["账户余额", "余额", "可用余额", "BALANCE"],
  flow_no: ["交易流水号", "银行流水号", "流水号", "业务流水号", "回单编号", "交易编号", "凭证号", "交易单号", "REFNO"]
};

function csvRows(buf) {
  let txt = Buffer.isBuffer(buf) ? buf.toString("utf8") : String(buf || "");
  txt = txt.replace(/^\uFEFF/, "");
  if (txt.indexOf("\uFFFD") >= 0) {
    throw new Error("这份 CSV 不是 UTF-8 编码，中文会乱码。请在 Excel 里另存为「CSV UTF-8」或直接存成 .xlsx 再导入。");
  }
  const lines = txt.split(/\r?\n/).filter((l) => l.replace(/[\s,，\t;；]/g, "") !== "");
  const sep = (lines[0] || "").indexOf("\t") > (lines[0] || "").indexOf(",") ? "\t" : ",";
  return lines.map((line) => {
    const out = [];
    let cur = "", q = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (q && line[i + 1] === '"') { cur += '"'; i++; }
        else q = !q;
      } else if (ch === sep && !q) { out.push(cur.trim()); cur = ""; }
      else cur += ch;
    }
    out.push(cur.trim());
    return out;
  });
}

function detectMapping(rows) {
  let hi = -1, map = null, best = 0;
  const limit = Math.min(rows.length, 12);
  for (let r = 0; r < limit; r++) {
    const row = rows[r] || [];
    const m = {}, hit = new Set();
    row.forEach((cell, i) => {
      const t = cleanName(cell).toUpperCase();
      if (!t) return;
      for (const key of Object.keys(HEADERS)) {
        if (hit.has(key)) continue;
        if (HEADERS[key].some((h) => t === cleanName(h).toUpperCase() || (t.length >= 2 && t.indexOf(cleanName(h).toUpperCase()) >= 0))) {
          m[key] = i; hit.add(key); break;
        }
      }
    });
    const score = hit.size + (hit.has("date") ? 3 : 0) + (hit.has("amount") || (hit.has("income") && hit.has("expense")) ? 3 : 0);
    if (score > best) { best = score; hi = r; map = m; }
  }
  if (best < 4 || !map || map.date == null) return null;
  return { headerRow: hi, map };
}

function parseStatementBuffer(buf, fileName) {
  const ext = path.extname(String(fileName || "")).toLowerCase();
  let rows;
  if (ext === ".xlsx") rows = XLSX.readXlsx(buf);
  else if (ext === ".csv" || ext === ".txt") rows = csvRows(buf);
  else throw new Error("流水只支持银行导出的 .xlsx 或 .csv 文件");
  const det = detectMapping(rows);
  if (!det) throw new Error("没认出流水表头。需要至少能认出「交易日期」和「金额/收入支出」列，请确认选的是银行流水原文件。");
  const { headerRow, map } = det;
  const txs = [], skipped = [];
  for (let r = headerRow + 1; r < rows.length; r++) {
    const row = rows[r] || [];
    const at = (k) => (map[k] == null ? "" : row[map[k]] == null ? "" : String(row[map[k]]).trim());
    const date = normDate(at("date"));
    let cents = null, direction = "";
    const inc = parseCents(at("income")), exp = parseCents(at("expense"));
    if (map.amount != null) cents = parseCents(at("amount"));
    if (!cents && (inc || exp)) cents = Math.abs(inc || 0) > 0 ? Math.abs(inc) : -Math.abs(exp || 0);
    if (cents == null || cents === 0) { skipped.push(r + 1); continue; }
    if (!date) { skipped.push(r + 1); continue; }
    const d = cleanName(at("direction")).toLowerCase();
    if (/收|入|贷|进|转入|credit|cr|\+/.test(d)) direction = "in";
    else if (/付|支|出|借|转出|debit|dr|-/.test(d)) direction = "out";
    else if (cents < 0) direction = "out";
    else if (map.income != null && inc && !exp) direction = "in";
    else if (map.expense != null && exp && !inc) direction = "out";
    else direction = cents < 0 ? "out" : "in";
    const amount = Math.abs(cents);
    const balance = parseCents(at("balance"));
    const flowNo = at("flow_no").slice(0, 64);
    const signed = direction === "in" ? amount : -amount;
    const key = flowNo ? ("N:" + flowNo) : ("C:" + date + "|" + signed + "|" + (balance == null ? "" : balance));
    txs.push({
      key,
      flow_no: flowNo,
      date,
      direction,
      amount,
      balance: balance == null ? null : balance,
      counterparty: at("counterparty").slice(0, 100),
      summary: at("summary").slice(0, 140),
      import_batch: ""
    });
  }
  return { txs, skipped, headerRow, map, columns: Object.keys(map) };
}
function statementFingerprint(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

/* ------------------------------ 流水佐证状态 ------------------------------ */
function statementLag(latest, today) {
  const t = isDate(today) ? today : todayStr();
  if (!latest || !isDate(latest.latest_trade_date)) {
    return { level: "none", days: 0, label: "还没导入流水", text: "一人公司的未收/待付，必须用最新银行流水佐证；先导一次流水。", canExport: false };
  }
  const days = workdaysBetween(latest.latest_trade_date, t);
  if (days <= 1) return { level: "green", days, label: "最新", text: "流水是最新的。", canExport: true };
  if (days <= 3) return { level: "gray", days, label: "建议更新流水", text: "流水滞后 " + days + " 个工作日，建议更新。", canExport: true };
  if (days <= 7) return { level: "yellow", days, label: "数据可能失真", text: "流水滞后 " + days + " 个工作日，未收/待付仅供参考。", canExport: true };
  return { level: "red", days, label: "已失真", text: "本报表流水截至 " + latest.latest_trade_date + "，已滞后 " + days + " 个工作日，数字不可直接用于收付款。", canExport: true };
}

/* ------------------------------ 手填待佐证与自动转正 ------------------------------ */
function manualAlert(m, today) {
  if (!m || m.status !== MANUAL_PENDING) return { level: "", days: 0, text: "" };
  const t = isDate(today) ? today : todayStr();
  if (!isDate(m.expected_date)) return { level: "gray", days: 0, text: "待佐证" };
  const d = workdaysBetween(m.expected_date, t);
  if (d >= 15) return { level: "red", days: d, text: "超期未佐证（预计日后 " + d + " 个工作日仍无流水匹配）" };
  if (d >= 3) return { level: "yellow", days: d, text: "已到期 " + d + " 个工作日仍无流水佐证" };
  return { level: "gray", days: d, text: "待佐证" };
}

function scoreMatch(tx, m) {
  if (tx.direction !== (m.kind === "unreceived" ? "in" : "out")) return -1;
  if (Number(tx.amount) !== Number(m.amount)) return -1; // 金额不符不自动改数，走差异说明
  const ns = nameMatch(tx.counterparty || tx.summary, m.counterparty);
  if (ns <= 0) return -1;
  const dExp = isDate(m.expected_date) ? Math.abs(calDays(tx.date, m.expected_date)) : 999;
  const dOcc = isDate(m.occurred_date) ? Math.abs(calDays(tx.date, m.occurred_date)) : 999;
  const window = Math.min(dExp, dOcc);
  if (window > 7) return -1;
  if (isDate(m.occurred_date) && calDays(m.occurred_date, tx.date) < -3) return -1;
  return ns * 100 - window;
}

/** 用全部流水尝试把手填「待佐证」转正（R47）；返回本次转正列表 */
function confirmPending(state, today) {
  const txs = (state.company && state.company.txs) || [];
  const manuals = (state.company && state.company.manuals) || [];
  const t = isDate(today) ? today : todayStr();
  const used = new Set();
  for (const m of manuals) if (m.status === MANUAL_CONFIRMED && m.matched_tx_id) used.add(m.matched_tx_id);
  const confirmed = [];
  for (const m of manuals) {
    if (m.status !== MANUAL_PENDING) continue;
    let best = null, bestScore = -1;
    for (const tx of txs) {
      if (used.has(tx.key)) continue;
      const sc = scoreMatch(tx, m);
      if (sc > bestScore) { bestScore = sc; best = tx; }
    }
    if (best) {
      m.status = MANUAL_CONFIRMED;
      m.matched_tx_id = best.key;
      m.matched_tx_date = best.date;
      m.matched_batch_id = best.import_batch || "";
      m.confirmed_at = new Date().toISOString();
      used.add(best.key);
      confirmed.push({ id: m.id, counterparty: m.counterparty, amount: m.amount, tx: best });
    }
  }
  return confirmed;
}

function addManual(state, payload, opts) {
  const o = opts || {};
  const p = payload || {};
  if (p.status || p.confirmed || p.confirmed_at || p.matched_tx_id || p.matched) {
    return { ok: false, code: "R43", error: "手填只能发起，不能直接改成「已确认/已收/已付」。只有导入流水匹配成功后才会自动转正。" };
  }
  const kind = p.kind === "unreceived" ? "unreceived" : p.kind === "payable" ? "payable" : "";
  if (!kind) return { ok: false, error: "先选「未收」还是「待付」" };
  const counterparty = String(p.counterparty || "").trim().slice(0, 80);
  if (!counterparty) return { ok: false, error: "对方名称要填（客户或供应商）" };
  const amount = p.amount != null ? Math.round(Number(p.amount)) : parseCents(p.amount_yuan);
  if (!amount || amount <= 0 || amount > 99999999999) return { ok: false, error: "金额要填大于 0 的数" };
  const today = isDate(o.today) ? o.today : todayStr();
  const occurred_date = normDate(p.occurred_date);
  if (!occurred_date) return { ok: false, error: "发生日期要填（YYYY-MM-DD）" };
  const expected_date = p.expected_date ? normDate(p.expected_date) : addDays(occurred_date, 30);
  if (!expected_date) return { ok: false, error: "预计收/付日期格式不对" };
  const m = {
    id: "M" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    space: "company",
    kind,
    counterparty,
    amount,
    subject: String(p.subject || "").trim().slice(0, 40),
    occurred_date,
    expected_date,
    basis: String(p.basis || "").trim().slice(0, 200),
    status: MANUAL_PENDING,
    source: "manual",
    manual_at: new Date().toISOString(),
    manual_by: String(o.operator || "本人手填").slice(0, 40),
    confirmed_at: "",
    matched_tx_id: "",
    matched_tx_date: "",
    matched_batch_id: ""
  };
  state.company.manuals.push(m);
  const confirmed = confirmPending(state, today);
  return { ok: true, manual: m, confirmed };
}

/** 导入新流水：指纹校验（R40）+ 增量去重（第 11.1 节）+ 手填自动转正（R47） */
function importStatement(state, payload) {
  const p = payload || {};
  const buf = p.buf || Buffer.from("");
  const fileName = String(p.fileName || "流水").slice(0, 120);
  const today = isDate(p.today) ? p.today : todayStr();
  const fp = statementFingerprint(buf);
  const fp8 = fp.slice(0, 8);
  const latest = state.company.latest;
  if (latest && latest.fingerprint === fp) {
    return {
      ok: false, code: "R40", fingerprint: fp8,
      error: "文件内容没变（指纹仍为 " + fp8 + "），你的更新没生效。请到网银重新导出后再选。"
    };
  }
  let parsed;
  try { parsed = parseStatementBuffer(buf, fileName); }
  catch (e) { return { ok: false, error: String((e && e.message) || e).slice(0, 240) }; }
  if (!parsed.txs.length) return { ok: false, error: "没读到有效交易行，请确认选对了银行导出的流水文件。" };

  const batchId = "B" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
  const existing = new Set(state.company.txs.map((t) => t.key));
  const added = [];
  for (const tx of parsed.txs) {
    if (existing.has(tx.key)) continue;
    tx.import_batch = batchId;
    existing.add(tx.key);
    state.company.txs.push(tx);
    added.push(tx);
  }
  const dates = parsed.txs.map((t) => t.date).sort();
  const batch = {
    batch_id: batchId,
    file_name: fileName,
    fingerprint: fp,
    rows: parsed.txs.length,
    added: added.length,
    latest_trade_date: dates[dates.length - 1],
    earliest_trade_date: dates[0],
    imported_at: new Date().toISOString(),
    operator: String(p.operator || "本人").slice(0, 40)
  };
  state.company.batches.push(batch);
  state.company.latest = batch;
  const confirmed = confirmPending(state, today);
  return { ok: true, batch, added: added.length, skipped: parsed.skipped.length, confirmed };
}

/* ------------------------------ 一人公司对账视图 ------------------------------ */
function matchTicketToTx(t, tx) {
  if (tx.direction !== "out") return -1;
  const f = t.fields || {};
  const amount = Number(f.amount_total) || 0;
  if (amount <= 0 || Number(tx.amount) !== amount) return -1;
  const ns = nameMatch(f.seller_name || "", tx.counterparty || tx.summary);
  const d = isDate(f.invoice_date) ? Math.abs(calDays(f.invoice_date, tx.date)) : 999;
  if (ns <= 0 && d > 3) return -1;
  if (d > 10) return -1;
  return (ns > 0 ? 100 : 0) + ns * 10 - d;
}

function companyView(state, tickets, today) {
  const t = isDate(today) ? today : todayStr();
  const c = state.company || {};
  const latest = c.latest || null;
  const txs = c.txs || [];
  const manuals = c.manuals || [];
  const lag = statementLag(latest, t);
  const usedTx = new Set();

  // ① 手填转正时占用的流水
  for (const m of manuals) if (m.status === MANUAL_CONFIRMED && m.matched_tx_id) usedTx.add(m.matched_tx_id);

  // ② 已入账的公司费用票 × 支出流水（已平 / 待补票）
  const booked = (tickets || []).filter((x) => x && x.status === "booked" && x.space === "company");
  const paidTickets = [], unpaidTickets = [];
  for (const tk of booked) {
    let best = null, bestScore = -1;
    for (const tx of txs) {
      if (usedTx.has(tx.key)) continue;
      const sc = matchTicketToTx(tk, tx);
      if (sc > bestScore) { bestScore = sc; best = tx; }
    }
    if (best && bestScore > 0) {
      usedTx.add(best.key);
      paidTickets.push({ id: tk.id, ticket: tk, tx: best });
    } else {
      unpaidTickets.push({ id: tk.id, ticket: tk });
    }
  }
  const missingTicketTxs = txs.filter((x) => x.direction === "out" && !usedTx.has(x.key));

  // ③ 两列分离（R43）：已由流水确认 / 手工填报·待佐证
  const confirmed = manuals.filter((m) => m.status === MANUAL_CONFIRMED);
  const pending = manuals.filter((m) => m.status === MANUAL_PENDING);
  const sumAmount = (arr) => arr.reduce((a, m) => a + (Number(m.amount) || 0), 0);
  const cUnrecv = confirmed.filter((m) => m.kind === "unreceived"), cPay = confirmed.filter((m) => m.kind === "payable");
  const pUnrecv = pending.filter((m) => m.kind === "unreceived"), pPay = pending.filter((m) => m.kind === "payable");

  const alerts = [];
  if (lag.level === "yellow") alerts.push({ code: "R41", level: "yellow", text: "流水滞后 " + lag.days + " 个工作日，未收/待付仅供参考 · 去更新流水" });
  if (lag.level === "red") alerts.push({ code: "R42", level: "red", text: "报表数字已失真：" + lag.text });
  const yellows = pending.filter((m) => manualAlert(m, t).level === "yellow");
  const reds = pending.filter((m) => manualAlert(m, t).level === "red");
  if (yellows.length) alerts.push({ code: "R45", level: "yellow", text: yellows.length + " 条手填记录已到期仍无流水佐证 · 去更新流水 / 去补佐证" });
  if (reds.length) alerts.push({ code: "R46", level: "red", text: reds.length + " 条手填超期未佐证，请尽快补最新流水" });
  if (!latest) alerts.push({ code: "R39", level: "gray", text: "还没有流水佐证，手填内容全部是「待佐证」" });

  const rows = manuals.map((m) => Object.assign({}, m, {
    kind_name: m.kind === "unreceived" ? "未收" : "待付",
    alert: manualAlert(m, t),
    age_days: isDate(m.occurred_date) ? Math.max(0, calDays(m.occurred_date, t)) : 0
  })).sort((a, b) => {
    if (a.status !== b.status) return a.status === MANUAL_PENDING ? -1 : 1;
    return (b.occurred_date || "").localeCompare(a.occurred_date || "") || a.id.localeCompare(b.id);
  });

  return {
    ok: true,
    space: "company",
    today: t,
    evidence: {
      latest,
      lag,
      canExport: !!(latest && latest.fingerprint && isDate(latest.latest_trade_date) && latest.imported_at),
      fingerprint8: latest ? latest.fingerprint.slice(0, 8) : "",
      coverage: {
        added: latest ? latest.added : 0,
        total_rows: txs.length,
        matched_tickets: paidTickets.length,
        unmatched_txs: missingTicketTxs.length,
        batches: c.batches.length
      },
      manual: {
        count: pending.length,
        amount: sumAmount(pending),
        yellow: yellows.length,
        red: reds.length,
        confirmed_count: confirmed.length,
        confirmed_amount: sumAmount(confirmed)
      }
    },
    alerts,
    totals: {
      confirmed: sumAmount(confirmed),
      pending: sumAmount(pending),
      grand: sumAmount(confirmed) + sumAmount(pending),
      confirmed_unreceived: sumAmount(cUnrecv),
      confirmed_payable: sumAmount(cPay),
      pending_unreceived: sumAmount(pUnrecv),
      pending_payable: sumAmount(pPay),
      confirmed_count: confirmed.length,
      pending_count: pending.length
    },
    rows,
    confirmed,
    pending,
    paidTickets,
    unpaidTickets,
    missingTicketTxs,
    batches: c.batches.slice().reverse()
  };
}

/* ------------------------------ 个人报销：票据 × 行程核对（5.4） ------------------------------ */
const TRAVEL_PURPOSES = ["差旅费", "交通费", "住宿费", "住宿票", "过路费", "停车费", "油费", "车票", "机票", "火车票", "打车费"];
const CITY_RE = /(北京|上海|广州|深圳|武汉|宜昌|襄阳|荆州|黄石|孝感|黄冈|长沙|郑州|南京|杭州|苏州|成都|重庆|西安|天津|青岛|济南|合肥|南昌|福州|厦门|昆明|贵阳|南宁|太原|石家庄|沈阳|大连|哈尔滨|长春)/g;

function citiesIn(text) {
  const m = String(text || "").match(CITY_RE);
  return m ? Array.from(new Set(m)) : [];
}
function isWeekend(s) { const w = weekday(s); return w === 0 || w === 6; }
function weekendCount(a, b) {
  let n = 0;
  for (let d = a; d <= b && n < 40; d = addDays(d, 1)) if (isWeekend(d)) n++;
  return n;
}

function addTrip(state, payload, tickets) {
  const p = payload || {};
  const start = normDate(p.start_date), end = normDate(p.end_date);
  const fromCity = String(p.from_city || "").trim().slice(0, 30);
  const toCity = String(p.to_city || "").trim().slice(0, 30);
  if (!start || !end) return { ok: false, error: "出发日期和返回日期都要填（YYYY-MM-DD）" };
  if (calDays(start, end) < 0) return { ok: false, error: "返回日期不能早于出发日期" };
  if (!fromCity || !toCity) return { ok: false, error: "出发城市和到达城市都要填" };
  const trip = {
    id: "T" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
    start_date: start,
    end_date: end,
    from_city: fromCity,
    to_city: toCity,
    transport: String(p.transport || "").trim().slice(0, 30),
    purpose: String(p.purpose || "").trim().slice(0, 60),
    created_at: new Date().toISOString()
  };
  state.personal.trips.push(trip);
  return { ok: true, trip, check: personalView(state, tickets, todayStr()) };
}

function personalView(state, tickets, today) {
  const t = isDate(today) ? today : todayStr();
  const trips = (state.personal && state.personal.trips) || [];
  const booked = (tickets || []).filter((x) => x && x.status === "booked" && x.space === "personal");
  const seenTrip = new Map();
  const tripViews = trips.map((tr) => {
    const issues = [];
    const k = tr.start_date + "|" + tr.end_date + "|" + tr.from_city + "|" + tr.to_city;
    if (seenTrip.has(k)) issues.push({ code: "T05", level: "yellow", text: "和已有的 " + seenTrip.get(k) + " 行程重复，核对是不是录重了" });
    else seenTrip.set(k, tr.id);
    const wk = weekendCount(tr.start_date, tr.end_date);
    if (wk > 0) issues.push({ code: "T04", level: "yellow", text: "行程含 " + wk + " 天周末，核对是否有周末住宿/餐费要报" });
    if (tr.start_date === tr.end_date && tr.from_city !== tr.to_city) {
      issues.push({ code: "T06", level: "yellow", text: "跨城当天往返，确认没有漏住宿或漏返程票" });
    }
    const inTrip = booked.filter((tk) => {
      const d = (tk.fields || {}).invoice_date || "";
      return isDate(d) && calDays(tr.start_date, d) >= -1 && calDays(d, tr.end_date) >= -1;
    });
    const transportTickets = inTrip.filter((tk) => /交通|过路|车|机票|油|停车|打车/.test((tk.fields || {}).ticket_type || (tk.fields || {}).purpose || ""));
    const stayTickets = inTrip.filter((tk) => /住宿|酒店|宾馆/.test((tk.fields || {}).ticket_type || (tk.fields || {}).seller_name || ""));
    // 交通票日期区间应包住住宿入离日期（5.4）
    if (stayTickets.length && !transportTickets.length) {
      issues.push({ code: "T03", level: "yellow", text: "有住宿票但没看到交通票，缺返程/去程凭证" });
    }
    if (stayTickets.length && transportTickets.length) {
      const tDates = transportTickets.map((x) => (x.fields || {}).invoice_date).filter(isDate).sort();
      for (const st of stayTickets) {
        const d = (st.fields || {}).invoice_date;
        if (isDate(d) && (d < tDates[0] || d > tDates[tDates.length - 1])) {
          issues.push({ code: "T01", level: "yellow", text: "住宿票 " + d + " 不在交通票据日期区间（" + tDates[0] + " ~ " + tDates[tDates.length - 1] + "）内" });
        }
      }
    }
    for (const tk of inTrip) {
      const f = tk.fields || {};
      const found = citiesIn((f.note || "") + " " + (f.seller_name || ""));
      if (found.length && !found.includes(tr.to_city) && !found.includes(tr.from_city)) {
        issues.push({ code: "T02", level: "yellow", text: "票据「" + (f.seller_name || tk.id) + "」提到 " + found.join("/") + "，与行程城市 " + tr.from_city + "→" + tr.to_city + " 不一致" });
      }
    }
    return Object.assign({}, tr, {
      issues,
      level: issues.length ? "yellow" : "green",
      ticket_ids: inTrip.map((x) => x.id),
      ticket_count: inTrip.length,
      amount: inTrip.reduce((a, x) => a + (Number((x.fields || {}).amount_total) || 0), 0)
    });
  });

  const claimed = new Set();
  tripViews.forEach((tv) => tv.ticket_ids.forEach((id) => claimed.add(id)));
  const ticketViews = booked.map((tk) => {
    const f = tk.fields || {};
    const isTravel = TRAVEL_PURPOSES.some((p) => (f.purpose || "").indexOf(p) >= 0 || (f.ticket_type || "").indexOf(p.replace("费", "")) >= 0);
    const issues = [];
    let tripId = "";
    const match = tripViews.find((tv) => isDate(f.invoice_date) && calDays(tv.start_date, f.invoice_date) >= -1 && calDays(f.invoice_date, tv.end_date) >= -1);
    if (match) tripId = match.id;
    else if (isTravel && trips.length) issues.push({ code: "T00", level: "yellow", text: "票据日期不在任何行程区间，核对是否漏报/错报或延迟报销" });
    return { id: tk.id, date: f.invoice_date || "", seller: f.seller_name || "", purpose: f.purpose || "", amount: Number(f.amount_total) || 0, tripId, issues };
  });

  return {
    ok: true,
    space: "personal",
    today: t,
    hasStatement: false,
    trips: tripViews,
    tickets: ticketViews,
    counts: {
      trips: tripViews.length,
      ok: tripViews.filter((x) => x.level === "green").length,
      warn: tripViews.filter((x) => x.level !== "green").length,
      outside: ticketViews.filter((x) => x.issues.length).length
    }
  };
}

/* ------------------------------ 导出对账表 xlsx ------------------------------ */
function exportXlsx(view, meta) {
  const m = meta || {};
  const ev = view.evidence || {};
  const lag = ev.lag || statementLag(null, view.today);
  const latest = ev.latest || {};
  const cols = [
    { header: "分类", width: 16 }, { header: "对方/说明", width: 30 }, { header: "金额(元)", width: 14, type: "money" },
    { header: "状态", width: 16 }, { header: "事由/科目", width: 20 },
    { header: "发生/预计日", width: 14 }, { header: "依据/备注", width: 40 }
  ];
  const rows = [];
  // 页眉：流水佐证条 + 覆盖 + 手填 + 状态 + 滞后提醒（R39 / R42）
  rows.push(["流水佐证", latest.file_name || "未导入", "", "", "流水截至 " + (latest.latest_trade_date || "—") + " · 指纹 " + (ev.fingerprint8 || "—") + " · 导入 " + fmtDate(latest.imported_at), "", ""]);
  rows.push(["覆盖", "本次新增 " + (ev.coverage ? ev.coverage.added : 0) + " 条 · 累计 " + (ev.coverage ? ev.coverage.total_rows : 0) + " 条", "", "", "匹配 " + (ev.coverage ? ev.coverage.matched_tickets : 0) + " 张费用票 · 未匹配支出 " + (ev.coverage ? ev.coverage.unmatched_txs : 0) + " 条", "", ""]);
  rows.push(["手填", "手填 " + (ev.manual ? ev.manual.count : 0) + " 条 ¥" + yuan(ev.manual ? ev.manual.amount : 0) + "（全部待佐证）", "", "", "其中超期未佐证 " + (ev.manual ? ev.manual.red : 0) + " 条 · 到期未佐证 " + (ev.manual ? ev.manual.yellow : 0) + " 条", "", ""]);
  rows.push(["状态", lag.label, "", "", lag.text, "", ""]);
  if (lag.level === "red" || lag.level === "yellow") {
    rows.push(["提醒", "R" + (lag.level === "red" ? "42" : "41"), "", "", lag.text, "", ""]);
  }
  rows.push(["", "", "", "", "", "", ""]);

  const t = view.totals || {};
  rows.push(["【已由流水确认】", "", "", "", "", "", ""]);
  for (const r of (view.confirmed || [])) {
    rows.push([r.kind_name, r.counterparty, yuan(r.amount), "已确认", r.subject || "", r.occurred_date,
      "预计 " + r.expected_date + " · 匹配流水 " + (r.matched_tx_date || "") + " · 原手填 " + fmtDate(r.manual_at) + " · " + (r.basis || "")]);
  }
  rows.push(["【手工填报 · 待佐证】", "", "", "", "", "", ""]);
  for (const r of (view.pending || [])) {
    rows.push([r.kind_name, r.counterparty, yuan(r.amount), "待佐证" + (r.alert && r.alert.level === "red" ? " · 超期未佐证" : ""), r.subject || "", r.occurred_date,
      "预计 " + r.expected_date + " · " + (r.alert ? r.alert.text : "") + " · " + (r.basis || "")]);
  }
  rows.push(["三行小计", "已确认小计", yuan(t.confirmed || 0), "", "手填小计（待佐证 " + (t.pending_count || 0) + " 条）", "", "合计 " + yuan(t.grand || 0)]);
  if (lag.level === "red" || lag.level === "yellow") {
    rows.push(["页脚提醒", lag.text, "", "", "", "", ""]);
  }
  const buf = XLSX.buildXlsx({ sheetName: String(m.sheetName || "对账表").slice(0, 31), columns: cols, rows, freezeHeader: false });
  return { buffer: buf, title: (m.spaceName || "") + "对账表" };
}

module.exports = {
  VERSION, MANUAL_PENDING, MANUAL_CONFIRMED,
  isDate, calDays, addDays, workdaysBetween, todayStr, yuan, parseCents, normDate, nameMatch,
  emptyState, normalizeState, statePath, loadState, saveState,
  csvRows, detectMapping, parseStatementBuffer, statementFingerprint, statementLag, manualAlert,
  confirmPending, addManual, importStatement, companyView,
  addTrip, personalView, exportXlsx
};
