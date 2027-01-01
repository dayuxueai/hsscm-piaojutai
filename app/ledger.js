"use strict";

/**
 * v0.2 账本：已入账票据的台账（唯一真相源 = 票据箱里 status=booked 的票 + 人工决定留痕）。
 *
 * 口径（设计稿第四、六章）：
 *   - 一行一票；批次 = 归发生月（开票日期 YYYY-MM，缺日期归「未定」）；
 *   - 序号与明细表同一套：同一「空间 + 批次」按（开票日期, 入账时间, id）排序编号 ①..⑳ / ㉑..㉟ / (n)；打印拼版不印序号/备注；
 *   - 两空间互不混：台账一次只看一个空间（个人报销 / 一人公司），不做「两空间合计」；
 *   - 金额一律以「分」存，展示/导出再转元；
 *   - 导出《费用明细表》xlsx：一行一票，含税额、不含税、用途、备注、入账方式（绿自动 / 黄确认留痕）、原件。
 */

const PB = require("./print_butler");
const XLSX = require("./xlsx");

const STATUS_BOOKED = "booked";

function spaceName(key) {
  if (key === "personal") return "个人报销";
  if (key === "company") return "一人公司";
  return key || "";
}

function yuan(cents) {
  const n = Number(cents) || 0;
  return Math.round(n) / 100;
}

/** 把已入账票据整理成台账行（保持与拼版相同的批次内序号）；reimbMap = { 票据ID: {period,batch,reimb_no} } 来自行程报销登记（16.1） */
function allRows(tickets, reimbMap) {
  const rm = reimbMap || {};
  const booked = (tickets || []).filter((t) => t && t.status === STATUS_BOOKED);
  // 按空间 + 批次分组（复用 print_butler.selectBatch 的排序，保证序号一致）
  const groups = new Map();
  for (const t of booked) {
    const space = t.space || "未知";
    const month = PB.batchOf(t);
    const key = space + "|" + month;
    if (!groups.has(key)) groups.set(key, { space, month });
  }
  const rows = [];
  for (const g of groups.values()) {
    const list = PB.selectBatch(booked, g.space, g.month);
    list.forEach((t, i) => {
      const f = t.fields || {};
      const seqNo = i + 1;
      const isOverride = !!t.override;
      rows.push({
        id: t.id,
        seqNo,
        seq: PB.seqLabel(seqNo),
        space: g.space,
        spaceName: spaceName(g.space),
        batch: g.month,
        invoice_date: f.invoice_date || "",
        ticket_type: f.ticket_type || "",
        invoice_no: f.invoice_no || "",
        seller_name: f.seller_name || "",
        seller_tax: f.seller_tax || "",
        buyer_name: f.buyer_name || "",
        buyer_tax: f.buyer_tax || "",
        item: f.item || "",
        tax_rate: f.tax_rate || "",
        amount_net: f.amount_net == null ? null : f.amount_net,
        tax: f.tax == null ? null : f.tax,
        amount_total: f.amount_total == null ? 0 : f.amount_total,
        purpose: f.purpose || "",
        note: f.note || "",
        invoice_status: f.status || "",
        book_mode: isOverride ? "黄·确认入账" : "绿·自动入账",
        override_rules: isOverride && t.override ? (t.override.rules || []).join("、") : "",
        override_note: isOverride && t.override ? (t.override.note || "") : "",
        booked_at: t.booked_at || "",
        has_file: !!(t.file && t.file.sha256),
        file_name: (t.file && t.file.name) || "",
        reimb_period: (rm[t.id] && rm[t.id].period) || "",
        reimb_batch: (rm[t.id] && rm[t.id].batch) || "",
        reimb_no: (rm[t.id] && rm[t.id].reimb_no) || ""
      });
    });
  }
  // 空间顺序：个人报销 → 一人公司 → 其他；同空间内批次新→旧，序号升序
  const order = { personal: 0, company: 1 };
  rows.sort((a, b) => {
    const oa = order[a.space] == null ? 9 : order[a.space];
    const ob = order[b.space] == null ? 9 : order[b.space];
    if (oa !== ob) return oa - ob;
    if (a.batch !== b.batch) return a.batch < b.batch ? 1 : -1;
    return a.seqNo - b.seqNo;
  });
  return rows;
}

function summarize(rows) {
  const s = { count: rows.length, total: 0, net: 0, tax: 0, netMissing: 0, taxMissing: 0, override: 0, noFile: 0, byPurpose: [], byMonth: [] };
  const pm = new Map(), mm = new Map();
  for (const r of rows) {
    s.total += Number(r.amount_total) || 0;
    if (r.amount_net == null) s.netMissing++; else s.net += Number(r.amount_net) || 0;
    if (r.tax == null) s.taxMissing++; else s.tax += Number(r.tax) || 0;
    if (r.book_mode.indexOf("黄") === 0) s.override++;
    if (!r.has_file) s.noFile++;
    const pk = r.purpose || "未填用途";
    if (!pm.has(pk)) pm.set(pk, { purpose: pk, count: 0, amount: 0 });
    const p = pm.get(pk); p.count++; p.amount += Number(r.amount_total) || 0;
    if (!mm.has(r.batch)) mm.set(r.batch, { month: r.batch, count: 0, amount: 0 });
    const m = mm.get(r.batch); m.count++; m.amount += Number(r.amount_total) || 0;
  }
  s.byPurpose = Array.from(pm.values()).sort((a, b) => b.amount - a.amount || a.purpose.localeCompare(b.purpose));
  s.byMonth = Array.from(mm.values()).sort((a, b) => (a.month < b.month ? 1 : a.month > b.month ? -1 : 0));
  return s;
}

/**
 * 取台账。filter: { space: "personal"|"company"|"all", month: "2026-12"|""|"all" }
 * reimbMap: 可选，票据ID → { period, batch, reimb_no }（行程报销登记，16.1）
 * 返回 { ok, rows, summary, months:[{month,count,amount}], spaces:[{space,spaceName,count,amount}] }
 */
function list(tickets, filter, reimbMap) {
  const f = filter || {};
  const all = allRows(tickets, reimbMap);
  const space = f.space && f.space !== "all" ? f.space : "all";
  const month = f.month && f.month !== "all" ? f.month : "all";

  const spacesMap = new Map();
  for (const r of all) {
    if (!spacesMap.has(r.space)) spacesMap.set(r.space, { space: r.space, spaceName: r.spaceName, count: 0, amount: 0 });
    const sp = spacesMap.get(r.space); sp.count++; sp.amount += Number(r.amount_total) || 0;
  }
  const spaces = Array.from(spacesMap.values());

  let rows = all.filter((r) => (space === "all" || r.space === space));
  // 月份下拉：随当前空间走
  const mMap = new Map();
  for (const r of rows) {
    if (!mMap.has(r.batch)) mMap.set(r.batch, { month: r.batch, count: 0, amount: 0 });
    const m = mMap.get(r.batch); m.count++; m.amount += Number(r.amount_total) || 0;
  }
  const months = Array.from(mMap.values()).sort((a, b) => (a.month < b.month ? 1 : a.month > b.month ? -1 : 0));
  if (month !== "all") rows = rows.filter((r) => r.batch === month);

  return { ok: true, rows, summary: summarize(rows), months, spaces, filter: { space, month } };
}

/** 费用明细表列定义（导出 xlsx 用；顺序即列序） */
const EXPORT_COLS = [
  { key: "seq", header: "序号", width: 7 },
  { key: "batch", header: "批次(发生月)", width: 11 },
  { key: "invoice_date", header: "开票日期", width: 12 },
  { key: "ticket_type", header: "票种", width: 11 },
  { key: "invoice_no", header: "发票号码", width: 24 },
  { key: "seller_name", header: "销方名称", width: 28 },
  { key: "buyer_name", header: "购方名称", width: 28 },
  { key: "amount_net", header: "不含税金额", width: 13, type: "money", cents: true },
  { key: "tax", header: "税额", width: 11, type: "money", cents: true },
  { key: "amount_total", header: "价税合计", width: 13, type: "money", cents: true },
  { key: "tax_rate", header: "税率", width: 8 },
  { key: "purpose", header: "用途", width: 14 },
  { key: "note", header: "备注", width: 34 },
  { key: "item", header: "项目(税目)", width: 14 },
  { key: "invoice_status", header: "票面状态", width: 9 },
  { key: "book_mode", header: "入账方式", width: 13 },
  { key: "override_rules", header: "确认时命中规则", width: 13 },
  { key: "override_note", header: "人工确认原因", width: 24 },
  { key: "booked_at", header: "入账时间", width: 18 },
  { key: "has_file", header: "原件", width: 14 },
  { key: "reimb_period", header: "报销期间", width: 11 },
  { key: "reimb_batch", header: "报销批次", width: 16 },
  { key: "id", header: "票据ID", width: 16 }
];

function bookTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return String(iso);
  const p = (n) => String(n).padStart(2, "0");
  return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + " " + p(d.getHours()) + ":" + p(d.getMinutes());
}

function exportRows(rows) {
  return (rows || []).map((r) => EXPORT_COLS.map((c) => {
    if (c.key === "has_file") return r.has_file ? ("有：" + r.file_name) : "没有原件";
    if (c.key === "booked_at") return bookTime(r.booked_at);
    if (c.cents) return r[c.key] == null ? "" : yuan(r[c.key]);
    return r[c.key] == null ? "" : r[c.key];
  }));
}

/**
 * 导出《费用明细表》xlsx。
 * meta: { spaceName, monthLabel, entityName, generatedAt }
 * 返回 Buffer
 */
function toXlsx(rows, meta) {
  const m = meta || {};
  const title = (m.spaceName || "") + (m.monthLabel && m.monthLabel !== "全部" ? " · " + m.monthLabel : "");
  const sheetName = (m.spaceName || "明细") + "明细";
  const buf = XLSX.buildXlsx({
    sheetName,
    columns: EXPORT_COLS.map((c) => ({ header: c.header, width: c.width, type: c.type === "money" ? "money" : undefined })),
    rows: exportRows(rows)
  });
  return { buffer: buf, title, fileName: "费用明细表_" + (m.spaceName || "全部") + "_" + (m.monthLabel || "全部") + ".xlsx" };
}

module.exports = { spaceName, yuan, allRows, summarize, list, EXPORT_COLS, exportRows, toXlsx, bookTime };
