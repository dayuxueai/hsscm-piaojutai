"use strict";

/**
 * 打印页 HTML 生成（纯字符串，不依赖 Electron）：由主进程用隐藏窗口 + printToPDF 出 PDF。
 * 版式口径（设计稿 13.2/13.3 + 2027-01-01 定稿 / 15:25 边距改为「WPS 默认页边距」基准）：
 *   A4 横向 297×210、2×2 四等分（中线 148.5 / 105，四格 148.5×105 完全等大）；
 *   票面宽 110mm（1.5:1 等比 ≈73.3mm 高，2027-01-01 19:20 留白版：122→110，左/上留白 34.4 / 27.6mm）锚右下（距右/下 4.1mm），不缩小；
 *   左上角留 25×15mm 空白当粘贴位 —— 打印时什么都不印（不印框、不印字）；
 *   票面下方不印任何备注/角标（大鱼 2027-01-01 13:53 定：只排版、单纯打印）；
 *   中间裁切虚线 + 端点/交点十字，全部收在四边 4.1mm 安全线以内（见 SAFE_MM / WPS_DEFAULT_MARGINS）。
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

/**
 * 版面安全边距基准 = WPS 打印对话框「页边距设置」的默认值（2027-01-01 13:37 大鱼截图实测）：
 *   上 3.98 / 左 3.98 / 右 4.02 / 下 2.84 mm —— 这是打印机驱动报给 WPS 的可打印区边界。
 * 做法：取四值里最大的 4.02mm，向上取整到 0.1mm → 4.1mm，作为四边统一的对称安全线；
 *   整页所有墨迹（裁切虚线、十字、票面、校准页外框）都落在距纸边 ≥ 4.1mm 内：
 *     · 比 WPS 默认任何一侧都大（右 4.02 最紧，余 0.08；下 2.84 余 1.26）→ 不改页边距也不越界；
 *     · 四边等值 → 四格 2×2 以纸中线 148.5 / 105 严格对称，上下、左右都能沿中线裁开，四份等大。
 * 打印时 WPS 的「打印方式」必须选「实际大小 / 100%」（选「适合」会被驱动等比缩到可打印区，
 * 中线会随之下移 ~0.6mm）。
 */
const WPS_DEFAULT_MARGINS = { top: 3.98, left: 3.98, right: 4.02, bottom: 2.84 };
const SAFE_MM = 4.1;
const CROSS_ARM = 2.5; // 与 BASE_CSS 的 .cross-h/.cross-v 半臂一致（5mm 长 / 2）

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
  const marks = !pr.cut_line || pr.cut_line.corner_marks !== false;
  // 裁切虚线两端内缩到「安全线 + 十字半臂」：十字中心落在 6.6mm、臂端正好落在 4.1mm 安全线上
  const inset = SAFE_MM + CROSS_ARM;
  const parts = [];
  for (let c = 1; c < cols; c++) {
    const x = c * cellW;
    parts.push(dashLine("v", x, inset, 0, page.height - inset * 2, "#9aa0a6", cutW));
    if (marks) parts.push(cross(x, inset), cross(x, page.height - inset));
  }
  for (let r = 1; r < rows; r++) {
    const y = r * cellH;
    parts.push(dashLine("h", inset, y, page.width - inset * 2, 0, "#9aa0a6", cutW));
    if (marks) parts.push(cross(inset, y), cross(page.width - inset, y));
  }
  if (marks) for (let c = 1; c < cols; c++) for (let r = 1; r < rows; r++) parts.push(cross(c * cellW, r * cellH));
  return parts;
}

/**
 * 真实票据拼版页的「骨架页」：只画格线/十字；票面位置留空，
 * 由 print_butler 用 pdf-lib 把真实票据 PDF/图片按坐标贴进去（矢量、精确缩放）。
 * 票面下方不印任何备注/角标（大鱼 2027-01-01 13:53 定：仅排版、单纯打印）。
 * labels：保留参数占位（调用方传格子信息，但不再渲染任何文字）。
 */
function buildImposeFrameHtml(print, labels) {
  const pr = print || {};
  const parts = gridChrome(pr);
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
  const pad = Number(pr.cell_padding_mm == null ? SAFE_MM : pr.cell_padding_mm);
  const inv = pr.invoice || {};
  const invW = Number(inv.width_mm || 110);
  const invH = invW / Number(inv.aspect || 1.5);
  const offR = Number(inv.offset_right_mm == null ? SAFE_MM : inv.offset_right_mm);
  const offB = Number(inv.offset_bottom_mm == null ? SAFE_MM : inv.offset_bottom_mm);
  const cellW = page.width / cols, cellH = page.height / rows;
  const cutW = Number((pr.cut_line && pr.cut_line.width_mm) || 0.2);
  const parts = [];

  // 格间虚线裁剪线 + 四角十字（与真实票据拼版共用同一骨架）
  parts.push(...gridChrome(pr));

  // 逐格：票面（右下锚）；停在纯票面，票面下方不印任何备注/角标；左上粘贴位什么都不画（纯留白）
  const total = cols * rows;
  for (let i = 0; i < total; i++) {
    const t = SAMPLE_TICKETS[i % SAMPLE_TICKETS.length];
    const r = Math.floor(i / cols), c = i % cols;
    const ox = c * cellW, oy = r * cellH;
    const ix = ox + cellW - offR - invW;
    const iy = oy + cellH - offB - invH;
    parts.push(`<div class="abs" style="left:${num(ix)}mm;top:${num(iy)}mm;width:${num(invW)}mm;height:${num(invH)}mm">${invoiceHtml(t)}</div>`);
  }

  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
<title>票搭子 · 示例拼版</title>
<style>${BASE_CSS}${SAMPLE_CSS}</style></head>
<body><div class="page">${parts.join("\n")}</div></body></html>`;
}

/**
 * 试印校准页：100×50mm 标尺格 + 票面参考框（默认 110×73.3mm）+ 四角对位标记 + 外框。
 * 用尺量标尺格的实际宽高，再决定要不要调缩放/偏移（设计稿 13.4）。
 */
function buildCalibrationHtml(print) {
  const pr = print || {};
  const inv = pr.invoice || {};
  const invW = Number(inv.width_mm || 110);
  const invH = invW / Number(inv.aspect || 1.5);
  const parts = [];

  // 外框：距页边 4.6mm 对称（border-box，线宽 0.25 → 外沿 4.6mm，在 4.1mm 安全线内）
  const FR = 4.6, FW = 297 - FR * 2, FH = 210 - FR * 2;
  parts.push(`<div class="abs" style="left:${FR}mm;top:${FR}mm;width:${FW}mm;height:${FH}mm;border:0.25mm solid #444"></div>`);

  // 对位十字：四角 + 四边中点 + 中心（中心落在 6.6mm = 4.1 安全线 + 半臂 2.5，臂端正好落在安全线上）
  const CM = SAFE_MM + CROSS_ARM; // 6.6
  for (const x of [CM, 148.5, 297 - CM]) for (const y of [CM, 105, 210 - CM]) parts.push(cross(x, y));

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
  parts.push(`<div class="abs" style="left:${RX}mm;top:${RY + RH + 7}mm;font-size:7.5pt;color:#444;line-height:1.6">打印设置：WPS「纸张方向」选「横向」；「打印方式」选「实际大小 / 100%」；「页边距」保持默认不用改（版心四边留 4.1mm 安全线、四边对称）。</div>`);

  // 票面参考框：invW × invH（默认 110×73.3mm，右边）
  const IX = 150, IY = 42;
  parts.push(`<div class="abs" style="left:${IX}mm;top:${IY}mm;width:${invW}mm;height:${num(invH)}mm;border:0.3mm dashed #1f4e79"></div>`);
  parts.push(`<div class="abs" style="left:${IX + 2}mm;top:${IY + 2}mm;font-size:8pt;color:#1f4e79"><b>票面参考框 ${invW} × ${num(invH)} mm</b>（宽 : 高 ≈ 1.5 : 1）</div>`);
  parts.push(`<div class="abs" style="left:${IX + 2}mm;top:${IY + 8}mm;font-size:7pt;color:#555;line-height:1.7">拼版时每张票就印在这个大小（不缩小）<br>右下角锚定，距每格右边/下边各 ${Number(inv.offset_right_mm == null ? SAFE_MM : inv.offset_right_mm)}mm<br>每格左上角另留 25×15mm 空白当粘贴位，打印时不印任何东西</div>`);

  // 底部说明
  const lines = [
    "第 1 步：先按「实际大小 / 缩放 100%」打印本页；页边距用默认值不用改（不要选「适合页面」「缩小以适应」，也不要勾「按纸张大小缩放」）。",
    `第 2 步：用尺量标尺格的实际宽度 ______ mm（应 100）、实际高度 ______ mm（应 50），再看票面参考框是不是 ${invW} × ${num(invH)}mm。`,
    "第 3 步：量出来差 1mm 以内属正常；差得多就把偏差告诉我们，调缩放/边距后再打一张确认。"
  ];
  const noteTop = 132;
  parts.push(`<div class="abs" style="left:30mm;top:${noteTop}mm;width:237mm;font-size:9pt;line-height:2;color:#1a1a1a">` +
    lines.map((s, i) => `<div>${i + 1}. ${s.replace(/^第 \d 步：/, "")}</div>`).join("") +
    `<div style="margin-top:2mm;font-size:8pt;color:#666">票搭子 · 试印校准页 · A4 横向 297×210mm · 每格 148.5×105mm · 格内边距 ${Number(pr.cell_padding_mm == null ? SAFE_MM : pr.cell_padding_mm)}mm · 安全线 ${SAFE_MM}mm（WPS 默认页边距 3.98/3.98/4.02/2.84 取最大上取整）</div></div>`);

  // 左下：已填模板参数
  const g = pr.grid || { cols: 2, rows: 2 };
  const pb = pr.paste_box || {};
  parts.push(`<div class="abs" style="left:30mm;top:174mm;width:237mm;font-size:8pt;color:#555;line-height:1.8">当前模板：A4 横向 ${g.cols}×${g.rows} 四等分 ｜ 票面宽 ${invW}mm ｜ 粘贴位 左上留白 ${Number(pb.width_mm || 25)}×${Number(pb.height_mm || 15)}mm（不印） ｜ 票面无备注角标 ｜ 裁剪线 ${Number((pr.cut_line && pr.cut_line.width_mm) || 0.2)}mm 虚线</div>`);

  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
<title>票搭子 · 试印校准页</title>
<style>${BASE_CSS}</style></head>
<body><div class="page">${parts.join("\n")}</div></body></html>`;
}

module.exports = { buildSampleHtml, buildCalibrationHtml, buildImposeFrameHtml, gridChrome, SAFE_MM, WPS_DEFAULT_MARGINS };
