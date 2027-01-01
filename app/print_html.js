"use strict";

/**
 * 打印页 HTML 生成（纯字符串，不依赖 Electron）：由主进程用隐藏窗口 + printToPDF 出 PDF。
 * 版式口径（设计稿 13.2/13.3 + 2027-01-01 定稿）：
 *   A4 横向 297×210、2×2 四等分；票面宽 100mm（等比 ≈66.7mm 高）锚右下（距右/下 4mm），不缩小；
 *   左上角留 25×15mm 空白当粘贴位 —— 打印时什么都不印（不印框、不印字）；
 *   左下角 8pt 角标「序号｜批次｜用途｜金额」；格间 0.2mm 虚线 + 四角十字。
 */

const BASE_CSS = `
@page { size: 297mm 210mm; margin: 0; }
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; }
body {
  font-family: "Microsoft YaHei", "PingFang SC", "Segoe UI", sans-serif;
  color: #1a1a1a; -webkit-print-color-adjust: exact; print-color-adjust: exact;
}
.page { position: relative; width: 297mm; height: 210mm; overflow: hidden; background: #fff; }
.abs { position: absolute; }
.cross-h { position: absolute; width: 5mm; height: 0.2mm; background: #555; margin-left: -2.5mm; margin-top: -0.1mm; }
.cross-v { position: absolute; width: 0.2mm; height: 5mm; background: #555; margin-left: -0.1mm; margin-top: -2.5mm; }
`;

function dashLine(style, x, y, w, h, color, widthMm) {
  // 用一条极窄的 div 画虚线（border 虚线 0.2mm）
  const c = color || "#9aa0a6";
  const t = widthMm || 0.2;
  if (w > h) {
    // 横向
    return `<div class="abs" style="left:${x}mm;top:${y}mm;width:${w}mm;height:0;border-top:${t}mm dashed ${c}"></div>`;
  }
  return `<div class="abs" style="left:${x}mm;top:${y}mm;width:0;height:${h}mm;border-left:${t}mm dashed ${c}"></div>`;
}

function cross(x, y) {
  return `<div class="cross-h" style="left:${x}mm;top:${y}mm"></div><div class="cross-v" style="left:${x}mm;top:${y}mm"></div>`;
}

/* ---------------- 示例票据（仅版式示意用，非真实票据） ---------------- */
const SAMPLE_TICKETS = [
  { seq: "①", kind: "电子发票（普通发票）", bill: "餐费", batch: "2027-01", amount: "128.00", seller: "武汉市洪山区示例餐饮店", item: "*餐饮服务*餐费", no: "24342000000123456789", date: "2027-01-05" },
  { seq: "②", kind: "电子发票（普通发票）", bill: "住宿", batch: "2027-01", amount: "480.00", seller: "武汉市东西湖区示例酒店", item: "*住宿服务*住宿费", no: "24342000000123456790", date: "2027-01-06" },
  { seq: "③", kind: "电子发票（普通发票）", bill: "过路费", batch: "2027-01", amount: "45.00", seller: "示例高速公路运营公司", item: "*通行费*车辆通行费", no: "24342000000123456791", date: "2027-01-07" },
  { seq: "④", kind: "电子发票（普通发票）", bill: "加油", batch: "2027-01", amount: "300.00", seller: "示例石油销售分公司", item: "*汽油*92号车用汽油", no: "24342000000123456792", date: "2027-01-08" }
];

function invoiceHtml(t) {
  return `
<div class="inv">
  <div class="inv-badge">示例票样 · 非真实票据</div>
  <div class="inv-title">${t.kind}</div>
  <div class="inv-head">
    <div class="qr"><span>示例<br>二维码</span></div>
    <div class="inv-meta">
      <div>发票号码：${t.no}</div>
      <div>开票日期：${t.date}</div>
      <div>购买方：个人（示例）</div>
      <div>销售方：${t.seller}</div>
    </div>
    <div class="seal">发票专用章<br>（示例）</div>
  </div>
  <table class="inv-tb">
    <tr><th>项目名称</th><th class="c">数量</th><th class="r">金额（元）</th></tr>
    <tr><td>${t.item}</td><td class="c">1</td><td class="r">${t.amount}</td></tr>
  </table>
  <div class="inv-total">价税合计（小写）<b>¥ ${t.amount}</b></div>
  <div class="inv-foot">收款人：示例　复核：示例　开票人：示例</div>
  <div class="inv-foot">备注：批次 ${t.batch}｜用途 ${t.bill}（示例数据）</div>
</div>`;
}

const SAMPLE_CSS = `
.inv { position: absolute; left: 0; top: 0; width: 100%; height: 100%; border: 0.3mm solid #1f1f1f; background: #fff; overflow: hidden; }
.inv-badge { position: absolute; left: 2mm; top: 1.3mm; font-size: 4.6pt; color: #b0b0b0; }
.inv-title { text-align: center; margin-top: 2.6mm; font-size: 8.6pt; font-weight: 700; letter-spacing: 0.2mm; }
.inv-head { position: absolute; left: 2.6mm; top: 8mm; right: 2.6mm; height: 19mm; }
.qr { position: absolute; left: 0; top: 0; width: 10.5mm; height: 10.5mm; border: 0.25mm solid #222; display: flex; align-items: center; justify-content: center; text-align: center; font-size: 4.2pt; color: #999; background: repeating-linear-gradient(45deg, #e9e9e9 0 0.8mm, #fff 0.8mm 1.6mm); }
.inv-meta { position: absolute; left: 13mm; top: 0.6mm; font-size: 5.4pt; line-height: 1.75; color: #3a3a3a; white-space: nowrap; }
.seal { position: absolute; right: 0.5mm; top: 0.5mm; width: 15mm; height: 15mm; border: 0.35mm solid #c0392b; border-radius: 50%; color: #c0392b; font-size: 4.6pt; text-align: center; display: flex; align-items: center; justify-content: center; line-height: 1.5; transform: rotate(-12deg); }
.inv-tb { position: absolute; left: 3mm; right: 3mm; top: 28mm; width: calc(100% - 6mm); border-collapse: collapse; font-size: 5.4pt; }
.inv-tb th { border-top: 0.2mm solid #444; border-bottom: 0.2mm solid #bbb; text-align: left; padding: 0.8mm 1mm; font-weight: 600; color: #444; }
.inv-tb td { padding: 1.1mm 1mm; border-bottom: 0.2mm solid #444; color: #222; }
.inv-tb .c { text-align: center; width: 16mm; }
.inv-tb .r { text-align: right; width: 24mm; }
.inv-total { position: absolute; left: 3mm; right: 3mm; top: 43mm; font-size: 5.6pt; font-weight: 700; color: #444; display: flex; justify-content: space-between; align-items: baseline; }
.inv-total b { font-size: 9.5pt; color: #111; }
.inv-foot { position: absolute; left: 3mm; right: 3mm; bottom: 6.2mm; font-size: 4.8pt; color: #666; }
.inv-foot + .inv-foot { bottom: 2.6mm; }
`;

function num(v) { return (Math.round(Number(v) * 1000) / 1000); }

/** 页面共用骨架：格间虚线裁剪线 + 四角十字（示例拼版 / 真实票据拼版共用） */
function gridChrome(pr) {
  const page = pr.page_mm || { width: 297, height: 210 };
  const g = pr.grid || { cols: 2, rows: 2 };
  const cols = g.cols, rows = g.rows;
  const cellW = page.width / cols, cellH = page.height / rows;
  const cutW = Number((pr.cut_line && pr.cut_line.width_mm) || 0.2);
  const parts = [];
  for (let c = 1; c < cols; c++) parts.push(dashLine("v", c * cellW, 0, 0, page.height, "#9aa0a6", cutW));
  for (let r = 1; r < rows; r++) parts.push(dashLine("h", 0, r * cellH, page.width, 0, "#9aa0a6", cutW));
  if (!pr.cut_line || pr.cut_line.corner_marks !== false) {
    const xs = [], ys = [];
    for (let c = 0; c <= cols; c++) xs.push(c * cellW);
    for (let r = 0; r <= rows; r++) ys.push(r * cellH);
    for (const x of xs) for (const y of ys) {
      parts.push(cross(Math.min(Math.max(x, 1.2), page.width - 1.2), Math.min(Math.max(y, 1.2), page.height - 1.2)));
    }
  }
  return parts;
}

/**
 * 真实票据拼版页的「骨架页」：只画格线/十字 + 每格左下角标；票面位置留空，
 * 由 print_butler 用 pdf-lib 把真实票据 PDF/图片按坐标贴进去（矢量、精确缩放）。
 * labels：长度 = cols*rows 的数组，元素 { seq, batch, purpose, amount } 或 null。
 */
function buildImposeFrameHtml(print, labels) {
  const pr = print || {};
  const page = pr.page_mm || { width: 297, height: 210 };
  const g = pr.grid || { cols: 2, rows: 2 };
  const cols = g.cols, rows = g.rows;
  const pad = Number(pr.cell_padding_mm == null ? 4 : pr.cell_padding_mm);
  const cellW = page.width / cols, cellH = page.height / rows;
  const parts = gridChrome(pr);
  const sizePt = Number((pr.corner_label && pr.corner_label.size_pt) || 8);
  for (let i = 0; i < cols * rows; i++) {
    const lb = labels && labels[i];
    if (!lb) continue;
    const r = Math.floor(i / cols), c = i % cols;
    const ox = c * cellW, oy = r * cellH;
    const txt = `${lb.seq} ${lb.batch}｜${lb.purpose}｜¥${lb.amount}`;
    parts.push(`<div class="abs" style="left:${num(ox + pad)}mm;bottom:${num(page.height - (oy + cellH - pad))}mm;font-size:${sizePt}pt;font-weight:600;color:#333;line-height:1.15;white-space:nowrap">${esc(txt)}</div>`);
  }
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
<title>票搭子 · 票据拼版</title>
<style>${BASE_CSS}</style></head>
<body><div class="page">${parts.join("\n")}</div></body></html>`;
}

function esc(s) {
  return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/**
 * 示例拼版页：按用户的打印模板排 4 张示例票据（验证版式用，真实票据由打印管家后续接入）。
 */
function buildSampleHtml(print) {
  const pr = print || {};
  const page = pr.page_mm || { width: 297, height: 210 };
  const g = pr.grid || { cols: 2, rows: 2 };
  const cols = g.cols, rows = g.rows;
  const pad = Number(pr.cell_padding_mm == null ? 4 : pr.cell_padding_mm);
  const inv = pr.invoice || {};
  const invW = Number(inv.width_mm || 100);
  const invH = invW / Number(inv.aspect || 1.5);
  const offR = Number(inv.offset_right_mm == null ? 4 : inv.offset_right_mm);
  const offB = Number(inv.offset_bottom_mm == null ? 4 : inv.offset_bottom_mm);
  const cellW = page.width / cols, cellH = page.height / rows;
  const cutW = Number((pr.cut_line && pr.cut_line.width_mm) || 0.2);
  const parts = [];

  // 格间虚线裁剪线 + 四角十字（与真实票据拼版共用同一骨架）
  parts.push(...gridChrome(pr));

  // 逐格：票面（右下锚）+ 左下角标；左上粘贴位什么都不画（纯留白）
  const total = cols * rows;
  for (let i = 0; i < total; i++) {
    const t = SAMPLE_TICKETS[i % SAMPLE_TICKETS.length];
    const r = Math.floor(i / cols), c = i % cols;
    const ox = c * cellW, oy = r * cellH;
    const ix = ox + cellW - offR - invW;
    const iy = oy + cellH - offB - invH;
    parts.push(`<div class="abs" style="left:${num(ix)}mm;top:${num(iy)}mm;width:${num(invW)}mm;height:${num(invH)}mm">${invoiceHtml(t)}</div>`);
    parts.push(`<div class="abs" style="left:${num(ox + pad)}mm;bottom:${num(page.height - (oy + cellH - pad))}mm;font-size:${Number((pr.corner_label && pr.corner_label.size_pt) || 8)}pt;font-weight:600;color:#333;line-height:1.15;white-space:nowrap">${t.seq} ${t.batch}｜${t.bill}｜¥${t.amount}</div>`);
  }

  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
<title>票搭子 · 示例拼版</title>
<style>${BASE_CSS}${SAMPLE_CSS}</style></head>
<body><div class="page">${parts.join("\n")}</div></body></html>`;
}

/**
 * 试印校准页：100×50mm 标尺格 + 100×66.7mm 票面参考框 + 四角对位标记 + 外框。
 * 用尺量标尺格的实际宽高，再决定要不要调缩放/偏移（设计稿 13.4）。
 */
function buildCalibrationHtml(print) {
  const pr = print || {};
  const inv = pr.invoice || {};
  const invW = Number(inv.width_mm || 100);
  const invH = invW / Number(inv.aspect || 1.5);
  const parts = [];

  // 外框（距页边 8mm）
  parts.push(`<div class="abs" style="left:8mm;top:8mm;width:281mm;height:194mm;border:0.25mm solid #444"></div>`);

  // 四角对位十字（页角 4mm 处 + 内框四角）
  for (const x of [4, 148.5, 293]) for (const y of [4, 105, 206]) parts.push(cross(x, y));
  for (const x of [8, 289]) for (const y of [8, 202]) parts.push(cross(x, y));

  // 标尺格：左边 30mm、上边 42mm，100×50mm
  const RX = 30, RY = 42, RW = 100, RH = 50;
  parts.push(`<div class="abs" style="left:${RX}mm;top:${RY}mm;width:${RW}mm;height:${RH}mm;border:0.3mm solid #111"></div>`);
  // 内部 10mm 细网格
  for (let x = 10; x < RW; x += 10) parts.push(`<div class="abs" style="left:${RX + x}mm;top:${RY}mm;width:0;height:${RH}mm;border-left:0.15mm solid #c8ccd0"></div>`);
  for (let y = 10; y < RH; y += 10) parts.push(`<div class="abs" style="left:${RX}mm;top:${RY + y}mm;width:${RW}mm;height:0;border-top:0.15mm solid #c8ccd0"></div>`);
  // 顶边刻度（每 5mm 短针，每 10mm 长针 + 数字）
  for (let x = 0; x <= RW; x += 5) {
    const long = x % 10 === 0;
    parts.push(`<div class="abs" style="left:${RX + x}mm;top:${RY - (long ? 3 : 1.6)}mm;width:0;height:${long ? 3 : 1.6}mm;border-left:0.2mm solid #111"></div>`);
    if (long) parts.push(`<div class="abs" style="left:${RX + x}mm;top:${RY - 6.2}mm;font-size:6.5pt;color:#222;transform:translateX(-50%)">${x}</div>`);
  }
  // 左边刻度
  for (let y = 0; y <= RH; y += 5) {
    const long = y % 10 === 0;
    parts.push(`<div class="abs" style="left:${RX - (long ? 3 : 1.6)}mm;top:${RY + y}mm;height:0;width:${long ? 3 : 1.6}mm;border-top:0.2mm solid #111"></div>`);
    if (long) parts.push(`<div class="abs" style="left:${RX - 4.2}mm;top:${RY + y}mm;font-size:6.5pt;color:#222;transform:translate(-100%,-50%)">${y}</div>`);
  }
  parts.push(`<div class="abs" style="left:${RX}mm;top:${RY + RH + 2.2}mm;font-size:8pt;color:#111"><b>标尺格 100 × 50 mm</b>　（格内细线每格 10mm；请用尺量外框实际宽、高）</div>`);

  // 票面参考框：100×66.7mm（右边）
  const IX = 150, IY = 42;
  parts.push(`<div class="abs" style="left:${IX}mm;top:${IY}mm;width:${invW}mm;height:${num(invH)}mm;border:0.3mm dashed #1f4e79"></div>`);
  parts.push(`<div class="abs" style="left:${IX + 2}mm;top:${IY + 2}mm;font-size:8pt;color:#1f4e79"><b>票面参考框 ${invW} × ${num(invH)} mm</b>（宽 : 高 ≈ 1.5 : 1）</div>`);
  parts.push(`<div class="abs" style="left:${IX + 2}mm;top:${IY + 8}mm;font-size:7pt;color:#555;line-height:1.7">拼版时每张票就印在这个大小（不缩小）<br>右下角锚定，距每格右边/下边各 ${Number(inv.offset_right_mm == null ? 4 : inv.offset_right_mm)}mm<br>每格左上角另留 25×15mm 空白当粘贴位，打印时不印任何东西</div>`);

  // 底部说明
  const lines = [
    "第 1 步：先按「实际大小 / 缩放 100%」打印本页（打印对话框里不要选「适合页面」「缩小以适应」，也不要勾「按纸张大小缩放」）。",
    "第 2 步：用尺量标尺格的实际宽度 ______ mm（应 100）、实际高度 ______ mm（应 50），再看票面参考框是不是 100 × 66.7mm。",
    "第 3 步：量出来差 1mm 以内属正常；差得多就把偏差告诉我们，调缩放/边距后再打一张确认。"
  ];
  const noteTop = 132;
  parts.push(`<div class="abs" style="left:30mm;top:${noteTop}mm;width:237mm;font-size:9pt;line-height:2;color:#1a1a1a">` +
    lines.map((s, i) => `<div>${i + 1}. ${s.replace(/^第 \d 步：/, "")}</div>`).join("") +
    `<div style="margin-top:2mm;font-size:8pt;color:#666">票搭子 · 试印校准页 · A4 横向 297×210mm · 每格 148.5×105mm · 格内边距 ${Number(pr.cell_padding_mm == null ? 4 : pr.cell_padding_mm)}mm</div></div>`);

  // 左下：已填模板参数
  const g = pr.grid || { cols: 2, rows: 2 };
  const pb = pr.paste_box || {};
  parts.push(`<div class="abs" style="left:30mm;top:174mm;width:237mm;font-size:8pt;color:#555;line-height:1.8">当前模板：A4 横向 ${g.cols}×${g.rows} 四等分 ｜ 票面宽 ${invW}mm ｜ 粘贴位 左上留白 ${Number(pb.width_mm || 25)}×${Number(pb.height_mm || 15)}mm（不印） ｜ 角标 左下 ${Number((pr.corner_label && pr.corner_label.size_pt) || 8)}pt ｜ 裁剪线 ${Number((pr.cut_line && pr.cut_line.width_mm) || 0.2)}mm 虚线</div>`);

  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
<title>票搭子 · 试印校准页</title>
<style>${BASE_CSS}</style></head>
<body><div class="page">${parts.join("\n")}</div></body></html>`;
}

module.exports = { buildSampleHtml, buildCalibrationHtml, buildImposeFrameHtml, gridChrome };
