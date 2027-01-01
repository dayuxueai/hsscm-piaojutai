"use strict";

/**
 * 打印页 HTML 生成（纯字符串，不依赖 Electron）：由主进程用隐藏窗口 + printToPDF 出 PDF。
 * 版式口径（设计稿 13.2/13.3 + 2027-01-01 定稿 / 15:25 默认页边距基准 / 19:20 留白版 / 20:00 可打印区实测补偿）：
 *   A4 横向 297×210 纸、2×2 四等分；四格版心缩进「一定打得出来」的范围：272×182（每格 136×91），
 *   水平居中 148.5，纵向中心放在 109.45（WPS 实际打印会 ×0.9323 且靠上排，印出来中线正好回到纸中线 105.0）；
 *   票面宽 115mm（1.5:1 等比 =76.667mm 高，印出来约 107.2mm 宽；2027-01-01 21:20 大鱼实印定版）锚每格右下（距右/下 4.1mm），不缩小；
 *   左上角留 12×15mm 空白当粘贴位 —— 打印时什么都不印（不印框、不印字）；
 *   票面下方不印任何备注/角标（大鱼 2027-01-01 13:53 定：只排版、单纯打印）；
 *   中间裁切虚线 + 端点/交点十字，全部收在版心 4.1mm 安全线以内（见 SAFE_MM / WPS_DEFAULT_MARGINS / GRID_SPEC）。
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
  x = num(x); y = num(y); w = num(w); h = num(h);
  if (w > h) {
    // 横向
    return `<div class="abs" style="left:${x}mm;top:${y}mm;width:${w}mm;height:0;border-top:${t}mm dashed ${c}"></div>`;
  }
  return `<div class="abs" style="left:${x}mm;top:${y}mm;width:0;height:${h}mm;border-left:${t}mm dashed ${c}"></div>`;
}

function cross(x, y) {
  x = num(x); y = num(y);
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

/**
 * WPS「横向 + 实际大小 100% + 默认页边距」在 Canon MG2500 上的实测变换（大鱼 2027-01-01 19:52 实印反推）：
 *   · 整张 A4 等比缩到 276.89/297 = 0.9323（按可打印宽等比缩），水平居中（148.5 不动）；
 *   · 纵向靠上排：纸面 y = 2.96 + 0.9323 × PDF y（所以整页比纸中线偏高 ~4.5mm）；
 *   · 纸上右边 16.72mm、下边 16.72mm 打印机打不到：印到纸面 x>280.28、y>193.28 的墨全丢
 *     （实印：右侧发票断在「开票日期…月」、下排发票掉「开票人」那一栏）。
 * 对策见 GRID_SPEC：版心整体缩小 + 纵向预补偿，保证 0.9323 之后仍落在可打印区内、中线仍对纸中线。
 */
const WPS_PRINT_CAL = { scale: 0.9323, top: 2.96, clipRight: 280.28, clipBottom: 193.28 };

/**
 * 四格版心（PDF 毫米坐标，原点左上）—— 2027-01-01 20:00 可打印区补偿版：
 *   272×182，水平中心 148.5，纵向中心 109.45（×0.9323 + 2.96 = 105.0 → 印出来正对纸中线）；
 *   印到纸上后：版心约 x 21.7~275.3、y 20.2~189.9（离打不到的 280.28 / 193.28 还有 3.4mm 余量），
 *   每格实印约 126.8×84.8，四格等大、上下左右仍以纸中线 148.5 / 105 对称。
 *   格子高度 91：扣 4.1 边距后票面可用高 82.8mm ≥ 115÷1.5=76.667mm，票面不被缩；票面左缘与 12×15 粘贴位横向净距 0.8mm。
 *   2027-01-01 21:20 大鱼实印定版：版心/中线/右·下边距不动，票面 100 → 115mm（往左上同比例扩 15mm）。
 */
const GRID_SPEC = { w: 272, h: 182, cx: 148.5, cy: 109.45 };

/** 版心矩形 + 每格尺寸（所有拼版/骨架/校验/示例共用这一个几何来源） */
function gridRect(pr) {
  const g = (pr && pr.grid) || { cols: 2, rows: 2 };
  const cols = Math.max(1, Number(g.cols) || 2);
  const rows = Math.max(1, Number(g.rows) || 2);
  return {
    x: Math.round((GRID_SPEC.cx - GRID_SPEC.w / 2) * 1000) / 1000,
    y: Math.round((GRID_SPEC.cy - GRID_SPEC.h / 2) * 1000) / 1000,
    w: GRID_SPEC.w, h: GRID_SPEC.h, cols, rows,
    cellW: GRID_SPEC.w / cols, cellH: GRID_SPEC.h / rows
  };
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
  const R = gridRect(pr);
  const cutW = Number((pr.cut_line && pr.cut_line.width_mm) || 0.2);
  const marks = !pr.cut_line || pr.cut_line.corner_marks !== false;
  // 裁切虚线两端内缩到「安全线 + 十字半臂」：十字中心落在版心内 6.6mm、臂端正好落在 4.1mm 安全线上
  const inset = SAFE_MM + CROSS_ARM;
  const parts = [];
  for (let c = 1; c < R.cols; c++) {
    const x = R.x + c * R.cellW;
    parts.push(dashLine("v", x, R.y + inset, 0, R.h - inset * 2, "#9aa0a6", cutW));
    if (marks) parts.push(cross(x, R.y + inset), cross(x, R.y + R.h - inset));
  }
  for (let r = 1; r < R.rows; r++) {
    const y = R.y + r * R.cellH;
    parts.push(dashLine("h", R.x + inset, y, R.w - inset * 2, 0, "#9aa0a6", cutW));
    if (marks) parts.push(cross(R.x + inset, y), cross(R.x + R.w - inset, y));
  }
  if (marks) for (let c = 1; c < R.cols; c++) for (let r = 1; r < R.rows; r++) parts.push(cross(R.x + c * R.cellW, R.y + r * R.cellH));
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
  const R = gridRect(pr);
  const cols = R.cols, rows = R.rows;
  const inv = pr.invoice || {};
  const invW = Number(inv.width_mm || 115);
  const invH = invW / Number(inv.aspect || 1.5);
  const offR = Number(inv.offset_right_mm == null ? SAFE_MM : inv.offset_right_mm);
  const offB = Number(inv.offset_bottom_mm == null ? SAFE_MM : inv.offset_bottom_mm);
  const parts = [];

  // 格间虚线裁剪线 + 四角十字（与真实票据拼版共用同一骨架）
  parts.push(...gridChrome(pr));

  // 逐格：票面（右下锚）；停在纯票面，票面下方不印任何备注/角标；左上粘贴位什么都不画（纯留白）
  const total = cols * rows;
  for (let i = 0; i < total; i++) {
    const t = SAMPLE_TICKETS[i % SAMPLE_TICKETS.length];
    const r = Math.floor(i / cols), c = i % cols;
    const ox = R.x + c * R.cellW, oy = R.y + r * R.cellH;
    const ix = ox + R.cellW - offR - invW;
    const iy = oy + R.cellH - offB - invH;
    parts.push(`<div class="abs" style="left:${num(ix)}mm;top:${num(iy)}mm;width:${num(invW)}mm;height:${num(invH)}mm">${invoiceHtml(t)}</div>`);
  }

  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
<title>票搭子 · 示例拼版</title>
<style>${BASE_CSS}${SAMPLE_CSS}</style></head>
<body><div class="page">${parts.join("\n")}</div></body></html>`;
}

/**
 * 试印校准页（2027-01-01 20:00 可打印区补偿版）：
 *   整页按「印在纸上的最终坐标」设计，再用 CSS transform 反算回 PDF 坐标（× 1/0.9323、纵向补偿），
 *   这样 WPS 再缩 0.9323 之后，纸上量到的就是设计值：
 *     · 外框 = 四格版心的印出范围（纸面 x 21.7~275.3、y 22.0~188.0），四边对称；
 *     · 中间十字/虚线 = 裁切中线，应正好落在纸的中心（对折可验）；
 *     · 标尺格 100×50mm —— 量出来差 1mm 以内说明缩放对、补偿生效；
 *     · 票面参考框 invW×invH —— 拼版时每张票印出来就这么大。
 */
function buildCalibrationHtml(print) {
  const pr = print || {};
  const inv = pr.invoice || {};
  const invW = Number(inv.width_mm || 115);
  const invH = invW / Number(inv.aspect || 1.5);
  const S = WPS_PRINT_CAL.scale, T0 = WPS_PRINT_CAL.top;
  const R = gridRect(pr);
  // 版心印到纸上的范围（纸面坐标）
  const FX0 = 148.5 + S * (R.x - 148.5), FX1 = 148.5 + S * (R.x + R.w - 148.5);
  const FY0 = T0 + S * R.y, FY1 = T0 + S * (R.y + R.h);
  const inset = SAFE_MM + CROSS_ARM; // 6.6
  const parts = [];

  // 外框：四格版心的印出范围（虚线 0.25mm）
  parts.push(`<div class="abs" style="left:${num(FX0)}mm;top:${num(FY0)}mm;width:${num(FX1 - FX0)}mm;height:${num(FY1 - FY0)}mm;border:0.25mm dashed #444"></div>`);

  // 裁切中线：虚线 + 中心/四边中点十字（十字臂端正好落在版心内缩 4.1mm 的安全线上）
  parts.push(dashLine("v", 148.5, FY0 + inset, 0, (FY1 - FY0) - inset * 2, "#444", 0.2));
  parts.push(dashLine("h", FX0 + inset, 105, (FX1 - FX0) - inset * 2, 0, "#444", 0.2));
  parts.push(cross(148.5, 105));
  for (const [x, y] of [[148.5, FY0 + inset], [148.5, FY1 - inset], [FX0 + inset, 105], [FX1 - inset, 105]]) parts.push(cross(x, y));

  // 标尺格 100×50mm：左 40、上 50
  const RX = 40, RY = 44, RW = 100, RH = 50;
  parts.push(`<div class="abs" style="left:${RX}mm;top:${RY}mm;width:${RW}mm;height:${RH}mm;border:0.3mm solid #111"></div>`);
  for (let x = 10; x < RW; x += 10) parts.push(`<div class="abs" style="left:${RX + x}mm;top:${RY}mm;width:0;height:${RH}mm;border-left:0.15mm solid #c8ccd0"></div>`);
  for (let y = 10; y < RH; y += 10) parts.push(`<div class="abs" style="left:${RX}mm;top:${RY + y}mm;width:${RW}mm;height:0;border-top:0.15mm solid #c8ccd0"></div>`);
  for (let x = 0; x <= RW; x += 5) {
    const long = x % 10 === 0;
    parts.push(`<div class="abs" style="left:${RX + x}mm;top:${RY - (long ? 3 : 1.6)}mm;width:0;height:${long ? 3 : 1.6}mm;border-left:0.2mm solid #111"></div>`);
    if (long) parts.push(`<div class="abs" style="left:${RX + x}mm;top:${RY - 6.2}mm;font-size:6.5pt;color:#222;transform:translateX(-50%)">${x}</div>`);
  }
  for (let y = 0; y <= RH; y += 5) {
    const long = y % 10 === 0;
    parts.push(`<div class="abs" style="left:${RX - (long ? 3 : 1.6)}mm;top:${RY + y}mm;height:0;width:${long ? 3 : 1.6}mm;border-top:0.2mm solid #111"></div>`);
    if (long) parts.push(`<div class="abs" style="left:${RX - 4.2}mm;top:${RY + y}mm;font-size:6.5pt;color:#222;transform:translate(-100%,-50%)">${y}</div>`);
  }
  parts.push(`<div class="abs" style="left:${RX}mm;top:${RY + RH + 2.2}mm;font-size:8pt;color:#111"><b>标尺格 100 × 50 mm</b>　（格内细线每格 10mm，用尺量外框）</div>`);

  // 票面参考框：invW × invH（印出尺寸），置于右半区
  const IX = 152, IY = 48;
  parts.push(`<div class="abs" style="left:${IX}mm;top:${IY}mm;width:${invW}mm;height:${num(invH)}mm;border:0.3mm dashed #1f4e79"></div>`);
  parts.push(`<div class="abs" style="left:${IX + 2}mm;top:${IY + 2}mm;font-size:8pt;color:#1f4e79"><b>票面参考框 ${invW} × ${num(invH)} mm</b>（宽 : 高 ≈ 1.5 : 1）</div>`);
  parts.push(`<div class="abs" style="left:${IX + 2}mm;top:${IY + 8}mm;width:${invW - 8}mm;font-size:7pt;color:#555;line-height:1.7">拼版时每张票印出来就这个大小（宽 ${invW}mm）<br>锚每格右下角，距格边 4.1mm<br>每格左上角另留 ${Number((pr.paste_box && pr.paste_box.width_mm) || 12)}×${Number((pr.paste_box && pr.paste_box.height_mm) || 15)}mm 空白当粘贴位（不印任何东西）</div>`);

  // 底部说明
  const lines = [
    "打印设置：WPS「纸张方向」选「横向」；「打印方式」选「实际大小 / 100%」；「页边距」保持默认不用改（别选「适合纸张 / 缩小以适应」）。",
    "量一量：① 标尺格应量到 100 × 50mm；② 中间十字应正好落在纸的中心（对折一下就能看出来）；③ 外框到纸的左右、上下的间距应对称。",
    "版心比 A4 小一圈是故意的：已经按这台打印机「右侧/下侧约 16.7mm 打不到 + 整体缩到 93.2%」做了补偿，全部墨迹都落在打得出来的区域里。"
  ];
  parts.push(`<div class="abs" style="left:${RX}mm;top:108mm;width:104mm;font-size:8pt;line-height:1.9;color:#1a1a1a">` +
    lines.map((s, i) => `<div>${i + 1}. ${s}</div>`).join("") + `</div>`);

  const g = (pr.grid) || { cols: 2, rows: 2 };
  const pb = pr.paste_box || {};
  parts.push(`<div class="abs" style="left:${RX}mm;top:164mm;width:104mm;font-size:7.5pt;color:#555;line-height:1.7">当前模板：A4 横向 ${g.cols}×${g.rows} ｜ 版心 ${R.w}×${R.h}（每格 ${num(R.cellW)}×${num(R.cellH)}，印出约 ${num(R.cellW * S)}×${num(R.cellH * S)}）｜ 票面宽 ${invW}mm（印出约 ${num(invW * S)}mm）｜ 粘贴位 左上 ${Number(pb.width_mm || 12)}×${Number(pb.height_mm || 15)}mm（不印） ｜ 裁剪线 ${Number((pr.cut_line && pr.cut_line.width_mm) || 0.2)}mm 虚线</div>`);
  parts.push(`<div class="abs" style="left:${RX}mm;top:181mm;width:104mm;font-size:6.5pt;color:#888">票搭子 · 试印校准页 ｜ 实测补偿 ×${S}、顶部锚 ${T0}mm、可打印边界 右 ${WPS_PRINT_CAL.clipRight} / 下 ${WPS_PRINT_CAL.clipBottom}mm</div>`);

  // 设计坐标（纸面） → PDF 坐标：pdf = (paper - T0) / S（横向围绕 148.5）
  const k = 1 / S;
  const tx = -(k - 1) * 148.5;
  const ty = -T0 * k;
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
<title>票搭子 · 试印校准页</title>
<style>${BASE_CSS}</style></head>
<body><div class="page"><div class="abs" style="left:0;top:0;width:297mm;height:210mm;transform-origin:0 0;transform:translate(${tx.toFixed(6)}mm,${ty.toFixed(6)}mm) scale(${k.toFixed(6)})">${parts.join("\n")}</div></div></body></html>`;
}

module.exports = { buildSampleHtml, buildCalibrationHtml, buildImposeFrameHtml, gridChrome, gridRect, SAFE_MM, CROSS_ARM, WPS_DEFAULT_MARGINS, WPS_PRINT_CAL, GRID_SPEC };
