"use strict";

/**
 * 文件夹批量投递·自动过筛（v0.2.19，大鱼 2027-01-02 反馈「操作太复杂了，比用户自己贴票还要费时费力」）：
 * 指定一个文件夹 → 逐个文件取文字（PDF 走内置 pdf.js 文本层；图片走 Windows 自带 OCR，由 main 注入回调）
 * → 三层过筛：
 *   ① 是不是软件要的票据（内容信号：发票号码 / 价税合计 / 监制章 …）
 *   ② 主体对不对（购方名称 / 税号 与配置的主体比对；报销人、车牌号等关键信息暂留在 note）
 *   ③ 是什么类型的发票（票种猜测，归到默认六类票种）
 * → 归类统计，逐文件给结论；要不要入票据箱由用户勾选决定，不自动入。
 * 纯 Node 模块（除懒加载 vendor/pdfjs），方便单测；PDF 提取器可注入替换，测试不打真 PDF。
 */

const path = require("path");
const fs = require("fs");

const IMG_EXT = [".png", ".jpg", ".jpeg", ".bmp", ".webp"];
const PDF_EXT = [".pdf"];
const MAX_FILE = 30 * 1024 * 1024;
const MAX_PDF_PAGES = 4; // 数电票/普票都只有 1 页，多取几页兜底；防超大 PDF 拖死
const MAX_FILES = 200;   // 一次最多扫 200 个文件，防手滑选了整个网盘

let pdfjsLib = null;
function loadPdfjs() {
  if (!pdfjsLib) pdfjsLib = require("./vendor/pdfjs/pdf.js");
  return pdfjsLib;
}

/** PDF 文本层提取（vendor pdf.js，纯 Node 可跑；无文本层的扫描件返回空串）。 */
async function extractPdfText(file, maxPages) {
  const pdfjs = loadPdfjs();
  const data = new Uint8Array(fs.readFileSync(file));
  const doc = await pdfjs.getDocument({ data, useSystemFonts: true, isEvalSupported: false }).promise;
  const n = Math.min(doc.numPages, maxPages || MAX_PDF_PAGES);
  let text = "";
  for (let i = 1; i <= n; i++) {
    const page = await doc.getPage(i);
    const c = await page.getTextContent();
    text += c.items.map(function (x) { return x.str; }).join("\n") + "\n";
  }
  return text;
}

/** 文本规范化：压掉汉字间空格（OCR 通病）、去掉逐项拼接的多余空行。 */
function normText(t) {
  return String(t || "").replace(/\r/g, "\n").split("\n").map(function (l) {
    return l.replace(/([\u4e00-\u9fa5（）、，。：·])\s+(?=[\u4e00-\u9fa5（）、，。：·])/g, "$1").trim();
  }).filter(Boolean).join("\n");
}

/* ---------------- 票面要素提取 ---------------- */
const PLATE_RE = /[京津沪渝冀晋蒙辽吉黑苏浙皖闽赣鲁豫鄂湘粤桂琼川贵云藏陕甘青宁新使领][A-HJ-NP-Z]·?[A-HJ-NP-Z0-9]{4,5}[A-HJ-NP-Z0-9挂学警港澳]/;

function grabAfter(text, labelRe, stopRe) {
  var m = text.match(labelRe);
  if (!m) return "";
  var seg = text.slice(m.index + m[0].length);
  var cut = seg.search(stopRe || /(?:销\s*售\s*方|销\s*方|卖\s*方|备\s*注|发\s*票\s*号\s*码|开\s*票\s*日\s*期|价\s*税\s*合\s*计|合\s*计|税\s*额|项\s*目|经\s*营\s*范\s*围|\n|$)/);
  if (cut > 0) seg = seg.slice(0, cut);
  else if (cut === 0) seg = "";
  return seg.replace(/[:：\s]*$/, "").trim();
}

function pickInvoiceNo(text) {
  // 数电票 20 位发票号码 / 老版 8 位号码，带标签优先
  var m = text.match(/(?:发\s*票\s*号\s*码|Invoice\s*Number|票\s*号)\s*[:：]?\s*([0-9]{8,25})/);
  if (m) return m[1];
  var all = text.match(/\b[0-9]{20}\b/g) || [];
  var uniq = all.filter(function (x, i) { return all.indexOf(x) === i; });
  return uniq.length ? uniq[0] : "";
}

function pickInvoiceDate(text) {
  var m = text.match(/(?:开\s*票\s*日\s*期|Date|日\s*期)\s*[:：]?\s*(\d{4})\s*[年\-\/.]\s*(\d{1,2})\s*[月\-\/.]\s*(\d{1,2})/);
  if (m) return m[1] + "-" + String(Number(m[2])).padStart(2, "0") + "-" + String(Number(m[3])).padStart(2, "0");
  m = text.match(/(\d{4})\s*[年\-\/.]\s*(\d{1,2})\s*[月\-\/.]\s*(\d{1,2})/);
  if (m) return m[1] + "-" + String(Number(m[2])).padStart(2, "0") + "-" + String(Number(m[3])).padStart(2, "0");
  return "";
}

function pickAmount(text) {
  // 数电票：价税合计（大写）… （小写）¥13560.00 ；老版：价税合计 ¥…；英文票：Total: CNY 13560.00；再兜底 ¥ 金额
  var m = text.match(/价\s*税\s*合\s*计[\s\S]{0,120}?[（(]\s*小\s*写\s*[）)]\s*[¥￥]?\s*([0-9][0-9,，]*(?:\.[0-9]{1,2})?)/);
  if (m) return m[1].replace(/[，,]/g, "");
  m = text.match(/价\s*税\s*合\s*计\s*[¥￥]\s*([0-9][0-9,，]*(?:\.[0-9]{1,2})?)/);
  if (m) return m[1].replace(/[，,]/g, "");
  m = text.match(/(?:total|合计)\s*[:：]?\s*(?:CNY|RMB|USD)?\s*([0-9][0-9,，]*(?:\.[0-9]{1,2})?)/i);
  if (m) return m[1].replace(/[，,]/g, "");
  m = text.match(/[¥￥]\s*([0-9][0-9,，]*(?:\.[0-9]{1,2})?)/);
  if (m) return m[1].replace(/[，,]/g, "");
  return "";
}

function pickParties(text) {
  // 数电票文本层按「购 名称/税号 … 销 名称/税号」顺序排布，
  // 必须以「销 …名称」为界分段截取，否则销方税号会被购方段误吞。
  var sellerAnchor = text.search(/销[售方]{0,3}\s*名\s*称|Seller\s*Name/);
  var buyerSeg = sellerAnchor >= 0 ? text.slice(0, sellerAnchor) : text;
  var sellerSeg = sellerAnchor >= 0 ? text.slice(sellerAnchor) : "";
  function one(seg, cn, en) {
    var name = "";
    var m = seg.match(new RegExp("(?:" + cn + "[买售方]{0,3}\\s*名\\s*称|" + cn + "\\s*名\\s*称|" + en + "\\s*Name)\\s*[:：]\\s*([^\\n]{4,60})"));
    if (m) name = m[1].trim();
    var tax = "";
    var m2 = seg.match(/(?:纳税人识别号|统一社会信用代码|Tax\s*ID)\s*[:：]\s*([0-9A-Z]{15,20})/);
    if (m2) tax = m2[1];
    return { name: name, tax: tax };
  }
  var buyer = one(buyerSeg, "购", "Buyer");
  var seller = one(sellerSeg, "销", "Seller");
  return { buyer: buyer, seller: seller };
}

/** 票种猜测：返回 {type: 预设票种名, raw: 命中的原文关键词}。 */
function guessTicketType(text) {
  var T = [
    { re: /火车票|铁路\s*电子客票|车\s*票/, type: "其他票据", raw: "火车票" },
    { re: /出租车|网约车/, type: "其他票据", raw: "出租车/网约车票" },
    { re: /航空运输|机票|行程单|登机牌/, type: "其他票据", raw: "航空/行程单" },
    { re: /通行费|过路费|收费公路|ETC/, type: "过路费票", raw: "通行费" },
    { re: /成品油|加油站|汽油|柴油|汽柴油/, type: "加油票", raw: "成品油/加油站" },
    { re: /住宿|酒店|宾馆/, type: "住宿票", raw: "住宿" },
    { re: /餐饮|餐费|伙食/, type: "餐饮票", raw: "餐饮" },
    { re: /增值税专用发票|（专用发票|\(专用发票/, type: "销售发票", raw: "专票" },
    { re: /电子发票[（(]普通发票|增值税普通发票|（普通发票|\(普通发票|数电票|电子发票|invoice/i, type: "销售发票", raw: "普票/数电票" },
    { re: /发\s*票/, type: "销售发票", raw: "发票" }
  ];
  for (var i = 0; i < T.length; i++) if (T[i].re.test(text)) return { type: T[i].type, raw: T[i].raw };
  return { type: "其他票据", raw: "" };
}

/** ① 是不是票据：内容信号打分（含火车票/客运/出租车这类非发票票证）。 */
function looksLikeInvoice(text) {
  var hits = 0;
  if (/发\s*票|监制章|数电票|增值税|电子客票|车\s*票|行程单|出租车|客运|航空运输|invoice|tax\s*invoice/i.test(text)) hits++;
  if (pickInvoiceNo(text) || /车票号|票\s*号|订单号|凭证号/.test(text)) hits++;
  if (/价\s*税\s*合\s*计|税\s*额|金\s*额|票\s*价|total|amount/i.test(text)) hits++;
  if (/购\s*买\s*方|销\s*售\s*方|购\s*方|销\s*方|纳税人识别号|统一社会信用代码|乘车人|席\s*别|座位号|buyer|seller/i.test(text)) hits++;
  return hits >= 2;
}

/** ② 主体比对：购方税号/名称 与配置主体比对。 */
function matchSubject(buyer, profiles) {
  var p = profiles || [];
  if (buyer && buyer.tax) {
    for (var i = 0; i < p.length; i++) {
      if (p[i].tax_id && String(p[i].tax_id).toUpperCase() === String(buyer.tax).toUpperCase()) return p[i].key;
    }
  }
  if (buyer && buyer.name) {
    for (var j = 0; j < p.length; j++) {
      if (p[j].name && buyer.name.indexOf(p[j].name) >= 0) return p[j].key;
      if (p[j].name && p[j].name.indexOf(buyer.name) >= 0) return p[j].key;
    }
  }
  return null;
}

/** 单文件分析（text 已规范化）。profiles: [{key,name,tax_id}] */
function analyzeInvoiceText(text, profiles) {
  var invoiceNo = pickInvoiceNo(text);
  var parties = pickParties(text);
  var buyer = parties.buyer, seller = parties.seller;
  var amount = pickAmount(text);
  var date = pickInvoiceDate(text);
  var type = guessTicketType(text);
  var plate = (text.match(PLATE_RE) || [""])[0] || "";
  // 主体方向：购方是我们 → 进项（我们采购收到的票）；销方是我们 → 销项（我们销售开出的票）
  var subjectBuyer = matchSubject(buyer, profiles);
  var subjectSeller = matchSubject(seller, profiles);
  var subject = subjectBuyer || subjectSeller;
  var direction = subjectBuyer ? "in" : (subjectSeller ? "out" : "");
  var isInvoice = looksLikeInvoice(text);
  var notes = [];
  if (plate) notes.push("车牌 " + plate);
  // 报销人姓名暂留：备注/摘要里常见「报销人：张三」或「报销人 张三」（OCR 压空格后连成串，截到下一个关键词）
  var mRep = text.match(/(?:报销人|经手人|出\s*差\s*人)\s*[:：]?\s*([\u4e00-\u9fa5]{2,4})/);
  if (mRep) {
    var rep = mRep[1];
    var cutAt = rep.search(/车牌|备注|号码|日期|时间|金额|出差|费用/);
    if (cutAt >= 2) rep = rep.slice(0, cutAt);
    notes.push("报销人 " + rep);
  }
  var fields = {
    ticket_type: type.type,
    invoice_no: invoiceNo,
    invoice_date: date,
    seller_name: seller.name,
    seller_tax: seller.tax,
    buyer_name: buyer.name,
    buyer_tax: buyer.tax,
    amount_total: amount,
    note: notes.join("；")
  };
  return {
    status: isInvoice ? "invoice" : "not_invoice",
    subject: subject,
    direction: direction,
    type_raw: type.raw,
    plate: plate,
    fields: fields
  };
}

/** 收集文件夹里的候选文件（递归 ≤3 层，跳过隐藏目录；上限 MAX_FILES）。 */
function collectFiles(dir) {
  var out = [];
  function walk(d, depth) {
    if (depth > 3 || out.length >= MAX_FILES) return;
    var entries;
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { return; }
    for (var i = 0; i < entries.length && out.length < MAX_FILES; i++) {
      var e = entries[i];
      if (e.name.charAt(0) === ".") continue;
      var full = path.join(d, e.name);
      if (e.isDirectory()) { walk(full, depth + 1); continue; }
      if (!e.isFile()) continue;
      var ext = path.extname(e.name).toLowerCase();
      if (IMG_EXT.indexOf(ext) < 0 && PDF_EXT.indexOf(ext) < 0) continue;
      var size = 0;
      try { size = fs.statSync(full).size; } catch (er) { continue; }
      if (size > MAX_FILE) continue;
      out.push({ file: full, ext: ext, size: size });
    }
  }
  walk(dir, 0);
  return out;
}

/** 收集候选路径：元素可以是文件或目录（目录递归 ≤3 层、跳过隐藏目录，上限 MAX_FILES）。 */
function collectPaths(paths) {
  var out = [];
  (paths || []).forEach(function (p0) {
    var p = String(p0 || "");
    if (!p) return;
    var st0 = null;
    try { st0 = fs.statSync(p); } catch (e) { return; }
    if (st0.isDirectory()) { out = out.concat(collectFiles(p)); return; }
    if (!st0.isFile()) return;
    var ext = path.extname(p).toLowerCase();
    if (IMG_EXT.indexOf(ext) < 0 && PDF_EXT.indexOf(ext) < 0) return;
    if (st0.size > MAX_FILE) return;
    out.push({ file: p, ext: ext, size: st0.size });
  });
  return out;
}

/**
 * 主入口：扫一组路径（文件或文件夹混合都行）。
 * opts: { ocrImage: async (path)=>({ok,text}|{ok:false,error}), onProgress: (done,total,name)=>void, folderLabel: 面板标题用的标签 }
 * 返回 { ok, folder, scanned, items:[{file,name,status,subject,direction,type_raw,plate,fields,error}], stats }
 */
async function scanPaths(paths, opts) {
  opts = opts || {};
  var profiles = opts.profiles || [];
  var onProgress = typeof opts.onProgress === "function" ? opts.onProgress : null;
  var files = collectPaths(paths);
  var items = [];
  for (var i = 0; i < files.length; i++) {
    var f = files[i];
    var name = path.basename(f.file);
    var item = { file: f.file, name: name, ext: f.ext.slice(1), status: "error", subject: null, direction: "", type_raw: "", plate: "", fields: null, error: "" };
    try {
      var text = "";
      if (f.ext === ".pdf") {
        text = await extractPdfText(f.file);
      } else {
        if (!opts.ocrImage) { item.status = "unreadable"; item.error = "图片识别不可用"; items.push(item); if (onProgress) { try { onProgress(i + 1, files.length, name); } catch (e2) {} } continue; }
        var r = await opts.ocrImage(f.file);
        text = r && r.ok ? (r.text || "") : "";
        if (!r || !r.ok) { item.status = "unreadable"; item.error = (r && r.error) || "识别失败"; items.push(item); if (onProgress) { try { onProgress(i + 1, files.length, name); } catch (e3) {} } continue; }
      }
      var t = normText(text);
      if (!t.trim()) { item.status = "unreadable"; item.error = "读不出文字（可能是扫描件 / 纯图 PDF）"; items.push(item); if (onProgress) { try { onProgress(i + 1, files.length, name); } catch (e4) {} } continue; }
      var a = analyzeInvoiceText(t, profiles);
      item.status = a.status;
      item.subject = a.subject;
      item.direction = a.direction;
      item.type_raw = a.type_raw;
      item.plate = a.plate;
      item.fields = a.fields;
      if (a.status === "invoice" && !a.subject) item.error = "与配置主体对不上（购、销双方都没匹配到）";
    } catch (e) {
      item.status = "error";
      item.error = String((e && e.message) || e);
    }
    items.push(item);
    if (onProgress) { try { onProgress(i + 1, files.length, name); } catch (e5) {} }
  }
  var stats = { total: items.length, invoices: 0, matched: 0, mismatched: 0, not_invoice: 0, unreadable: 0, errors: 0, by_subject: {}, by_direction: {}, by_type: {} };
  items.forEach(function (it) {
    if (it.status === "invoice") {
      stats.invoices++;
      if (it.subject) {
        stats.matched++;
        stats.by_subject[it.subject] = (stats.by_subject[it.subject] || 0) + 1;
        if (it.direction) stats.by_direction[it.direction] = (stats.by_direction[it.direction] || 0) + 1;
      }
      else stats.mismatched++;
      var ty = (it.fields && it.fields.ticket_type) || "其他票据";
      stats.by_type[ty] = (stats.by_type[ty] || 0) + 1;
    } else if (it.status === "not_invoice") stats.not_invoice++;
    else if (it.status === "unreadable") stats.unreadable++;
    else stats.errors++;
  });
  return { ok: true, folder: opts.folderLabel || String((paths && paths[0]) || ""), scanned: items.length, items: items, stats: stats };
}

/** 兼容旧签名：扫一个文件夹。 */
async function scanFolder(dirPath, opts) {
  return scanPaths([dirPath], opts);
}

module.exports = {
  IMG_EXT, PDF_EXT, MAX_FILES, MAX_FILE, PLATE_RE,
  extractPdfText, normText, collectFiles, collectPaths,
  pickInvoiceNo, pickInvoiceDate, pickAmount, pickParties, guessTicketType, looksLikeInvoice, matchSubject, analyzeInvoiceText, scanPaths, scanFolder
};
