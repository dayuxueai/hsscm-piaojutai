"use strict";

/**
 * v0.2 打印管家：把「已入账」的真实票据按批次拼成 A4 横向 2×2 版式 PDF。
 *
 * 做法（设计稿 13.1：排版前置到 PDF 拼版）：
 *   1. 选票：票据箱里 status=booked 的票，按「空间 + 批次(归发生月 YYYY-MM)」归拢；
 *   2. 版面骨架：每页由 print_html.buildImposeFrameHtml 出一张「只有格线/十字」的 HTML，
 *      主进程 printToPDF 成单页 A4 横向 PDF（页面干净，不印粘贴位、不印任何备注/角标）；
 *   3. 贴票：pdf-lib 把每张票的 PDF 第 1 页（或 JPG/PNG，BMP 先转 PNG）按「票面宽、右下锚定」的
 *      毫米坐标画到骨架上——矢量缩放，不缩小（放不进格子时按比例缩到能放，并给出提示）。
 *
 * 版式口径（2027-01-01 定稿；13:53 大鱼改）：左上 25×15mm 纯留白（只参与防重叠校验，不印），
 * 票面下方不印任何备注/角标——只排版、单纯打印。
 * 2027-01-01 15:25 边距基准改为「WPS 默认页边距」：上3.98/左3.98/右4.02/下2.84 → 取最大 4.02 上取整 4.1mm，
 * 四边统一对称安全线（见 print_html.SAFE_MM）；票面距右/下 4.1mm、格内边距 4.1mm，所有墨迹 ≥4.1mm，
 * 打印时不用改 WPS 页边距（打印方式选「实际大小/100%」），中线 148.5/105 严格对称四等分。
 * 2027-01-01 19:20 大鱼改：默认票面宽 122→110mm（留白版：票面往右下、左/上留白 34.4/27.6mm，裁切中线 148.5/105 与四份大小不变），
 * 票面净距粘贴位底 0.47mm 不重叠；界面统一提醒「用默认边距打印 + 实际大小 100%」。
 * 2027-01-01 20:00 大鱼实印反馈（右边发票打到「月」就没了、下排掉「开票人」那一栏、横中线偏上约 5mm）：
 * 实测这台 Canon MG2500 在 WPS「横向 + 实际大小 100% + 默认页边距」下，整页被等比缩到 0.9323 且靠上排，
 * 纸右边/下边各 16.7mm 打不到 → 改为「版心缩进 + 预补偿」：四格版心 272×182（每格 136×91）、中心 148.5/109.45，
 * 票面宽 105mm（定版，2027-01-01 20:52）右下锚定，印出来版心 x21.7~275.3 / y20.2~189.9、中线仍在纸中线 148.5/105（详见 print_html.GRID_SPEC）。
 */

const fs = require("fs");
const zlib = require("zlib");
const pdfLib = require("pdf-lib");
const { PDFDocument } = pdfLib;
const PH = require("./print_html");
const PL = require("./profile");
const IB = require("./inbox");

const MM2PT = 72 / 25.4;
const STATUS_BOOKED = "booked";

/* ---------------- 批次 / 序号 ---------------- */

function batchOf(t) {
  const d = t && t.fields && t.fields.invoice_date;
  return /^\d{4}-\d{2}/.test(d || "") ? d.slice(0, 7) : "未定";
}

/** 序号：1–20 ①..⑳，21–35 ㉑..㉟，再往后 (36)…（明细表、书签用同一个序号；打印拼版不印序号） */
function seqLabel(n) {
  if (n >= 1 && n <= 20) return String.fromCharCode(0x2460 + n - 1);
  if (n >= 21 && n <= 35) return String.fromCharCode(0x3251 + n - 21);
  return "(" + n + ")";
}

function spaceName(key) {
  if (key === "personal") return "个人报销";
  if (key === "company") return "一人公司";
  return key || "";
}

/** 已入账票据按「空间 + 批次」分桶，供界面选批次 */
function buckets(tickets) {
  const map = new Map();
  for (const t of tickets || []) {
    if (!t || t.status !== STATUS_BOOKED) continue;
    const space = t.space || "未知";
    const month = batchOf(t);
    const key = space + "|" + month;
    let b = map.get(key);
    if (!b) { b = { space, spaceName: spaceName(space), month, count: 0, printable: 0, amount: 0, missing: 0 }; map.set(key, b); }
    b.count++;
    b.amount += Number((t.fields && t.fields.amount_total) || 0);
    if (t.file && t.file.sha256) b.printable++; else b.missing++;
  }
  const out = Array.from(map.values());
  out.sort((a, b) => (a.month === b.month ? String(a.space).localeCompare(String(b.space)) : String(b.month).localeCompare(String(a.month))));
  return out;
}

function selectBatch(tickets, space, month) {
  const list = (tickets || []).filter((t) => t && t.status === STATUS_BOOKED && (t.space || "未知") === space && batchOf(t) === month);
  list.sort((a, b) => {
    const ka = ((a.fields.invoice_date || "9999") + "|" + (a.booked_at || "") + "|" + a.id);
    const kb = ((b.fields.invoice_date || "9999") + "|" + (b.booked_at || "") + "|" + b.id);
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  });
  return list;
}

/* ---------------- 尺寸识别（PDF / JPG / PNG / BMP） ---------------- */

/**
 * 读 PDF 第 1 页的「实际可见票面框」：有 /CropBox 就按 CropBox（与 MediaBox 求交），没有就是整页。
 * 为什么：有些电子发票（例如网页「打印为 PDF」存的）页面是整张 A4，票面本体靠 /CropBox 框出来；
 * pdf-lib 默认按 MediaBox 整页贴图，会把整张 A4 缩进格子里，票面就缩成很小一块（2027-01-01 实测发现）。
 * 返回 { width, height, crop:{left,bottom,right,top}, cropped }
 */
async function pdfFirstPageBox(bytes) {
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
  const p = doc.getPage(0);
  const mb = p.getMediaBox();
  let cb = null;
  try { cb = p.getCropBox(); } catch (e) { cb = null; }
  let x0 = mb.x, y0 = mb.y, x1 = mb.x + mb.width, y1 = mb.y + mb.height;
  if (cb && cb.width > 1 && cb.height > 1) {
    const cx0 = Math.max(x0, cb.x), cy0 = Math.max(y0, cb.y);
    const cx1 = Math.min(x1, cb.x + cb.width), cy1 = Math.min(y1, cb.y + cb.height);
    if (cx1 - cx0 > 1 && cy1 - cy0 > 1) { x0 = cx0; y0 = cy0; x1 = cx1; y1 = cy1; }
  }
  const cropped = Math.abs((x1 - x0) - mb.width) > 0.5 || Math.abs((y1 - y0) - mb.height) > 0.5 || Math.abs(x0 - mb.x) > 0.5 || Math.abs(y0 - mb.y) > 0.5;
  return { width: x1 - x0, height: y1 - y0, crop: { left: x0, bottom: y0, right: x1, top: y1 }, cropped };
}

async function pdfFirstPageSize(bytes) {
  const b = await pdfFirstPageBox(bytes);
  return { width: b.width, height: b.height };
}

function jpegSize(buf) {
  const b = Buffer.from(buf);
  if (b[0] !== 0xff || b[1] !== 0xd8) throw new Error("不是 JPG 文件");
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) { i++; continue; }
    const marker = b[i + 1];
    // SOF0..SOF15（排除 DHT c4 / JPG c8 / DAC cc）
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      const h = b.readUInt16BE(i + 5), w = b.readUInt16BE(i + 7);
      if (w > 0 && h > 0) return { width: w, height: h };
    }
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
    const len = b.readUInt16BE(i + 2);
    if (len < 2) break;
    i += 2 + len;
  }
  throw new Error("读不出 JPG 尺寸");
}

function pngSize(buf) {
  const b = Buffer.from(buf);
  if (b.length < 24 || b.readUInt32BE(0) !== 0x89504e47) throw new Error("不是 PNG 文件");
  const w = b.readUInt32BE(16), h = b.readUInt32BE(20);
  if (!(w > 0 && h > 0)) throw new Error("读不出 PNG 尺寸");
  return { width: w, height: h };
}

function bmpInfo(buf) {
  const b = Buffer.from(buf);
  if (b.length < 54 || b[0] !== 0x42 || b[1] !== 0x4d) throw new Error("不是 BMP 文件");
  const dataOffset = b.readUInt32LE(10);
  const w = b.readInt32LE(18);
  const hRaw = b.readInt32LE(22); // 负 = 自上而下
  const bpp = b.readUInt16LE(28);
  const compression = b.readUInt32LE(30);
  if (w <= 0 || hRaw === 0 || (bpp !== 24 && bpp !== 32) || compression !== 0) throw new Error("只认 24/32 位未压缩 BMP");
  return { width: w, height: Math.abs(hRaw), topDown: hRaw < 0, bpp, dataOffset };
}

/* 最小 PNG 编码（RGBA 8bit），给 BMP 转 PNG 用 */
let CRC_TABLE = null;
function crc32(buf) {
  if (!CRC_TABLE) {
    CRC_TABLE = new Uint32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; CRC_TABLE[n] = c >>> 0; }
  }
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td), 0);
  return Buffer.concat([len, td, crc]);
}
function encodePng(width, height, rgba) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0;
    rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  }
  return Buffer.concat([sig, pngChunk("IHDR", ihdr), pngChunk("IDAT", zlib.deflateSync(raw)), pngChunk("IEND", Buffer.alloc(0))]);
}
function bmpToPng(buf) {
  const info = bmpInfo(buf);
  const b = Buffer.from(buf);
  const { width, height, bpp, dataOffset, topDown } = info;
  const stride = Math.floor((bpp * width + 31) / 32) * 4;
  const rgba = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    const srcY = topDown ? y : height - 1 - y;
    const row = dataOffset + srcY * stride;
    for (let x = 0; x < width; x++) {
      const p = row + x * (bpp / 8);
      const o = (y * width + x) * 4;
      rgba[o] = b[p + 2]; rgba[o + 1] = b[p + 1]; rgba[o + 2] = b[p]; rgba[o + 3] = bpp === 32 ? b[p + 3] : 255;
    }
  }
  return encodePng(width, height, rgba);
}

/* ---------------- 版面几何 ---------------- */

/**
 * 给每张票定坐标（单位 mm，原点左上）。
 * items: [{ seq, batch, purpose, amount, aspect }]，aspect = 宽/高。
 */
function computeLayout(print, items) {
  const pr = print || {};
  const page = pr.page_mm || { width: 297, height: 210 };
  // 2027-01-01 20:00 可打印区补偿版：四格版心 = PH.gridRect（272×182、中心 148.5 / 109.45，每格 136×91）；
  // 不再用整张 A4 当版心（整张 A4 的右边/下边 16.7mm 打印机打不到、WPS 还会缩到 0.9323 且偏上）。
  const R = PH.gridRect(pr);
  const cols = R.cols, rows = R.rows;
  const perPage = cols * rows;
  const cellW = R.cellW, cellH = R.cellH;
  const pad = Number(pr.cell_padding_mm == null ? PH.SAFE_MM : pr.cell_padding_mm);
  const inv = pr.invoice || {};
  const baseW = Number(inv.width_mm || 105);
  const offR = Number(inv.offset_right_mm == null ? PH.SAFE_MM : inv.offset_right_mm);
  const offB = Number(inv.offset_bottom_mm == null ? PH.SAFE_MM : inv.offset_bottom_mm);
  const pb = pr.paste_box || {};
  const corner = pb.corner === "top-right" ? "top-right" : "top-left";
  const bw = Number(pb.width_mm || 0), bh = Number(pb.height_mm || 0);
  // 票面可用范围 = 格内扣掉右下偏移与安全边（4.1）。左上粘贴位只在「横向真的撞上」时才冲突（见下方 inter 校验），
  // 不再像旧版那样无条件把粘贴位高度从可用高度里扣掉——定版 105mm 票面靠横向错开粘贴位（净距 0.8mm）
  const maxH = cellH - offB - pad;
  const maxW = cellW - offR - pad;

  const placed = [];
  const warnings = [];
  let overlapErr = null;
  if (maxH < 10) return { ok: false, errors: ["格子放不下票面：扣除下边距和安全边后可用高度只剩 " + Math.max(0, maxH).toFixed(1) + "mm（请改模板）"], warnings, placed: [], pages: 1, perPage, cols, rows, page, cellW, cellH, pad };
  if (maxW < 20) return { ok: false, errors: ["格子放不下票面：扣除右边距后可用宽度只剩 " + Math.max(0, maxW).toFixed(1) + "mm（请调小票面宽度或改模板）"], warnings, placed: [], pages: 1, perPage, cols, rows, page, cellW, cellH, pad };
  items.forEach((it, i) => {
    const a = it.aspect > 0 ? it.aspect : 1.5;
    let w = baseW, h = w / a, scaled = false;
    if (h > maxH) { h = maxH; w = h * a; scaled = true; }
    if (w > maxW) { w = maxW; h = w / a; scaled = true; }
    if (scaled) warnings.push(it.seq + "：这张票的长宽比（" + a.toFixed(2) + " : 1）放不进 " + baseW + "mm 宽 × " + maxH.toFixed(1) + "mm 高的票面区，已按比例缩到 " + w.toFixed(1) + "×" + h.toFixed(1) + "mm 才没超出格内可用范围");
    const pageIdx = Math.floor(i / perPage), k = i % perPage;
    const r = Math.floor(k / cols), c = k % cols;
    const ox = R.x + c * cellW, oy = R.y + r * cellH;
    const x = ox + cellW - offR - w;
    const y = oy + cellH - offB - h;
    const pbox = corner === "top-right"
      ? { x1: ox + cellW - pad - bw, y1: oy + pad, x2: ox + cellW - pad, y2: oy + pad + bh }
      : { x1: ox + pad, y1: oy + pad, x2: ox + pad + bw, y2: oy + pad + bh };
    const invBox = { x1: x, y1: y, x2: x + w, y2: y + h };
    // 容差 0.001mm：票面正好缩到可用高度（贴粘贴位底/安全线）时，浮点可能差 1e-14 被误判成重叠
    const EPS = 0.001;
    const inter = !(invBox.x2 <= pbox.x1 + EPS || invBox.x1 >= pbox.x2 - EPS || invBox.y2 <= pbox.y1 + EPS || invBox.y1 >= pbox.y2 - EPS);
    if (inter) overlapErr = "第 " + (i + 1) + " 张（" + it.seq + "）的票面框会压到" + (corner === "top-right" ? "右上" : "左上") + "粘贴位（" + bw + "×" + bh + "mm）：不允许出图，请调小票面宽度或粘贴位尺寸";
    const inside = invBox.x1 >= ox + pad - 0.001 && invBox.x2 <= ox + cellW - pad + 0.001 &&
                   invBox.y1 >= oy + pad - 0.001 && invBox.y2 <= oy + cellH - pad + 0.001;
    if (!inside) overlapErr = "第 " + (i + 1) + " 张（" + it.seq + "）的票面超出格内边距（" + w.toFixed(1) + "×" + h.toFixed(1) + "mm）：请调小票面宽度";
    placed.push(Object.assign({}, it, { page: pageIdx, cell: k, x, y, w, h }));
  });
  const pages = Math.max(1, Math.ceil(Math.max(1, items.length) / perPage));
  if (overlapErr) return { ok: false, errors: [overlapErr], warnings, placed, pages, perPage, cols, rows, page, cellW, cellH, pad };
  return { ok: true, errors: [], warnings, placed, pages, perPage, cols, rows, page, cellW, cellH, pad };
}

/* ---------------- 选票 + 识别（plan） ---------------- */

/**
 * getBytes(ticket) → Buffer | null（由主进程读 userData/inbox_files/…）
 * 返回 { ok, items, skipped, layout, warnings }
 */
async function plan(opts) {
  const profile = opts.profile || {};
  const pr = profile.print || {};
  const lc = PL.layoutCheck(pr);
  if (!lc.ok) return { ok: false, errors: lc.errors, items: [], skipped: [] };
  const list = selectBatch(opts.tickets, opts.space, opts.month);
  if (!list.length) return { ok: false, error: "这个批次没有已入账的票据", items: [], skipped: [] };

  const items = [], skipped = [];
  for (let i = 0; i < list.length; i++) {
    const t = list[i];
    const seqNo = i + 1, seq = seqLabel(seqNo);
    const fileName = (t.file && t.file.name) || "（没有原件）";
    if (!t.file || !t.file.sha256) { skipped.push({ id: t.id, seqNo, seq, name: fileName, reason: "没有挂原始文件（照片/PDF），打不了" }); continue; }
    let bytes = null;
    try { bytes = opts.getBytes ? opts.getBytes(t) : null; } catch (e) { bytes = null; }
    if (!bytes) { skipped.push({ id: t.id, seqNo, seq, name: fileName, reason: "原始文件不在了（可能被移走或删了）" }); continue; }
    const ext = String(t.file.ext || "").toLowerCase();
    let kind = null, aspect = 0, outBytes = bytes, cropBox = null;
    try {
      if (ext === "pdf") {
        // 按 CropBox 算实际票面尺寸（坏文件/加密读不了在这里就抛错，早报错）
        const box = await pdfFirstPageBox(bytes);
        kind = "pdf"; aspect = box.width / box.height;
        if (box.cropped) cropBox = box.crop;
      } else if (ext === "jpg" || ext === "jpeg") {
        const s = jpegSize(bytes); kind = "jpg"; aspect = s.width / s.height;
      } else if (ext === "png") {
        const s = pngSize(bytes); kind = "png"; aspect = s.width / s.height;
      } else if (ext === "bmp") {
        const s = bmpInfo(bytes); kind = "png"; outBytes = bmpToPng(bytes); aspect = s.width / s.height;
      } else {
        skipped.push({ id: t.id, seqNo, seq, name: fileName, reason: "不认识的文件格式 ." + ext }); continue;
      }
    } catch (e) {
      skipped.push({ id: t.id, seqNo, seq, name: fileName, reason: "文件打不开：" + String((e && e.message) || e).slice(0, 80) }); continue;
    }
    items.push({
      ticketId: t.id, seqNo, seq, batch: batchOf(t),
      purpose: (t.fields && t.fields.purpose) || "未填用途",
      amount: IB.money((t.fields && t.fields.amount_total) || 0),
      aspect, kind, bytes: outBytes, ext, cropBox
    });
  }
  if (!items.length) return { ok: false, error: "这个批次的票都缺原始文件，没有能拼版的票", items: [], skipped };
  const lay = computeLayout(pr, items);
  if (!lay.ok) return { ok: false, errors: lay.errors, warnings: lay.warnings || [], skipped, items: [] };
  return { ok: true, items, skipped, layout: lay, warnings: lay.warnings || [] };
}

/* ---------------- 贴票（pdf-lib） ---------------- */

async function stamp(framePdfs, layout) {
  const out = await PDFDocument.create();
  for (const buf of framePdfs) {
    const src = await PDFDocument.load(buf, { updateMetadata: false });
    const pages = await out.copyPages(src, [0]);
    out.addPage(pages[0]);
  }
  const pages = out.getPages();
  for (const it of layout.placed) {
    const page = pages[it.page];
    if (!page) throw new Error("拼版页数对不上（第 " + (it.page + 1) + " 页不存在）");
    const ph = page.getHeight();
    const draw = { x: it.x * MM2PT, y: ph - (it.y + it.h) * MM2PT, width: it.w * MM2PT, height: it.h * MM2PT };
    if (it.kind === "pdf") {
      const src = await PDFDocument.load(it.bytes, { ignoreEncryption: true, updateMetadata: false });
      // 有 CropBox 的票：按 CropBox 裁出票面本体再贴（不然整张 A4 缩进格子，票面只剩一小块）
      const emb = await out.embedPage(src.getPage(0), it.cropBox || undefined);
      page.drawPage(emb, draw);
    } else if (it.kind === "jpg") {
      const img = await out.embedJpg(it.bytes);
      page.drawImage(img, draw);
    } else if (it.kind === "png") {
      const img = await out.embedPng(it.bytes);
      page.drawImage(img, draw);
    } else {
      throw new Error("不认识的票面类型：" + it.kind);
    }
  }
  return await out.save();
}

/**
 * 出一份真实票据拼版 PDF。
 * opts: { profile, tickets, space, month, getBytes, frameToPdf(html) → {ok, buf}, outFile }
 * 返回 { ok, path, pages, placed:[{seq,batch,purpose,amount,page}], skipped, warnings, size }
 */
async function impose(opts) {
  const p = await plan(opts);
  if (!p.ok) return { ok: false, error: p.error, errors: p.errors, skipped: p.skipped || [] };
  const lay = p.layout;
  const pr = (opts.profile && opts.profile.print) || {};
  const framePdfs = [];
  for (let pg = 0; pg < lay.pages; pg++) {
    const labels = new Array(lay.perPage).fill(null);
    for (const it of lay.placed) {
      if (it.page !== pg) continue;
      labels[it.cell] = { seq: it.seq, batch: it.batch, purpose: it.purpose, amount: it.amount };
    }
    const html = PH.buildImposeFrameHtml(pr, labels);
    const r = await opts.frameToPdf(html);
    if (!r || !r.ok) return { ok: false, error: "拼版骨架生成失败：" + ((r && r.error) || "printToPDF 出错") };
    framePdfs.push(r.buf);
  }
  let bytes;
  try { bytes = await stamp(framePdfs, lay); } catch (e) { return { ok: false, error: "贴票失败：" + String((e && e.message) || e).slice(0, 160) }; }
  try {
    fs.mkdirSync(require("path").dirname(opts.outFile), { recursive: true });
    fs.writeFileSync(opts.outFile, bytes);
  } catch (e) { return { ok: false, error: "写入失败：" + String((e && e.message) || e) }; }
  return {
    ok: true, path: opts.outFile, size: bytes.length, pages: lay.pages, warnings: p.warnings || [],
    skipped: p.skipped || [],
    placed: lay.placed.map((x) => ({ ticketId: x.ticketId, seq: x.seq, batch: x.batch, purpose: x.purpose, amount: x.amount, page: x.page + 1, cell: x.cell + 1, w_mm: Math.round(x.w * 10) / 10, h_mm: Math.round(x.h * 10) / 10 }))
  };
}

module.exports = {
  MM2PT, batchOf, seqLabel, buckets, selectBatch,
  pdfFirstPageSize, pdfFirstPageBox, jpegSize, pngSize, bmpInfo, bmpToPng, encodePng,
  computeLayout, plan, stamp, impose
};
