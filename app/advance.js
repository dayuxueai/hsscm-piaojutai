"use strict";

/**
 * v0.2.23 垫付报销（一人公司 / 公账的单独板块）
 *
 * 设计稿 17.2「个人垫付」独立一级：老板垫付 / 员工垫付 / 备用金 / 核销 —— 钱是谁先替公司掏的，
 * 与账目用途「垫付资金」同源（其他应付款-报销人）。
 *
 * 三态：待报销(pending) → 已报待付(submitted，有报销单号) → 已付·核销(paid，登记打款日期/流水)。
 * 只存本机 userData/advance.json；金额一律以「分」存整数。
 */

const fs = require("fs");
const path = require("path");

const ADVANCE_VERSION = 1;
const KINDS = ["老板垫付", "员工垫付", "备用金"];
const ST = { PENDING: "pending", SUBMITTED: "submitted", PAID: "paid" };
const ST_NAME = { pending: "待报销", submitted: "已报待付", paid: "已付·核销" };

function advancePath(dir) {
  return path.join(dir, "advance.json");
}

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

function isDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(s || ""))) return false;
  const d = new Date(String(s) + "T00:00:00");
  if (isNaN(d.getTime())) return false;
  const p = (x) => String(x).padStart(2, "0");
  return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) === String(s);
}

function todayStr() {
  const d = new Date();
  const p = (x) => String(x).padStart(2, "0");
  return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate());
}

function yymm(dateStr) {
  const s = isDate(dateStr) ? dateStr : todayStr();
  return s.slice(2, 4) + s.slice(5, 7);
}

function loadAdvance(dir) {
  const file = advancePath(dir);
  if (!fs.existsSync(file)) return { ok: true, items: [] };
  let raw;
  try { raw = fs.readFileSync(file, "utf8"); } catch (e) {
    return { ok: false, error: "垫付数据读不出来：" + (e.message || e) };
  }
  let obj;
  try { obj = JSON.parse(raw); } catch (e) {
    return { ok: false, error: "垫付数据文件坏了（不是合法 JSON），没有改动它" };
  }
  if (!obj || !Array.isArray(obj.items)) return { ok: false, error: "垫付数据文件结构不对，没有改动它" };
  return { ok: true, items: obj.items, version: obj.version || ADVANCE_VERSION };
}

function saveAdvance(dir, items) {
  fs.mkdirSync(dir, { recursive: true });
  const file = advancePath(dir);
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify({ version: ADVANCE_VERSION, updated_at: new Date().toISOString(), items }, null, 2), "utf8");
  fs.renameSync(tmp, file);
  return { ok: true };
}

function nextSeq(items, prefix) {
  let max = 0;
  for (const it of items || []) {
    const id = String((it && it.id) || "");
    if (id.indexOf(prefix) === 0) {
      const n = parseInt(id.slice(prefix.length), 10);
      if (isFinite(n) && n > max) max = n;
    }
  }
  return max + 1;
}

function summarize(items) {
  const out = { total: 0, pending_count: 0, pending_amount: 0, submitted_count: 0, submitted_amount: 0, paid_count: 0, paid_amount: 0, unpaid_count: 0, unpaid_amount: 0, by_kind: {} };
  for (const it of items || []) {
    const amt = Number(it.amount) || 0;
    out.total++;
    if (it.status === ST.PAID) { out.paid_count++; out.paid_amount += amt; }
    else if (it.status === ST.SUBMITTED) { out.submitted_count++; out.submitted_amount += amt; }
    else { out.pending_count++; out.pending_amount += amt; }
    const k = it.kind || "老板垫付";
    if (!out.by_kind[k]) out.by_kind[k] = { count: 0, amount: 0 };
    out.by_kind[k].count++;
    out.by_kind[k].amount += amt;
  }
  out.unpaid_count = out.pending_count + out.submitted_count;
  out.unpaid_amount = out.pending_amount + out.submitted_amount;
  return out;
}

function rank(it) {
  return it.status === ST.PENDING ? 0 : it.status === ST.SUBMITTED ? 1 : 2;
}

function listAdvance(dir) {
  const r = loadAdvance(dir);
  if (!r.ok) return { ok: false, error: r.error, items: [], summary: summarize([]) };
  const items = r.items.slice().sort((a, b) => {
    const ra = rank(a), rb = rank(b);
    if (ra !== rb) return ra - rb;
    return String(b.occurred_date || "").localeCompare(String(a.occurred_date || "")) || String(b.id || "").localeCompare(String(a.id || ""));
  }).map((it) => Object.assign({}, it, { status_name: ST_NAME[it.status] || it.status }));
  return { ok: true, items, summary: summarize(items) };
}

function addAdvance(dir, payload, opts) {
  const r = loadAdvance(dir);
  if (!r.ok) return { ok: false, error: r.error };
  const p = payload || {};
  const items = r.items;
  const today = (opts && opts.today) || todayStr();

  const person = String(p.person == null ? "" : p.person).trim() || "老板";
  const kind = String(p.kind == null ? "" : p.kind).trim() || KINDS[0];
  if (KINDS.indexOf(kind) < 0) return { ok: false, error: "垫付类型只能是：" + KINDS.join(" / ") };
  const subject = String(p.subject == null ? "" : p.subject).trim();
  if (!subject) return { ok: false, error: "事由要填：这笔钱替公司办了什么（如 11 月德邦运费）" };
  if (subject.length > 80) return { ok: false, error: "事由最多 80 个字" };
  const amount = parseMoney(p.amount_yuan != null ? p.amount_yuan : p.amount);
  if (amount == null) return { ok: false, error: "金额要填" };
  if (!isFinite(amount)) return { ok: false, error: "金额格式不对（如 1280.00）" };
  if (!(amount > 0)) return { ok: false, error: "金额要大于 0" };
  const occ = String(p.occurred_date || "").trim() || today;
  if (!isDate(occ)) return { ok: false, error: "垫付日期格式不对（YYYY-MM-DD）" };
  const note = String(p.note == null ? "" : p.note).trim();
  if (note.length > 200) return { ok: false, error: "备注最多 200 个字" };

  const mm = yymm(occ);
  const seq = nextSeq(items, "DF-" + mm + "-");
  const item = {
    id: "DF-" + mm + "-" + String(seq).padStart(4, "0"),
    kind, person, subject, amount,
    occurred_date: occ,
    note,
    status: ST.PENDING,
    reimb_no: "",
    submitted_at: "",
    paid_date: "",
    paid_flow: "",
    paid_at: "",
    created_at: new Date().toISOString()
  };
  items.push(item);
  const sv = saveAdvance(dir, items);
  if (!sv.ok) return sv;
  return { ok: true, item: Object.assign({}, item, { status_name: ST_NAME[item.status] }), summary: summarize(items) };
}

function submitAdvance(dir, payload, opts) {
  const r = loadAdvance(dir);
  if (!r.ok) return { ok: false, error: r.error };
  const p = payload || {};
  const items = r.items;
  const it = items.find((x) => x.id === p.id);
  if (!it) return { ok: false, error: "找不到这笔垫付（可能已删除）" };
  if (it.status === ST.PAID) return { ok: false, error: "这笔垫付已登记已付（核销），不用再提交" };
  if (it.status === ST.SUBMITTED) return { ok: false, error: "这笔垫付已经提交过报销了（报销单号 " + (it.reimb_no || "—") + "）" };
  const today = (opts && opts.today) || todayStr();
  const mm = yymm(it.occurred_date) || yymm(today);
  let no = String(p.reimb_no == null ? "" : p.reimb_no).trim();
  if (!no) no = "BX-" + mm + "-" + String(nextSeq(items.map((x) => ({ id: x.reimb_no || "" })), "BX-" + mm + "-")).padStart(4, "0");
  if (no.length > 40) return { ok: false, error: "报销单号最多 40 个字" };
  it.status = ST.SUBMITTED;
  it.reimb_no = no;
  it.submitted_at = new Date().toISOString();
  it.submitted_on = today;
  const sv = saveAdvance(dir, items);
  if (!sv.ok) return sv;
  return { ok: true, item: Object.assign({}, it, { status_name: ST_NAME[it.status] }), summary: summarize(items) };
}

function payAdvance(dir, payload, opts) {
  const r = loadAdvance(dir);
  if (!r.ok) return { ok: false, error: r.error };
  const p = payload || {};
  const items = r.items;
  const it = items.find((x) => x.id === p.id);
  if (!it) return { ok: false, error: "找不到这笔垫付（可能已删除）" };
  if (it.status === ST.PAID) return { ok: false, error: "这笔垫付已经登记已付了（" + (it.paid_date || "—") + "）" };
  if (it.status === ST.PENDING) return { ok: false, error: "先提交报销（有报销单号），再登记已付" };
  const today = (opts && opts.today) || todayStr();
  const pd = String(p.paid_date || "").trim() || today;
  if (!isDate(pd)) return { ok: false, error: "打款日期格式不对（YYYY-MM-DD）" };
  const flow = String(p.paid_flow == null ? "" : p.paid_flow).trim();
  if (flow.length > 80) return { ok: false, error: "打款流水号最多 80 个字" };
  it.status = ST.PAID;
  it.paid_date = pd;
  it.paid_flow = flow;
  it.paid_at = new Date().toISOString();
  const sv = saveAdvance(dir, items);
  if (!sv.ok) return sv;
  return { ok: true, item: Object.assign({}, it, { status_name: ST_NAME[it.status] }), summary: summarize(items) };
}

function removeAdvance(dir, payload) {
  const r = loadAdvance(dir);
  if (!r.ok) return { ok: false, error: r.error };
  const p = payload || {};
  const items = r.items;
  const idx = items.findIndex((x) => x.id === p.id);
  if (idx < 0) return { ok: false, error: "找不到这笔垫付（可能已删除）" };
  const it = items[idx];
  if (it.status === ST.SUBMITTED) return { ok: false, error: "已经提交报销的垫付不能删（等登记已付，或保留着）" };
  if (it.status === ST.PAID) return { ok: false, error: "已付（核销）的垫付不能删，留着对账" };
  items.splice(idx, 1);
  const sv = saveAdvance(dir, items);
  if (!sv.ok) return sv;
  return { ok: true, removed: p.id, summary: summarize(items) };
}

module.exports = {
  ADVANCE_VERSION, KINDS, ST, ST_NAME,
  parseMoney, isDate, todayStr,
  loadAdvance, saveAdvance, listAdvance, summarize,
  addAdvance, submitAdvance, payAdvance, removeAdvance
};
