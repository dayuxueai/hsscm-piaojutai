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
function emptyWatch() {
  return { dirs: [], auto: false, ignored: [] };
}
function normalizeWatch(w) {
  const o = emptyWatch();
  if (w && typeof w === "object") {
    if (Array.isArray(w.dirs)) {
      o.dirs = w.dirs.filter((d) => typeof d === "string" && d.trim()).map((d) => d.trim()).slice(0, 20);
      o.dirs = Array.from(new Set(o.dirs));
    }
    o.auto = !!w.auto;
    if (Array.isArray(w.ignored)) o.ignored = w.ignored.filter((x) => typeof x === "string" && x).slice(-300);
  }
  return o;
}
function emptyStandard() {
  return { hotel_night: null, meal_day: null, updated_at: "" };
}
function normalizeStandard(s) {
  const o = emptyStandard();
  if (s && typeof s === "object") {
    if (typeof s.hotel_night === "number" && isFinite(s.hotel_night) && s.hotel_night > 0) o.hotel_night = Math.round(s.hotel_night);
    if (typeof s.meal_day === "number" && isFinite(s.meal_day) && s.meal_day > 0) o.meal_day = Math.round(s.meal_day);
    o.updated_at = String(s.updated_at || "");
  }
  return o;
}
function emptyState() {
  return {
    version: VERSION,
    updated_at: "",
    company: { latest: null, batches: [], txs: [], manuals: [], watch: emptyWatch() },
    personal: { trips: [], standard: emptyStandard(), reimb_log: [] }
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
  s.company.watch = normalizeWatch(c.watch);
  s.personal.trips = Array.isArray(p.trips) ? p.trips : [];
  s.personal.standard = normalizeStandard(p.standard);
  s.personal.reimb_log = Array.isArray(p.reimb_log) ? p.reimb_log.slice(0, 200) : [];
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

/* ------------------------------ 绑定网银导出目录（R44） ------------------------------ */
// 允许绑定浏览器下载目录 / 网银默认导出目录（可多目录）：只认名字里带「流水|明细|回单」的 xlsx / csv / txt（可导入）
// 与 pdf（回单，只能提示、不能当流水导入）。已导入过的（指纹在批次里）或已忽略的（指纹在 ignored 里）不再提示。
const WATCH_NAME_RE = /(流水|明细|回单)/;
const WATCH_IMPORT_EXTS = [".xlsx", ".csv", ".txt"];
const WATCH_MAX_BYTES = 40 * 1024 * 1024;

function scanWatchDirs(state, opts) {
  const o = opts || {};
  const w = normalizeWatch(state && state.company ? state.company.watch : null);
  const known = new Set(((state && state.company && state.company.batches) || []).map((b) => b.fingerprint));
  const ignored = new Set(w.ignored);
  const found = [], errors = [];
  const seen = new Set();
  for (const dir of w.dirs) {
    let names;
    try { names = fs.readdirSync(dir); }
    catch (e) { errors.push({ dir, message: "目录读不到（可能被移走或没有权限）" }); continue; }
    for (const name of names) {
      if (!WATCH_NAME_RE.test(name)) continue;
      const ext = path.extname(name).toLowerCase();
      const isPdf = ext === ".pdf";
      if (!isPdf && WATCH_IMPORT_EXTS.indexOf(ext) < 0) continue;
      const full = path.join(dir, name);
      let st;
      try { st = fs.statSync(full); } catch (e) { continue; }
      if (!st.isFile()) continue;
      if (seen.has(full)) continue;
      let fp;
      if (isPdf) {
        fp = "pdf:" + st.size + ":" + Math.round(st.mtimeMs || 0);
      } else {
        if (st.size > WATCH_MAX_BYTES) { errors.push({ dir, name, message: "超过 40MB，未读取（请按月拆分后再导）" }); continue; }
        try { fp = statementFingerprint(fs.readFileSync(full)); }
        catch (e) { errors.push({ dir, name, message: "文件读不了（可能正被别的程序占用）" }); continue; }
      }
      if (known.has(fp) || ignored.has(fp)) continue;
      seen.add(full);
      found.push({
        path: full, dir, name, ext, size: st.size,
        mtime: st.mtime ? st.mtime.toISOString() : "",
        fingerprint: fp, fp8: fp.slice(0, 8), importable: !isPdf
      });
    }
  }
  found.sort((a, b) => String(b.mtime).localeCompare(String(a.mtime)) || a.name.localeCompare(b.name));
  return { found, errors };
}

function watchAdd(state, dir) {
  const d = String(dir || "").trim();
  if (!d) return { ok: false, error: "没选到目录" };
  if (!path.isAbsolute(d)) return { ok: false, error: "请选择目录的完整路径" };
  try { if (!fs.statSync(d).isDirectory()) return { ok: false, error: "这不是一个文件夹" }; }
  catch (e) { return { ok: false, error: "目录不存在或读不到" }; }
  const w = normalizeWatch(state.company.watch);
  if (w.dirs.indexOf(d) < 0) {
    if (w.dirs.length >= 20) return { ok: false, error: "最多绑定 20 个目录" };
    w.dirs.push(d);
  }
  state.company.watch = w;
  return { ok: true, watch: w };
}
function watchRemove(state, dir) {
  const d = String(dir || "").trim();
  const w = normalizeWatch(state.company.watch);
  w.dirs = w.dirs.filter((x) => x !== d);
  state.company.watch = w;
  return { ok: true, watch: w };
}
function watchIgnore(state, fp) {
  const f = String(fp || "").trim();
  if (!f) return { ok: false, error: "缺少文件指纹" };
  const w = normalizeWatch(state.company.watch);
  if (w.ignored.indexOf(f) < 0) w.ignored.push(f);
  if (w.ignored.length > 300) w.ignored = w.ignored.slice(-300);
  state.company.watch = w;
  return { ok: true, watch: w };
}
function watchSetAuto(state, on) {
  const w = normalizeWatch(state.company.watch);
  w.auto = !!on;
  state.company.watch = w;
  return { ok: true, watch: w };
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

/** 金额不符的候选流水（R47）：方向相同、对方核心名对得上、日期在窗口内，但金额不同 → 进「差异待核」，不改数不转正 */
function varianceScore(tx, m) {
  if (tx.direction !== (m.kind === "unreceived" ? "in" : "out")) return -1;
  if (Number(tx.amount) === Number(m.amount)) return -1;
  const ns = nameMatch(tx.counterparty || tx.summary, m.counterparty);
  if (ns <= 0) return -1;
  const dExp = isDate(m.expected_date) ? Math.abs(calDays(tx.date, m.expected_date)) : 999;
  const dOcc = isDate(m.occurred_date) ? Math.abs(calDays(tx.date, m.occurred_date)) : 999;
  const window = Math.min(dExp, dOcc);
  if (window > 7) return -1;
  if (isDate(m.occurred_date) && calDays(m.occurred_date, tx.date) < -3) return -1;
  return ns * 100 - window;
}

function varianceOf(m, tx) {
  const diff = Number(m.amount) - Number(tx.amount);
  const absd = Math.abs(diff);
  const small = absd <= 100 || absd * 200 <= Number(m.amount); // |差额| ≤ ¥1 或 ≤ 0.5%
  const dirLabel = m.kind === "unreceived" ? (diff > 0 ? "少收" : "多收") : (diff > 0 ? "少付" : "多付");
  return {
    manual_id: m.id,
    kind: m.kind,
    kind_name: m.kind === "unreceived" ? "未收" : "待付",
    counterparty: m.counterparty,
    subject: m.subject || "",
    occurred_date: m.occurred_date || "",
    expected_date: m.expected_date || "",
    basis: m.basis || "",
    manual_amount: Number(m.amount) || 0,
    tx_key: tx.key,
    tx_date: tx.date,
    tx_amount: Number(tx.amount) || 0,
    tx_counterparty: tx.counterparty || "",
    tx_summary: tx.summary || "",
    tx_flow_no: tx.flow_no || "",
    tx_batch: tx.import_batch || "",
    diff,
    abs_diff: absd,
    direction: dirLabel,
    small,
    variance: m.variance && m.variance.saved_at ? m.variance : null
  };
}

/** 为一条手填记录找「金额不符」的候选流水；used 里的流水已被别的记录占用 */
function candidateVariance(state, m, used) {
  const txs = (state.company && state.company.txs) || [];
  let best = null, bestScore = -1;
  for (const tx of txs) {
    if (used && used.has(tx.key)) continue;
    const sc = varianceScore(tx, m);
    if (sc > bestScore) { bestScore = sc; best = tx; }
  }
  return best ? varianceOf(m, best) : null;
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

function companyView(state, tickets, today, watch) {
  const t = isDate(today) ? today : todayStr();
  const c = state.company || {};
  const latest = c.latest || null;
  const txs = c.txs || [];
  const manuals = c.manuals || [];
  const lag = statementLag(latest, t);
  const usedTx = new Set();
  const unimported = (watch && Array.isArray(watch.found)) ? watch.found : [];
  const watchErrors = (watch && Array.isArray(watch.errors)) ? watch.errors : [];
  const watchCfg = normalizeWatch(c.watch);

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

  // ④ 差异待核（R47）：手填与流水「方向+对方+日期窗口」对得上、但金额不符 → 不改数、不转正，走《往来差异说明单》
  const variances = [];
  for (const m of manuals) {
    if (m.status !== MANUAL_PENDING) continue;
    const v = candidateVariance(state, m, usedTx);
    if (v) variances.push(v);
  }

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
  if (unimported.length) {
    alerts.push({
      code: "R44", level: "yellow",
      text: "检测到 " + unimported.length + " 个未导入的新流水文件（" + unimported.slice(0, 3).map((f) => f.name).join("、") +
        (unimported.length > 3 ? " 等" : "") + "），仍按旧流水出报表 · 点「导入」或「忽略」"
    });
  }
  watchErrors.forEach((e) => {
    alerts.push({ code: "R44", level: "gray", text: "绑定的网银导出目录读不到：" + e.dir + "（" + e.message + "）" });
  });
  if (variances.length) {
    alerts.push({
      code: "R47", level: "yellow",
      text: variances.length + " 条手填与流水金额不符，进「差异待核」：不改数、不转正，填差异类型/原因后出《往来差异说明单》"
    });
  }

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
        confirmed_amount: sumAmount(confirmed),
        // v0.2.23：应付 / 应收 分开看时各用各的手填数
        payable_count: pPay.length, payable_amount: sumAmount(pPay),
        unreceived_count: pUnrecv.length, unreceived_amount: sumAmount(pUnrecv)
      },
      watch: { dirs: watchCfg.dirs.slice(), auto: watchCfg.auto },
      unimported: unimported.map((f) => ({
        path: f.path, name: f.name, ext: f.ext, size: f.size, mtime: f.mtime,
        fingerprint: f.fingerprint, fp8: f.fp8 || String(f.fingerprint || "").slice(0, 8), importable: !!f.importable
      })),
      watch_errors: watchErrors.map((e) => ({ dir: e.dir, message: e.message }))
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
    variances,
    unimported: unimported.slice(),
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

/* ------------------------------ 16.1 延迟报销：报销期间 + 未报池 ------------------------------ */
function tripOccMonth(tr) { return tr && isDate(tr.start_date) ? String(tr.start_date).slice(0, 7) : ""; }
function tripReimbursed(tr) { return !!(tr && tr.reimb && tr.reimb.no && tr.reimb.period); }
/** 月份差（b − a，单位：月） */
function monthGap(aMonth, bMonth) {
  if (!/^\d{4}-\d{2}$/.test(String(aMonth || "")) || !/^\d{4}-\d{2}$/.test(String(bMonth || ""))) return 0;
  return (Number(bMonth.slice(0, 4)) * 12 + Number(bMonth.slice(5, 7))) - (Number(aMonth.slice(0, 4)) * 12 + Number(aMonth.slice(5, 7)));
}
function addMonths(iso, n) {
  if (!isDate(iso)) return "";
  const y = Number(iso.slice(0, 4)), m = Number(iso.slice(5, 7)), d = Number(iso.slice(8, 10));
  const total = y * 12 + (m - 1) + n;
  const ny = Math.floor(total / 12), nm = total % 12 + 1;
  const last = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  return ny + "-" + String(nm).padStart(2, "0") + "-" + String(Math.min(d, last)).padStart(2, "0");
}
function normalizePeriod(v, today) {
  const s = String(v == null ? "" : v).trim();
  if (/^\d{4}-(0[1-9]|1[0-2])$/.test(s)) return s;
  if (!s) return (isDate(today) ? today : todayStr()).slice(0, 7);
  return "";
}
function personalBooked(tickets) {
  return (tickets || []).filter((x) => x && x.status === "booked" && x.space === "personal");
}
function tripTicketsOf(tr, booked) {
  return (booked || []).filter((tk) => {
    const d = (tk.fields || {}).invoice_date || "";
    return isDate(d) && calDays(tr.start_date, d) >= -1 && calDays(d, tr.end_date) >= -1;
  });
}
/** 台账用：已入账票据 → 报销期间 / 报销批次（按行程的报销登记反查；归属仍按发生月） */
function ticketReimbMap(state, tickets) {
  const map = {};
  const trips = (state && state.personal && state.personal.trips) || [];
  const booked = personalBooked(tickets);
  trips.forEach((tr) => {
    if (!tripReimbursed(tr)) return;
    tripTicketsOf(tr, booked).forEach((tk) => {
      if (map[tk.id]) return;
      map[tk.id] = {
        period: tr.reimb.period,
        batch: tr.reimb.batch || tr.reimb.no,
        reimb_no: tr.reimb.no,
        occur_month: tripOccMonth(tr)
      };
    });
  });
  return map;
}
/** 16.1 提交报销登记：检测历史未报 → needChoice（一起报 / 只报本次）；合并后同一报销单按发生月拆行归属，确认留痕 */
function submitTripReimb(state, payload, tickets, today) {
  const p = payload || {};
  const t = isDate(today) ? today : todayStr();
  const trips = (state.personal && state.personal.trips) || [];
  const tr = trips.find((x) => x.id === p.trip_id);
  if (!tr) return { ok: false, error: "找不到这段行程，请刷新后重试" };
  if (tripReimbursed(tr)) return { ok: false, error: "这段行程已经登记报销（单号 " + tr.reimb.no + "），要改先撤销报销登记" };
  const no = String(p.reimb_no || "").trim().slice(0, 40);
  if (!no) return { ok: false, error: "报销单号要填（同一张报销单合并历史未报时，合并的行程共用这个单号）" };
  const period = normalizePeriod(p.period, t);
  if (!period) return { ok: false, error: "报销期间要填 YYYY-MM，如 2027-01" };
  if (!tripOccMonth(tr)) return { ok: false, error: "这段行程缺出发日期，没法按发生月归属" };
  const history = trips.filter((x) => x.id !== tr.id && !tripReimbursed(x) && isDate(x.start_date) && calDays(tr.start_date, x.start_date) < 0);
  const choice = String(p.choice || "").trim();
  if (!choice) {
    if (history.length) {
      return {
        ok: false, needChoice: true,
        prompt: "检测到 " + history.length + " 笔历史未报，合并本次一起报？",
        history: history.map((x) => ({ trip_id: x.id, start_date: x.start_date, end_date: x.end_date, from_city: x.from_city, to_city: x.to_city, occur_month: tripOccMonth(x) })),
        trip_id: tr.id, reimb_no: no, period
      };
    }
  } else if (choice !== "merge" && choice !== "self") {
    return { ok: false, error: "合并历史未报只能选「一起报」或「只报本次」" };
  }
  const mergedList = choice === "merge" ? history : [];
  const now = new Date().toISOString();
  const mark = (x) => {
    x.reimb = {
      no, period, batch: no, occur_month: tripOccMonth(x),
      submitted_at: now,
      choice: history.length ? choice : "single",
      history_count: history.length,
      merged_count: mergedList.length
    };
  };
  mark(tr);
  mergedList.forEach(mark);
  const booked = personalBooked(tickets);
  const rows = [tr].concat(mergedList).map((x) => {
    const inTrip = tripTicketsOf(x, booked);
    return { month: tripOccMonth(x), trip_id: x.id, amount: inTrip.reduce((a, tk) => a + (Number((tk.fields || {}).amount_total) || 0), 0), ticket_count: inTrip.length };
  });
  const byMonth = new Map();
  rows.forEach((r) => {
    if (!byMonth.has(r.month)) byMonth.set(r.month, { month: r.month, trip_ids: [], count: 0, amount: 0, ticket_count: 0 });
    const o = byMonth.get(r.month);
    o.trip_ids.push(r.trip_id); o.count++; o.amount += r.amount; o.ticket_count += r.ticket_count;
  });
  const split = Array.from(byMonth.values()).sort((a, b) => (a.month < b.month ? -1 : a.month > b.month ? 1 : 0));
  if (!Array.isArray(state.personal.reimb_log)) state.personal.reimb_log = [];
  state.personal.reimb_log.unshift({
    at: now, action: "submit", trip_id: tr.id, reimb_no: no, period,
    choice: history.length ? choice : "single",
    history_ids: history.map((x) => x.id),
    merged_ids: mergedList.map((x) => x.id)
  });
  if (state.personal.reimb_log.length > 200) state.personal.reimb_log.length = 200;
  return { ok: true, reimb: tr.reimb, merged: mergedList.map((x) => x.id), history: history.map((x) => x.id), split, choice: history.length ? choice : "single" };
}
/** 撤销某段行程的报销登记（同一张报销单合并的行程一并撤销），也留痕 */
function undoTripReimb(state, payload, today) {
  const p = payload || {};
  const trips = (state.personal && state.personal.trips) || [];
  const tr = trips.find((x) => x.id === p.trip_id);
  if (!tr) return { ok: false, error: "找不到这段行程，请刷新后重试" };
  if (!tripReimbursed(tr)) return { ok: false, error: "这段行程还没登记报销，不用撤销" };
  const no = tr.reimb.no, period = tr.reimb.period;
  const cleared = trips.filter((x) => tripReimbursed(x) && x.reimb.no === no && x.reimb.period === period);
  cleared.forEach((x) => { delete x.reimb; });
  if (!Array.isArray(state.personal.reimb_log)) state.personal.reimb_log = [];
  state.personal.reimb_log.unshift({ at: new Date().toISOString(), action: "undo", trip_id: tr.id, reimb_no: no, period, cleared_ids: cleared.map((x) => x.id) });
  if (state.personal.reimb_log.length > 200) state.personal.reimb_log.length = 200;
  return { ok: true, cleared: cleared.map((x) => x.id), reimb_no: no, period };
}
/** 跨期提示（只针对还没报销的行程包）：T07 跨年凭证/汇算清缴、T08 超 12 个月进项不得抵扣 */
function crossPeriodOf(tr, today) {
  const out = [];
  const t = isDate(today) ? today : todayStr();
  if (tripReimbursed(tr)) return out;
  const occ = tripOccMonth(tr);
  if (occ && occ.slice(0, 4) < t.slice(0, 4)) {
    out.push({
      code: "T07", trip_id: tr.id, level: "yellow",
      text: "跨年凭证：" + tr.start_date + "（" + occ + "）的行程还没报销；汇算清缴（" + t.slice(0, 4) + "-05-31）前须取得凭证并报销，跨年费用逾期不能税前扣除"
    });
  }
  const cutoff = addMonths(t, -12);
  const dates = [tr.start_date, tr.end_date].concat((tr.tickets || []).map((x) => x.date)).filter(isDate).sort();
  if (dates.length && cutoff && dates[dates.length - 1] < cutoff) {
    out.push({
      code: "T08", trip_id: tr.id, level: "yellow",
      text: "超 12 个月进项不得抵扣：行程/票据日期 " + dates[dates.length - 1] + " 距 " + t + " 已超 12 个月，这张票不能再抵扣，尽快处理"
    });
  }
  return out;
}

/* ------------------------------ 16.3 差旅标准（简） ------------------------------ */
function travelStandard(state) {
  return normalizeStandard(state && state.personal && state.personal.standard);
}
function evalTripStandard(tr, inTrip, saved, std) {
  const hotelLimit = std.hotel_night, mealLimit = std.meal_day;
  if (hotelLimit == null && mealLimit == null) {
    return { configured: false, status: "none", over: false, items: [], hotel_limit: null, meal_day_limit: null, days: 0, meal_limit: 0, meal_actual: 0, reason: "", confirmed_at: "" };
  }
  const items = [];
  if (hotelLimit != null) {
    for (const tk of inTrip) {
      const f = tk.fields || {};
      const txt = (f.ticket_type || "") + " " + (f.seller_name || "") + " " + (f.purpose || "");
      if (!/住宿|酒店|宾馆|旅馆/.test(txt)) continue;
      const amt = Number(f.amount_total) || 0;
      if (amt > hotelLimit) items.push({ kind: "hotel", code: "S01", ticket_id: tk.id, seller: f.seller_name || "", date: f.invoice_date || "", amount: amt, limit: hotelLimit, over: amt - hotelLimit });
    }
  }
  const days = calDays(tr.start_date, tr.end_date) + 1;
  let mealActual = 0, mealLimitTotal = 0;
  if (mealLimit != null) {
    mealLimitTotal = days * mealLimit;
    for (const tk of inTrip) {
      const f = tk.fields || {};
      const txt = (f.ticket_type || "") + " " + (f.purpose || "");
      if (/餐|伙食|饭/.test(txt)) mealActual += Number(f.amount_total) || 0;
    }
    if (mealActual > mealLimitTotal) items.push({ kind: "meal", code: "S02", days, actual: mealActual, limit: mealLimitTotal, per_day: mealLimit, over: mealActual - mealLimitTotal });
  }
  const over = items.length > 0;
  const reason = saved && saved.reason ? saved.reason : "";
  const confirmedAt = saved && saved.confirmed_at ? saved.confirmed_at : "";
  return {
    configured: true, over,
    status: !over ? "ok" : (confirmedAt ? "confirmed" : "over"),
    items, hotel_limit: hotelLimit, meal_day_limit: mealLimit, days, meal_limit: mealLimitTotal, meal_actual: mealActual,
    reason, confirmed_at: confirmedAt
  };
}
function setTravelStandard(state, payload) {
  const p = payload || {};
  const read = (v, label) => {
    if (v === undefined || v === null) return { missing: true };
    const s = String(v).trim();
    if (!s) return { value: null };
    const c = parseCents(s);
    if (c === null) return { error: label + "填阿拉伯数字（元），如 400 或 400.00；不设就留空" };
    if (c < 0) return { error: label + "不能是负数" };
    if (c === 0) return { error: label + "要大于 0；不设就留空" };
    return { value: c };
  };
  const a = read(p.hotel_night, "住宿上限");
  if (a.error) return { ok: false, error: a.error };
  const b = read(p.meal_day, "伙食补助上限");
  if (b.error) return { ok: false, error: b.error };
  const cur = travelStandard(state);
  state.personal.standard = {
    hotel_night: a.missing ? cur.hotel_night : a.value,
    meal_day: b.missing ? cur.meal_day : b.value,
    updated_at: new Date().toISOString()
  };
  return { ok: true, standard: travelStandard(state) };
}
/** 超标必填理由 + 手工确认通过（不改票面、不改金额，只留确认痕迹） */
function saveTripStandard(state, payload, tickets, today) {
  const p = payload || {};
  const t = isDate(today) ? today : todayStr();
  const trips = (state.personal && state.personal.trips) || [];
  const tr = trips.find((x) => x.id === p.trip_id);
  if (!tr) return { ok: false, error: "找不到这段行程，请刷新后重试" };
  const pv = personalView(state, tickets || [], t);
  const tv = pv.trips.find((x) => x.id === tr.id);
  const s = tv && tv.standard;
  if (!s || !s.configured) return { ok: false, error: "还没设差旅标准（先填住宿上限 / 伙食补助上限，才会检查超标）" };
  if (!s.over) return { ok: false, error: "这段行程没有超标，不需要填超标理由" };
  const reason = String(p.reason || "").trim().slice(0, 200);
  if (!reason) return { ok: false, error: "超标必须填理由（必填），才能手工确认通过" };
  tr.standard = { reason, confirmed_at: new Date().toISOString() };
  return { ok: true, standard: { reason, confirmed_at: tr.standard.confirmed_at } };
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
  const booked = personalBooked(tickets);
  const stdCfg = travelStandard(state);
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
    const inTrip = tripTicketsOf(tr, booked);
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
    const face = inTrip.reduce((a, x) => a + (Number((x.fields || {}).amount_total) || 0), 0);
    const ticketList = inTrip.map((x) => {
      const f = x.fields || {};
      return { id: x.id, date: f.invoice_date || "", seller: f.seller_name || "", invoice_no: f.invoice_no || "", ticket_type: f.ticket_type || "", amount: Number(f.amount_total) || 0 };
    });
    return Object.assign({}, tr, {
      issues,
      level: issues.length ? "yellow" : "green",
      ticket_ids: inTrip.map((x) => x.id),
      tickets: ticketList,
      ticket_count: inTrip.length,
      amount: face,
      diff: tripDiffOf(tr, face),
      variance: tr.variance || null,
      occur_month: tripOccMonth(tr),
      reimbursed: tripReimbursed(tr),
      reimb: tripReimbursed(tr) ? tr.reimb : null,
      standard: evalTripStandard(tr, inTrip, tr.standard, stdCfg)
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

  /* 16.1 未报销池：每段还没登记报销的出差 = 一个「待报行程包」；跨月未报进池累积 */
  const curMonth = t.slice(0, 7);
  const poolItems = tripViews.filter((x) => !x.reimbursed).map((x) => {
    const occ = x.occur_month;
    const overdue = !!occ && occ < curMonth;
    return {
      trip_id: x.id, start_date: x.start_date, end_date: x.end_date, from_city: x.from_city, to_city: x.to_city,
      occur_month: occ, amount: x.amount, ticket_count: x.ticket_count,
      overdue, overdue_months: overdue ? monthGap(occ, curMonth) : 0,
      standard_over: !!(x.standard && x.standard.over)
    };
  });
  const poolMonthMap = new Map();
  poolItems.forEach((x) => {
    if (!poolMonthMap.has(x.occur_month)) poolMonthMap.set(x.occur_month, { month: x.occur_month, count: 0, amount: 0 });
    const o = poolMonthMap.get(x.occur_month);
    o.count++; o.amount += x.amount;
  });
  const pool = {
    count: poolItems.length,
    amount: poolItems.reduce((a, x) => a + x.amount, 0),
    overdue_count: poolItems.filter((x) => x.overdue).length,
    overdue_amount: poolItems.filter((x) => x.overdue).reduce((a, x) => a + x.amount, 0),
    items: poolItems,
    months: Array.from(poolMonthMap.values()).sort((a, b) => (a.month < b.month ? -1 : 1))
  };
  const crossPeriod = [];
  tripViews.filter((x) => !x.reimbursed).forEach((x) => { crossPeriodOf(x, t).forEach((c) => crossPeriod.push(c)); });
  /* 已登记报销的批次：同一张报销单按发生月拆行归属（不按报销日） */
  const batchMap = new Map();
  tripViews.filter((x) => x.reimb && x.reimb.no).forEach((x) => {
    const k = x.reimb.period + "|" + x.reimb.no;
    if (!batchMap.has(k)) batchMap.set(k, { reimb_no: x.reimb.no, period: x.reimb.period, trip_ids: [], months: [] });
    const b = batchMap.get(k);
    b.trip_ids.push(x.id);
    let mm = b.months.find((y) => y.month === x.occur_month);
    if (!mm) { mm = { month: x.occur_month, count: 0, amount: 0 }; b.months.push(mm); }
    mm.count++; mm.amount += x.amount;
  });
  const reimbBatches = Array.from(batchMap.values()).map((b) => Object.assign(b, { months: b.months.sort((a, c) => (a.month < c.month ? -1 : 1)) }));

  return {
    ok: true,
    space: "personal",
    today: t,
    hasStatement: false,
    trips: tripViews,
    tickets: ticketViews,
    pool,
    cross_period: crossPeriod,
    reimb_batches: reimbBatches,
    standard: stdCfg,
    counts: {
      trips: tripViews.length,
      ok: tripViews.filter((x) => x.level === "green").length,
      warn: tripViews.filter((x) => x.level !== "green").length,
      diff: tripViews.filter((x) => x.diff && x.diff.diff !== 0).length,
      diff_pending: tripViews.filter((x) => x.diff && x.diff.diff !== 0 && !(x.variance && x.variance.saved_at)).length,
      outside: ticketViews.filter((x) => x.issues.length).length,
      unconfirmed: pool.count,
      unconfirmed_amount: pool.amount,
      overdue: pool.overdue_count,
      cross_period: crossPeriod.length,
      std_over: tripViews.filter((x) => x.standard && x.standard.status === "over").length
    }
  };
}

/* ------------------------------ 差旅报销：实付登记 + 差异说明（16.2） ------------------------------ */
/** 票面合计 vs 实付：少打（少付给报销人）/ 多打（公司多付）；|差额| ≤ ¥1 或 ≤0.5% 记 small */
function tripDiffOf(trip, faceCents) {
  const paid = trip && trip.paid && typeof trip.paid.amount === "number" ? trip.paid.amount : null;
  if (paid === null) return null;
  const face = Number(faceCents) || 0;
  const diff = face - paid;
  const abs = Math.abs(diff);
  return {
    face_amount: face,
    paid_amount: paid,
    diff,
    abs_diff: abs,
    direction: diff > 0 ? "少打" : diff < 0 ? "多打" : "一致",
    small: isSmallDiff(diff, face),
    advice: diff > 0 ? "少打（少付给报销人）：补付 / 挂应付款" : diff < 0 ? "多打（公司多付）：挂其他应收 / 追回" : "票面与实付一致，无差异"
  };
}

/** 登记一段行程的实付（报销到账）信息；实付金额变了就把旧差异说明作废（差额已变） */
function setTripPaid(state, payload) {
  const p = payload || {};
  const trips = (state.personal && state.personal.trips) || [];
  const tr = trips.find((x) => x.id === p.trip_id);
  if (!tr) return { ok: false, error: "找不到这段行程，请刷新后重试" };
  const raw = p.amount_yuan === undefined || p.amount_yuan === null ? "" : String(p.amount_yuan).trim();
  if (!raw) return { ok: false, error: "实付金额要填（这次实际报销到账多少钱，元）" };
  const cents = parseCents(raw);
  if (cents === null) return { ok: false, error: "实付金额填阿拉伯数字（元），如 500 或 500.00" };
  if (cents < 0) return { ok: false, error: "实付金额不能是负数" };
  const prev = tr.paid && typeof tr.paid.amount === "number" ? tr.paid.amount : null;
  tr.paid = {
    amount: cents,
    reimb_no: String(p.reimb_no || "").trim().slice(0, 40),
    pay_flow_no: String(p.pay_flow_no || "").trim().slice(0, 60),
    receipt_ref: String(p.receipt_ref || "").trim().slice(0, 200),
    pay_date: normDate(p.pay_date) || "",
    paid_at: new Date().toISOString()
  };
  if (prev !== null && prev !== cents) delete tr.variance;
  return { ok: true, paid: tr.paid };
}

/** 登记差旅金额差异（类型/原因/依据单号）；不改票面、不改票据、不改实付金额 */
function saveTripVariance(state, payload, tickets) {
  const p = payload || {};
  const trips = (state.personal && state.personal.trips) || [];
  const tr = trips.find((x) => x.id === p.trip_id);
  if (!tr) return { ok: false, error: "找不到这段行程，请刷新后重试" };
  if (!tr.paid || typeof tr.paid.amount !== "number") return { ok: false, error: "先登记这段行程的实付金额（报销到账），再看有没有差异" };
  const type = String(p.type || "").trim();
  if (VARIANCE_TYPES.indexOf(type) < 0) return { ok: false, error: "差异类型要选：" + VARIANCE_TYPES.join(" / ") };
  const reason = String(p.reason || "").trim().slice(0, 200);
  if (!reason) return { ok: false, error: "差异原因要写一句（如 财务按整数抹零 / 少算了补贴）" };
  const pv = personalView(state, tickets || [], todayStr());
  const tv = pv.trips.find((x) => x.id === tr.id);
  const d = tv && tv.diff;
  if (!d) return { ok: false, error: "这段行程还没有实付登记，不能登记差异" };
  if (d.diff === 0) return { ok: false, error: "票面金额和实付一致，没有差额，不需要差异说明" };
  if (p.reimb_no !== undefined) tr.paid.reimb_no = String(p.reimb_no || "").trim().slice(0, 40);
  if (p.pay_flow_no !== undefined) tr.paid.pay_flow_no = String(p.pay_flow_no || "").trim().slice(0, 60);
  if (p.receipt_ref !== undefined) tr.paid.receipt_ref = String(p.receipt_ref || "").trim().slice(0, 200);
  const normal = (type === "取整" || type === "抹零") && d.small;
  tr.variance = {
    face_amount: d.face_amount, paid_amount: d.paid_amount, diff: d.diff, abs_diff: d.abs_diff,
    direction: d.direction, small: d.small, normal,
    type, reason, ref_no: String(p.ref_no || "").trim().slice(0, 60),
    saved_at: new Date().toISOString(), pdf_path: "", pdf_at: ""
  };
  return { ok: true, variance: tr.variance };
}

function buildTripVarianceRecord(state, tickets, tripId, meta) {
  const o = meta || {};
  const trips = (state.personal && state.personal.trips) || [];
  const tr = trips.find((x) => x.id === tripId);
  if (!tr) return { ok: false, error: "找不到这段行程" };
  if (!tr.variance || !tr.variance.saved_at) return { ok: false, error: "先选差异类型、填原因并保存，再出《差旅差异说明单》" };
  const v = tr.variance;
  const d = o.today && isDate(o.today) ? o.today : todayStr();
  const pv = personalView(state, tickets || [], d);
  const tv = pv.trips.find((x) => x.id === tr.id) || { tickets: [] };
  const month = isDate(tr.start_date) ? tr.start_date.slice(0, 7) : d.slice(0, 7);
  return {
    ok: true,
    record: {
      doc_no: "CL-" + d.replace(/-/g, "") + "-" + String(tr.id || "").slice(-4).toUpperCase(),
      generated_at: o.generatedAt || fmtDate(new Date().toISOString()),
      trip_id: tr.id,
      start_date: tr.start_date, end_date: tr.end_date,
      from_city: tr.from_city, to_city: tr.to_city,
      transport: tr.transport || "", purpose: tr.purpose || "",
      reimb_no: (tr.paid && tr.paid.reimb_no) || "",
      pay_flow_no: (tr.paid && tr.paid.pay_flow_no) || "",
      receipt_ref: (tr.paid && tr.paid.receipt_ref) || "",
      pay_date: (tr.paid && tr.paid.pay_date) || "",
      paid_at: (tr.paid && tr.paid.paid_at) || "",
      face_amount: v.face_amount, paid_amount: v.paid_amount, diff: v.diff, abs_diff: v.abs_diff,
      direction: v.direction, type: v.type, reason: v.reason, ref_no: v.ref_no || "", normal: !!v.normal,
      tickets: (tv.tickets || []).map((x) => ({ date: x.date, seller: x.seller, invoice_no: x.invoice_no, amount: x.amount })),
      month,
      fileName: "HS_差旅差异说明单_" + month + "_¥" + yuan(v.abs_diff) + ".pdf"
    }
  };
}

/** 《差旅报销差异说明单》A4 竖版 HTML（16.2 证据文件；主进程用隐藏窗口 printToPDF 落 PDF） */
function tripVarianceDocHtml(r) {
  const e = escHtml;
  const row = (k, v, raw) => "<tr><th>" + e(k) + "</th><td>" + (raw ? v : e(v)) + "</td></tr>";
  const tks = r.tickets || [];
  const tkRows = tks.length
    ? tks.map((x) => "<tr><td>" + e(x.date || "—") + "</td><td>" + e(x.seller || "—") + "</td><td>" + e(x.invoice_no || "—") + "</td><td style=\"text-align:right\">¥" + yuan(x.amount) + "</td></tr>").join("")
    : "<tr><td colspan=\"4\">（这段行程没有关联到已入账票据）</td></tr>";
  return "<!doctype html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\"><title>差旅报销差异说明单</title><style>" +
    "@page{size:A4 portrait;margin:0}html,body{margin:0;padding:0}" +
    "body{font-family:\"Microsoft YaHei\",\"微软雅黑\",sans-serif;color:#222;font-size:12.5px;line-height:1.7}" +
    ".page{width:210mm;min-height:297mm;box-sizing:border-box;padding:18mm 16mm}" +
    "h1{text-align:center;font-size:22px;letter-spacing:4px;margin:0 0 6px}" +
    ".sub{text-align:center;color:#666;font-size:11.5px;margin-bottom:14px}" +
    ".meta{display:flex;justify-content:space-between;font-size:11.5px;color:#444;margin-bottom:8px}" +
    "table{width:100%;border-collapse:collapse;margin-bottom:10px}" +
    "th,td{border:1px solid #9aa3ad;padding:6px 8px;text-align:left;vertical-align:top;font-size:12px}" +
    "th{width:26%;background:#f2f4f6;font-weight:600;color:#333}" +
    ".tk th{width:auto}" +
    ".diff{font-size:15px;font-weight:700}" +
    ".note{font-size:11px;color:#666;margin:6px 0 14px}" +
    ".sign{display:flex;gap:14mm;margin-top:20px}" +
    ".sign>div{flex:1;border-top:1px solid #9aa3ad;padding-top:6px;font-size:12px}" +
    ".sign i{display:inline-block;width:42mm;border-bottom:1px dotted #888;height:16px}" +
    ".foot{margin-top:16px;font-size:11px;color:#777;border-top:1px solid #ccc;padding-top:6px}" +
    "</style></head><body><div class=\"page\">" +
    "<h1>差旅报销差异说明单</h1>" +
    "<div class=\"sub\">票面金额（票据合计）与实付金额（报销到账）不符 · 差异登记与核实（不改票面、不改实付）</div>" +
    "<div class=\"meta\"><span>单据编号：" + e(r.doc_no) + "</span><span>生成时间：" + e(r.generated_at) + "</span></div>" +
    "<table>" +
    row("行程期间 / 城市", r.start_date + " ~ " + r.end_date + " · " + r.from_city + " → " + r.to_city) +
    row("交通 / 事由", (r.transport || "—") + " / " + (r.purpose || "—")) +
    row("报销单号", r.reimb_no || "—") +
    row("票面金额（票据合计）", "¥" + yuan(r.face_amount) + "（" + tks.length + " 张票）") +
    row("实付金额（报销到账）", "¥" + yuan(r.paid_amount) + (r.pay_date ? "（支付日 " + r.pay_date + "）" : (r.paid_at ? "（登记 " + fmtDate(r.paid_at) + "）" : ""))) +
    row("差额", "<span class=\"diff\">" + e(r.direction) + " ¥" + yuan(r.abs_diff) + "</span>（票面 − 实付 = " + e((r.diff < 0 ? "-" : "")) + yuan(Math.abs(r.diff)) + "）", true) +
    row("差异类型", r.type + (r.normal ? "（属正常差异：|差额| ≤ ¥1 或 ≤ 0.5%，且类型为取整/抹零）" : "")) +
    row("差异原因", r.reason) +
    row("依据单号", r.ref_no || "—") +
    row("支付流水号", r.pay_flow_no || "—") +
    row("回单截图引用", r.receipt_ref || "—") +
    "</table>" +
    "<div style=\"font-size:12px;font-weight:600;margin:10px 0 4px\">对应票据（" + tks.length + " 张）</div>" +
    "<table class=\"tk\"><tr><th>开票日期</th><th>销方</th><th>发票号</th><th style=\"text-align:right\">价税合计</th></tr>" + tkRows + "</table>" +
    "<div class=\"note\">说明：以上差异由「票搭子」按行程票据合计与登记的实付金额比对得出，系统未改动任何票面金额与已登记实付；" +
    "少打（少付给报销人）应补付 / 挂应付款，多打（公司多付）应挂其他应收 / 追回，确认与账务处理以财务审核、签字为准。</div>" +
    "<div class=\"sign\"><div>经办人签字：<i></i></div><div>财务确认：<i></i></div></div>" +
    "<div class=\"sign\" style=\"margin-top:14px\"><div>经办日期：<i></i></div><div>财务确认日期：<i></i></div></div>" +
    "<div class=\"foot\">本说明单由票搭子在本机生成，数据只存在这台电脑上 · 单据编号 " + e(r.doc_no) + "</div>" +
    "</div></body></html>";
}

/* ------------------------------ 差异待核与《往来差异说明单》（R47） ------------------------------ */
const VARIANCE_TYPES = ["取整", "抹零", "优惠", "少打", "多打", "其他"];

function isSmallDiff(diff, manualAmount) {
  const a = Math.abs(Number(diff) || 0);
  return a <= 100 || a * 200 <= (Number(manualAmount) || 0);
}

/** 登记差异类型/原因/依据单号（只写在这条手填记录上，不改金额、不改状态） */
function saveVariance(state, payload) {
  const p = payload || {};
  const manuals = (state.company && state.company.manuals) || [];
  const m = manuals.find((x) => x.id === p.manual_id);
  if (!m) return { ok: false, error: "找不到这条手填记录，请刷新后重试" };
  if (m.status !== MANUAL_PENDING) return { ok: false, error: "这条记录已由流水确认，不需要差异说明" };
  const type = String(p.type || "").trim();
  if (VARIANCE_TYPES.indexOf(type) < 0) return { ok: false, error: "差异类型要选：" + VARIANCE_TYPES.join(" / ") };
  const reason = String(p.reason || "").trim().slice(0, 200);
  if (!reason) return { ok: false, error: "差异原因要写一句（如 对方按整数抹零 / 银行扣了手续费）" };
  const txs = (state.company && state.company.txs) || [];
  const tx = txs.find((x) => x.key === String(p.tx_key || ""));
  if (!tx) return { ok: false, error: "对应的流水找不到了，请刷新后重试" };
  if (varianceScore(tx, m) < 0) return { ok: false, error: "这笔流水和这条手填的金额/方向/对方/日期对不上，不能作为差异依据" };
  const diff = Number(m.amount) - Number(tx.amount);
  const small = isSmallDiff(diff, m.amount);
  m.variance = {
    tx_key: tx.key, tx_date: tx.date, tx_amount: Number(tx.amount) || 0,
    tx_counterparty: tx.counterparty || tx.summary || "", tx_flow_no: tx.flow_no || "", tx_batch: tx.import_batch || "",
    manual_amount: Number(m.amount) || 0, diff, abs_diff: Math.abs(diff),
    direction: m.kind === "unreceived" ? (diff > 0 ? "少收" : "多收") : (diff > 0 ? "少付" : "多付"),
    small,
    type, reason, ref_no: String(p.ref_no || "").trim().slice(0, 60),
    normal: (type === "取整" || type === "抹零") && small,
    saved_at: new Date().toISOString(), pdf_path: "", pdf_at: ""
  };
  return { ok: true, variance: m.variance };
}

function buildVarianceRecord(state, manualId, meta) {
  const o = meta || {};
  const manuals = (state.company && state.company.manuals) || [];
  const m = manuals.find((x) => x.id === manualId);
  if (!m) return { ok: false, error: "找不到这条手填记录" };
  if (!m.variance || !m.variance.saved_at) return { ok: false, error: "先选差异类型、填原因并保存，再出《往来差异说明单》" };
  const v = m.variance;
  const d = o.today && isDate(o.today) ? o.today : todayStr();
  const month = isDate(v.tx_date) ? v.tx_date.slice(0, 7) : (isDate(m.occurred_date) ? m.occurred_date.slice(0, 7) : d.slice(0, 7));
  return {
    ok: true,
    record: {
      doc_no: "WY-" + d.replace(/-/g, "") + "-" + String(m.id || "").slice(-4).toUpperCase(),
      generated_at: o.generatedAt || fmtDate(new Date().toISOString()),
      manual_id: m.id,
      kind_name: m.kind === "unreceived" ? "未收（该收的钱）" : "待付（该付的钱）",
      counterparty: m.counterparty, subject: m.subject || "", basis: m.basis || "",
      occurred_date: m.occurred_date || "", expected_date: m.expected_date || "",
      manual_amount: v.manual_amount, tx_amount: v.tx_amount, diff: v.diff, abs_diff: v.abs_diff,
      direction: v.direction, type: v.type, reason: v.reason, ref_no: v.ref_no || "", normal: !!v.normal,
      tx_date: v.tx_date, tx_counterparty: v.tx_counterparty || "", tx_flow_no: v.tx_flow_no || "", tx_batch: v.tx_batch || "",
      manual_at: m.manual_at || "", manual_by: m.manual_by || "",
      month,
      fileName: "往来差异说明单_" + month + "_¥" + yuan(v.abs_diff) + ".pdf"
    }
  };
}

function escHtml(s) {
  return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** 《往来差异说明单》A4 竖版 HTML（主进程用隐藏窗口 printToPDF 落 PDF） */
function varianceDocHtml(r) {
  const e = escHtml;
  const row = (k, v, raw) => "<tr><th>" + e(k) + "</th><td>" + (raw ? v : e(v)) + "</td></tr>";
  return "<!doctype html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\"><title>往来差异说明单</title><style>" +
    "@page{size:A4 portrait;margin:0}html,body{margin:0;padding:0}" +
    "body{font-family:\"Microsoft YaHei\",\"微软雅黑\",sans-serif;color:#222;font-size:12.5px;line-height:1.7}" +
    ".page{width:210mm;min-height:297mm;box-sizing:border-box;padding:18mm 16mm}" +
    "h1{text-align:center;font-size:22px;letter-spacing:4px;margin:0 0 6px}" +
    ".sub{text-align:center;color:#666;font-size:11.5px;margin-bottom:14px}" +
    ".meta{display:flex;justify-content:space-between;font-size:11.5px;color:#444;margin-bottom:8px}" +
    "table{width:100%;border-collapse:collapse;margin-bottom:10px}" +
    "th,td{border:1px solid #9aa3ad;padding:6px 8px;text-align:left;vertical-align:top;font-size:12px}" +
    "th{width:26%;background:#f2f4f6;font-weight:600;color:#333}" +
    ".diff{font-size:15px;font-weight:700}" +
    ".note{font-size:11px;color:#666;margin:6px 0 14px}" +
    ".sign{display:flex;gap:14mm;margin-top:20px}" +
    ".sign>div{flex:1;border-top:1px solid #9aa3ad;padding-top:6px;font-size:12px}" +
    ".sign i{display:inline-block;min-width:62mm;border-bottom:1px dotted #888;height:16px}" +
    ".foot{margin-top:16px;font-size:11px;color:#777;border-top:1px solid #ccc;padding-top:6px}" +
    "</style></head><body><div class=\"page\">" +
    "<h1>往来差异说明单</h1>" +
    "<div class=\"sub\">未收 / 待付手填与银行流水金额不符 · 差异待核（不自动改数、不自动转正）</div>" +
    "<div class=\"meta\"><span>单据编号：" + e(r.doc_no) + "</span><span>生成时间：" + e(r.generated_at) + "</span></div>" +
    "<table>" +
    row("往来方向", r.kind_name) +
    row("对方名称", r.counterparty) +
    row("事由 / 科目", r.subject || "—") +
    row("手填金额（账面）", "¥" + yuan(r.manual_amount) + "（" + (r.manual_by || "本人手填") + " · " + fmtDate(r.manual_at) + "）") +
    row("流水金额（实收/实付）", "¥" + yuan(r.tx_amount) + "（流水日 " + r.tx_date + " · " + (r.tx_counterparty || "—") + " · 流水号 " + (r.tx_flow_no || "—") + "）") +
    row("差额", "<span class=\"diff\">" + e(r.direction) + " ¥" + yuan(r.abs_diff) + "</span>（手填 − 流水 = " + e((r.diff < 0 ? "-" : "")) + yuan(Math.abs(r.diff)) + "）", true) +
    row("差异类型", r.type + (r.normal ? "（属正常差异：|差额| ≤ ¥1 或 ≤ 0.5%，且类型为取整/抹零）" : "")) +
    row("差异原因", r.reason) +
    row("依据单号", r.ref_no || "—") +
    row("发生 / 预计收付日", (r.occurred_date || "—") + " / " + (r.expected_date || "—")) +
    row("手填依据", r.basis || "—") +
    "</table>" +
    "<div class=\"note\">说明：以上差异由「票搭子」按银行流水自动比对发现，系统未改动任何金额、未把这条手填记录改成「已确认」；" +
    "确认与账务处理以财务审核、签字为准。</div>" +
    "<div class=\"sign\"><div>经办人签字：<i></i></div><div>财务确认：<i></i></div></div>" +
    "<div class=\"sign\" style=\"margin-top:14px\"><div>经办日期：<i></i></div><div>财务确认日期：<i></i></div></div>" +
    "<div class=\"foot\">本说明单由票搭子在本机生成，数据只存在这台电脑上 · 单据编号 " + e(r.doc_no) + "</div>" +
    "</div></body></html>";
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
  if ((ev.unimported || []).length) {
    rows.push(["提醒", "R44", "", "", "检测到 " + ev.unimported.length + " 个未导入的新流水文件（" + ev.unimported.slice(0, 3).map((f) => f.name).join("、") + "），本表仍按旧流水出，先导入或忽略", "", ""]);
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
  if ((view.variances || []).length) {
    rows.push(["【差异待核 · 金额不符（R47：不改数、不转正）】", "", "", "", "", "", ""]);
    for (const v of view.variances) {
      const note = v.variance && v.variance.saved_at
        ? ("差异说明已登记：" + v.variance.type + " · " + v.variance.reason + (v.variance.ref_no ? " · 依据 " + v.variance.ref_no : ""))
        : "差异说明未登记（去对账页选类型/填原因并出《往来差异说明单》）";
      rows.push([v.kind_name + "差异", v.counterparty, "手填 ¥" + yuan(v.manual_amount) + " / 流水 ¥" + yuan(v.tx_amount),
        v.direction + " 差 ¥" + yuan(v.abs_diff), v.subject || "", v.tx_date || "",
        "流水号 " + (v.tx_flow_no || "—") + " · " + note]);
    }
  }
  rows.push(["三行小计", "已确认小计", yuan(t.confirmed || 0), "", "手填小计（待佐证 " + (t.pending_count || 0) + " 条）", "", "合计 " + yuan(t.grand || 0)]);
  if (lag.level === "red" || lag.level === "yellow") {
    rows.push(["页脚提醒", lag.text, "", "", "", "", ""]);
  }
  const buf = XLSX.buildXlsx({ sheetName: String(m.sheetName || "对账表").slice(0, 31), columns: cols, rows, freezeHeader: false });
  return { buffer: buf, title: (m.spaceName || "") + "对账表" };
}

module.exports = {
  VERSION, MANUAL_PENDING, MANUAL_CONFIRMED, VARIANCE_TYPES,
  isDate, calDays, addDays, workdaysBetween, todayStr, yuan, parseCents, normDate, nameMatch,
  emptyState, normalizeState, statePath, loadState, saveState,
  csvRows, detectMapping, parseStatementBuffer, statementFingerprint, statementLag, manualAlert,
  confirmPending, addManual, importStatement, companyView,
  scanWatchDirs, watchAdd, watchRemove, watchIgnore, watchSetAuto,
  varianceScore, candidateVariance, saveVariance, buildVarianceRecord, varianceDocHtml,
  addTrip, personalView,
  tripDiffOf, setTripPaid, saveTripVariance, buildTripVarianceRecord, tripVarianceDocHtml,
  tripOccMonth, tripReimbursed, submitTripReimb, undoTripReimb, ticketReimbMap, crossPeriodOf,
  travelStandard, setTravelStandard, saveTripStandard, monthGap, addMonths, normalizePeriod, evalTripStandard,
  exportXlsx
};
