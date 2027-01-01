"use strict";

/**
 * v0.2 报表：月度汇总 + 费用分类占比（整页只 1 个图）。
 *
 * 口径（设计稿 12.2、12.4、第十九、二十一章）：
 *   - 两个空间完全分开：一次只看「个人报销」或「一人公司」，不做两空间合计；
 *   - 数字来源唯一：票据箱里 status=booked 的已入账票据（与账本、拼版同源）；
 *   - 批次 = 归发生月（与账本、拼版一致），可筛「全部」或某个批次；
 *   - 一人公司：报表顶部必须有「流水佐证条」+ 三级提醒；未收/待付分「已由流水确认 / 手工填报·待佐证」两列，不混成一个数；
 *   - 个人报销：没有银行流水、不显示佐证条；按「批次（报销单）/ 行程 / 票据」汇总；
 *   - 滞后黄/红时数字标「未更新」（stale = true），导出件页眉也带出来；
 *   - 占比按金额算，保留 1 位小数；金额内部一律「分」，展示/导出转元。
 */

const ledger = require("./ledger");
const reconcile = require("./reconcile");
const XLSX = require("./xlsx");

function shareOf(amount, total) {
  const t = Number(total) || 0;
  if (!t) return 0;
  return Math.round((Number(amount) || 0) * 1000 / t) / 10;
}

function monthAsc(a, b) {
  if (a.month === "未定") return 1;
  if (b.month === "未定") return -1;
  return a.month < b.month ? -1 : a.month > b.month ? 1 : 0;
}

/**
 * 生成报表数据。
 * tickets: 票据箱全部票据（带 status/space/fields）
 * recState: 对账状态（reconcile.loadState 的 state；可为空）
 * opts: { space: "personal"|"company", month: "all"|"YYYY-MM", today: "YYYY-MM-DD" }
 */
function build(tickets, recState, opts) {
  const o = opts || {};
  const space = o.space === "company" ? "company" : "personal";
  const month = o.month && o.month !== "all" ? String(o.month) : "all";
  const today = o.today || reconcile.todayStr();
  const state = recState || reconcile.emptyState();

  const allRows = ledger.allRows(tickets).filter((r) => r.space === space);

  // 月份下拉（随空间走，新→旧）
  const monthMap = new Map();
  for (const r of allRows) {
    if (!monthMap.has(r.batch)) monthMap.set(r.batch, { month: r.batch, count: 0, amount: 0 });
    const m = monthMap.get(r.batch);
    m.count++;
    m.amount += Number(r.amount_total) || 0;
  }
  const months = Array.from(monthMap.values()).sort((a, b) => {
    if (a.month === "未定") return 1;
    if (b.month === "未定") return -1;
    return a.month < b.month ? 1 : a.month > b.month ? -1 : 0;
  });

  const rows = month === "all" ? allRows : allRows.filter((r) => r.batch === month);
  const s = ledger.summarize(rows);
  const total = s.total;

  // 月度汇总（升序，报表读起来是 1 月 → 12 月；「未定」放最后）
  const mm = new Map();
  for (const r of rows) {
    if (!mm.has(r.batch)) mm.set(r.batch, { month: r.batch, count: 0, total: 0, net: 0, tax: 0 });
    const m = mm.get(r.batch);
    m.count++;
    m.total += Number(r.amount_total) || 0;
    m.net += Number(r.amount_net) || 0;
    m.tax += Number(r.tax) || 0;
  }
  const byMonth = Array.from(mm.values()).sort(monthAsc).map((m) => Object.assign(m, { share: shareOf(m.total, total) }));

  // 费用分类（用途 = 科目）
  const byPurpose = (s.byPurpose || []).map((p) => ({
    purpose: p.purpose, count: p.count, amount: p.amount, share: shareOf(p.amount, total)
  }));

  // 按票种
  const tm = new Map();
  for (const r of rows) {
    const k = r.ticket_type || "未填票种";
    if (!tm.has(k)) tm.set(k, { type: k, count: 0, amount: 0 });
    const t = tm.get(k);
    t.count++;
    t.amount += Number(r.amount_total) || 0;
  }
  const byType = Array.from(tm.values()).sort((a, b) => b.amount - a.amount || a.type.localeCompare(b.type))
    .map((t) => Object.assign(t, { share: shareOf(t.amount, total) }));

  // 主要销方（前 8）
  const sm = new Map();
  for (const r of rows) {
    const k = r.seller_name || "未填销方";
    if (!sm.has(k)) sm.set(k, { seller: k, count: 0, amount: 0 });
    const t = sm.get(k);
    t.count++;
    t.amount += Number(r.amount_total) || 0;
  }
  const topSellers = Array.from(sm.values()).sort((a, b) => b.amount - a.amount || a.seller.localeCompare(b.seller))
    .slice(0, 8).map((t) => Object.assign(t, { share: shareOf(t.amount, total) }));

  const data = {
    ok: true,
    space,
    spaceName: ledger.spaceName(space),
    today,
    filter: { month },
    months,
    summary: {
      count: s.count,
      total: total,
      net: s.net,
      tax: s.tax,
      netMissing: s.netMissing,
      taxMissing: s.taxMissing,
      override: s.override,
      noFile: s.noFile,
      avg: s.count ? Math.round(total / s.count) : 0
    },
    byMonth,
    byPurpose,
    byType,
    topSellers,
    company: null,
    personal: null
  };

  if (space === "company") {
    const cv = reconcile.companyView(state, tickets, today, o.watch);
    data.company = {
      evidence: {
        latest: cv.evidence.latest,
        lag: cv.evidence.lag,
        canExport: cv.evidence.canExport,
        fingerprint8: cv.evidence.fingerprint8,
        coverage: cv.evidence.coverage,
        manual: cv.evidence.manual
      },
      alerts: cv.alerts || [],
      totals: cv.totals,
      paidCount: (cv.paidTickets || []).length,
      unpaidCount: (cv.unpaidTickets || []).length,
      missingTxCount: (cv.missingTicketTxs || []).length,
      stale: cv.evidence.lag.level === "yellow" || cv.evidence.lag.level === "red",
      unimported: (cv.unimported || []).length,
      unimportedNames: (cv.unimported || []).map((f) => f.name),
      watch: cv.evidence.watch || { dirs: [], auto: false }
    };
  } else {
    const pv = reconcile.personalView(state, tickets, today);
    data.personal = {
      counts: pv.counts,
      outsideCount: pv.counts.outside,
      pool: pv.pool,
      crossPeriod: pv.cross_period || [],
      standard: pv.standard || { hotel_night: null, meal_day: null },
      trips: (pv.trips || []).map((t) => ({
        id: t.id,
        start_date: t.start_date,
        end_date: t.end_date,
        from_city: t.from_city,
        to_city: t.to_city,
        transport: t.transport || "",
        purpose: t.purpose || "",
        ticket_count: t.ticket_count,
        amount: t.amount,
        level: t.level,
        occur_month: t.occur_month || "",
        reimbursed: !!t.reimbursed,
        reimb_no: t.reimb ? t.reimb.no : "",
        reimb_period: t.reimb ? t.reimb.period : "",
        standard_status: t.standard ? t.standard.status : "none",
        issues: (t.issues || []).map((i) => ({ code: i.code, text: i.text }))
      }))
    };
  }
  return data;
}

/* ------------------------------ 导出《月度报表》xlsx ------------------------------ */

function timeText(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return String(iso);
  const p = (n) => String(n).padStart(2, "0");
  return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + " " + p(d.getHours()) + ":" + p(d.getMinutes());
}

function emptyRow() { return ["", "", "", "", ""]; }
function secRow(text) { return [{ v: text, bold: true }, "", "", "", ""]; }

/**
 * 导出报表 xlsx（单表：按段落纵向排布，Excel / WPS 直接看）。
 * meta: { generatedAt: "2027-01-01 13:20" }
 */
function toXlsx(data, meta) {
  const m = meta || {};
  const monthLabel = data.filter.month === "all" ? "全部批次" : data.filter.month;
  const cols = [
    { header: "项目", width: 30 },
    { header: "张数/笔数", width: 12 },
    { header: "金额(元)", width: 16, type: "money" },
    { header: "占比", width: 10 },
    { header: "说明", width: 50 }
  ];
  const rows = [];
  const s = data.summary;

  rows.push([{ v: "票搭子 · " + data.spaceName + " 报表 · " + monthLabel, bold: true }, "", "", "", ""]);
  rows.push(["生成时间", "", "", "", m.generatedAt || ""]);
  rows.push(emptyRow());

  rows.push(secRow("一、总览"));
  rows.push(["已入账票据", s.count, ledger.yuan(s.total), "100%",
    "不含税 ¥" + ledger.yuan(s.net) + " · 税额 ¥" + ledger.yuan(s.tax) +
    (s.override ? "；黄票确认入账 " + s.override + " 张" : "") +
    (s.noFile ? "；缺原件 " + s.noFile + " 张" : "") +
    (Math.max(s.netMissing, s.taxMissing) ? "；有 " + Math.max(s.netMissing, s.taxMissing) + " 张未填不含税/税额" : "")]);
  if (data.company && data.company.stale) {
    rows.push(["注意", "", "", "", "流水已滞后（" + data.company.evidence.lag.label + "）：未收/待付数字仅供参考，请先更新流水"]);
  }
  if (data.company && data.company.unimported) {
    rows.push(["角标", "", "", "", "有 " + data.company.unimported + " 个未导入的新流水文件（R44）：本次报表仍按旧流水（截至 " +
      ((data.company.evidence.latest && data.company.evidence.latest.latest_trade_date) || "—") + "）生成，先把新流水导进来"]);
  }
  rows.push(emptyRow());

  rows.push(secRow("二、月度汇总"));
  rows.push(["月份", "张数", "价税合计", "占比", "不含税 / 税额"]);
  (data.byMonth || []).forEach((x) => {
    rows.push([x.month === "未定" ? "未定（开票日期没填）" : x.month, x.count, ledger.yuan(x.total), x.share + "%",
      "不含税 ¥" + ledger.yuan(x.net) + " / 税额 ¥" + ledger.yuan(x.tax)]);
  });
  rows.push([{ v: "合计", bold: true }, s.count, ledger.yuan(s.total), "100%",
    "不含税 ¥" + ledger.yuan(s.net) + " / 税额 ¥" + ledger.yuan(s.tax)]);
  rows.push(emptyRow());

  rows.push(secRow("三、费用分类（用途 = 科目）"));
  rows.push(["用途（科目）", "张数", "金额", "占比", "备注"]);
  (data.byPurpose || []).forEach((p) => {
    rows.push([p.purpose, p.count, ledger.yuan(p.amount), p.share + "%", ""]);
  });
  if (!(data.byPurpose || []).length) rows.push(["（暂无）", 0, "", "", ""]);
  rows.push(emptyRow());

  rows.push(secRow("四、按票种"));
  (data.byType || []).forEach((t) => {
    rows.push([t.type, t.count, ledger.yuan(t.amount), t.share + "%", ""]);
  });
  if (!(data.byType || []).length) rows.push(["（暂无）", 0, "", "", ""]);
  rows.push(emptyRow());

  rows.push(secRow("五、主要销方（前 8）"));
  (data.topSellers || []).forEach((x) => {
    rows.push([x.seller, x.count, ledger.yuan(x.amount), x.share + "%", ""]);
  });
  if (!(data.topSellers || []).length) rows.push(["（暂无）", 0, "", "", ""]);

  if (data.company) {
    const c = data.company, ev = c.evidence || {}, l = ev.latest || {}, lag = ev.lag || {}, t = c.totals || {};
    rows.push(emptyRow());
    rows.push(secRow("六、流水佐证与未收/待付（一人公司）"));
    rows.push(["流水最新交易日", "", "", "", l.latest_trade_date || "尚未导入流水"]);
    rows.push(["流水文件", "", "", "", l.file_name || ""]);
    rows.push(["内容指纹", "", "", "", ev.fingerprint8 || ""]);
    rows.push(["导入时间", "", "", "", timeText(l.imported_at)]);
    rows.push(["佐证状态", "", "", "", (lag.label || "") + (lag.days ? "（滞后 " + lag.days + " 个工作日）" : "") + " " + (lag.text || "")]);
    rows.push(["已由流水确认", t.confirmed_count || 0, ledger.yuan(t.confirmed || 0), "", "只能由导入流水匹配确认"]);
    rows.push(["手工填报·待佐证", t.pending_count || 0, ledger.yuan(t.pending || 0), "", "手填不冒充实账，等最新流水佐证"]);
    rows.push([{ v: "未收/待付合计", bold: true }, (t.confirmed_count || 0) + (t.pending_count || 0), ledger.yuan(t.grand || 0), "", ""]);
    rows.push(["已入账费用票 × 支出流水", c.paidCount + c.unpaidCount, "", "",
      "已平 " + c.paidCount + " 张 · 待补票 " + c.unpaidCount + " 张 · 未匹配支出流水 " + c.missingTxCount + " 条"]);
    (c.alerts || []).forEach((a) => rows.push([a.code || "提醒", "", "", "", a.text || ""]));
  }

  if (data.personal) {
    const p = data.personal, cn = p.counts || {};
    const pool = p.pool || { count: 0, amount: 0, overdue_count: 0, overdue_amount: 0, items: [] };
    rows.push(emptyRow());
    rows.push(secRow("六、行程核对（个人报销）"));
    rows.push(["行程汇总", "", "", "", "共 " + (cn.trips || 0) + " 段：通过 " + (cn.ok || 0) + " 段 · 有提示 " + (cn.warn || 0) + " 段；区间外票据 " + (cn.outside || 0) + " 张"]);
    rows.push(["未报销池", pool.count, ledger.yuan(pool.amount || 0), "",
      "累计未报 " + pool.count + " 笔 · ¥" + ledger.yuan(pool.amount || 0) +
      (pool.overdue_count ? "（其中跨月未报 " + pool.overdue_count + " 笔 · ¥" + ledger.yuan(pool.overdue_amount || 0) + "）" : "")]);
    (p.crossPeriod || []).forEach((c) => rows.push([c.code || "跨期提示", "", "", "", c.text || ""]));
    (p.trips || []).forEach((tr) => {
      const rb = tr.reimbursed ? ("已报 " + tr.reimb_period + " · 单号 " + tr.reimb_no) : "未报销（在未报池）";
      const std = tr.standard_status === "over" ? " · 差旅标准超标待填理由" : tr.standard_status === "confirmed" ? " · 超标已确认" : "";
      rows.push([
        tr.start_date + (tr.end_date && tr.end_date !== tr.start_date ? " ~ " + tr.end_date : "") + " " + tr.from_city + "→" + tr.to_city,
        tr.ticket_count, ledger.yuan(tr.amount || 0), tr.level === "green" ? "通过" : "有提示",
        (tr.issues || []).map((i) => i.code + " " + i.text).join("；").concat((tr.issues || []).length ? "；" : "").concat(rb + std)
      ]);
    });
    if (!(p.trips || []).length) rows.push(["（还没记行程）", 0, "", "", "个人报销没有银行流水，靠票据＋行程核对"]);
  }

  rows.push(emptyRow());
  rows.push(["说明", "", "", "", "本报表由票搭子在本机生成，数据只存在这台电脑上；" +
    (data.space === "company" ? "未收/待付的手填部分仅作「待佐证」，确认以最新银行流水为准（设计稿第二十一章）。"
      : "个人报销没有银行流水，不适用流水佐证条（设计稿 21.0）。")]);

  const buf = XLSX.buildXlsx({
    sheetName: "报表",
    columns: cols,
    rows,
    freezeHeader: false
  });
  return {
    buffer: buf,
    title: "票搭子 · " + data.spaceName + " 报表 · " + monthLabel,
    fileName: "月度报表_" + data.spaceName + "_" + monthLabel + ".xlsx"
  };
}

module.exports = { build, toXlsx, shareOf };
