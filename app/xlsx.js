"use strict";

/**
 * 极简 xlsx 写出器（不引第三方依赖）：
 *   只支持单工作表、内联字符串、数字、简单样式（表头加粗、金额格式 #,##0.00）、列宽、首行冻结。
 *   用 ZIP 「存储（不压缩）」方式打包，Excel / WPS / openpyxl 都能正常打开。
 *
 * buildXlsx({ sheetName, columns:[{ header, width, type? }], rows:[[v,...]], freezeHeader })
 *   - 单元格值：null/undefined → 空；number → 数字；string → 文本；{ v, bold } 可单独加粗
 *   - columns[i].type === "money" 的列按数字写入并套 #,##0.00 格式（不是数字则按文本写）
 */

function escXml(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    // XML 1.0 不允许的控制字符
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, " ");
}

function colName(n) { // 1 -> A
  let s = "";
  while (n > 0) { const r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); }
  return s;
}

/* ---------- CRC32 + ZIP（store） ---------- */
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

function dosDateTime(d) {
  const time = ((d.getHours() & 31) << 11) | ((d.getMinutes() & 63) << 5) | ((Math.floor(d.getSeconds() / 2)) & 31);
  const date = (((d.getFullYear() - 1980) & 127) << 9) | (((d.getMonth() + 1) & 15) << 5) | (d.getDate() & 31);
  return { time, date };
}

function zipStore(entries, when) {
  const dt = dosDateTime(when || new Date());
  const locals = [], centrals = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, "utf8");
    const data = Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data, "utf8");
    const crc = crc32(data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);      // version needed
    lh.writeUInt16LE(0x0800, 6);  // UTF-8 文件名
    lh.writeUInt16LE(0, 8);       // store
    lh.writeUInt16LE(dt.time, 10);
    lh.writeUInt16LE(dt.date, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(data.length, 18);
    lh.writeUInt32LE(data.length, 22);
    lh.writeUInt16LE(name.length, 26);
    lh.writeUInt16LE(0, 28);
    locals.push(lh, name, data);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);      // made by
    ch.writeUInt16LE(20, 6);      // needed
    ch.writeUInt16LE(0x0800, 8);
    ch.writeUInt16LE(0, 10);
    ch.writeUInt16LE(dt.time, 12);
    ch.writeUInt16LE(dt.date, 14);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(data.length, 20);
    ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(name.length, 28);
    ch.writeUInt16LE(0, 30);      // extra
    ch.writeUInt16LE(0, 32);      // comment
    ch.writeUInt16LE(0, 34);      // disk
    ch.writeUInt16LE(0, 36);      // internal attr
    ch.writeUInt32LE(0, 38);      // external attr
    ch.writeUInt32LE(offset, 42);
    centrals.push(ch, name);
    offset += lh.length + name.length + data.length;
  }
  const centralBuf = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([Buffer.concat(locals), centralBuf, end]);
}

/* ---------- 工作表 XML ---------- */
function cellXml(ref, val, styleIdx, money) {
  if (val == null || val === "") return "";
  let v = val, bold = false;
  if (typeof val === "object" && !(val instanceof Date)) { v = val.v; bold = !!val.bold; }
  if (typeof v === "number" && isFinite(v)) {
    const s = money ? 2 : (bold ? 1 : 0);
    return '<c r="' + ref + '" s="' + s + '"><v>' + v + "</v></c>";
  }
  const txt = escXml(v);
  if (txt === "") return "";
  const s = bold ? 1 : 0;
  return '<c r="' + ref + '" t="inlineStr" s="' + s + '"><is><t xml:space="preserve">' + txt + "</t></is></c>";
}

function sheetXml(opts) {
  const cols = opts.columns || [];
  const rows = opts.rows || [];
  const nCol = cols.length;
  const lastRef = colName(Math.max(1, nCol)) + (rows.length + 1);
  let colsXml = "<cols>";
  for (let i = 0; i < nCol; i++) {
    const w = Number(cols[i].width) || 14;
    colsXml += '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' + w + '" customWidth="1"/>';
  }
  colsXml += "</cols>";

  let body = "";
  // 表头
  body += '<row r="1">';
  for (let i = 0; i < nCol; i++) body += cellXml(colName(i + 1) + "1", { v: cols[i].header, bold: true }, 1, false);
  body += "</row>";
  // 数据
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r] || [];
    const rn = r + 2;
    body += '<row r="' + rn + '">';
    for (let i = 0; i < nCol; i++) {
      const c = cols[i];
      body += cellXml(colName(i + 1) + rn, row[i], 0, c.type === "money");
    }
    body += "</row>";
  }

  const pane = opts.freezeHeader === false ? "" :
    '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>';

  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<dimension ref="A1:' + lastRef + '"/>' +
    '<sheetViews><sheetView workbookViewId="0">' + pane + '</sheetView></sheetViews>' +
    '<sheetFormatPr defaultRowHeight="15"/>' +
    colsXml +
    "<sheetData>" + body + "</sheetData>" +
    '<pageMargins left="0.5" right="0.5" top="0.6" bottom="0.6" header="0.3" footer="0.3"/>' +
    "</worksheet>";
}

const STYLES_XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
  '<fonts count="2"><font><sz val="11"/><name val="宋体"/><family val="3"/></font><font><b/><sz val="11"/><name val="宋体"/><family val="3"/></font></fonts>' +
  '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>' +
  '<fill><patternFill patternType="solid"><fgColor rgb="FFF2F4F7"/><bgColor indexed="64"/></patternFill></fill></fills>' +
  '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
  '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
  '<cellXfs count="3">' +
  '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
  '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>' +
  '<xf numFmtId="4" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
  "</cellXfs>" +
  '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
  "</styleSheet>";

function buildXlsx(opts) {
  const o = opts || {};
  const sheetName = String(o.sheetName || "Sheet1").replace(/[\\\/\?\*\[\]:]/g, " ").slice(0, 31) || "Sheet1";
  const now = o.when || new Date();
  const iso = now.toISOString().replace(/\.\d+Z$/, "Z");
  const entries = [
    {
      name: "[Content_Types].xml",
      data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
        '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
        '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
        "</Types>"
    },
    {
      name: "_rels/.rels",
      data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
        "</Relationships>"
    },
    {
      name: "xl/workbook.xml",
      data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
        '<sheets><sheet name="' + escXml(sheetName) + '" sheetId="1" r:id="rId1"/></sheets>' +
        "</workbook>"
    },
    {
      name: "xl/_rels/workbook.xml.rels",
      data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
        '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
        "</Relationships>"
    },
    { name: "xl/styles.xml", data: STYLES_XML },
    { name: "xl/worksheets/sheet1.xml", data: sheetXml(o) }
  ];
  if (o.docProps) {
    // 备用：工作簿属性（当前未用）
  }
  return zipStore(entries, now);
}

/* ---------- xlsx 读入（只读取第一张表；支持 store 与 deflate） ---------- */
const zlib = require("zlib");

function unescXml(s) {
  return String(s == null ? "" : s)
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(parseInt(d, 10)))
    .replace(/&amp;/g, "&");
}

function colIndex(ref) {
  const m = /^([A-Za-z]+)/.exec(String(ref || ""));
  if (!m) return -1;
  let n = 0;
  for (const ch of m[1].toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

function zipRead(buf) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf || "");
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 65557); i--) {
    if (b.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("不是有效的 xlsx（找不到 ZIP 尾）");
  const count = b.readUInt16LE(eocd + 10);
  let p = b.readUInt32LE(eocd + 16);
  const files = {};
  for (let i = 0; i < count; i++) {
    if (p + 46 > b.length || b.readUInt32LE(p) !== 0x02014b50) break;
    const method = b.readUInt16LE(p + 10);
    const csize = b.readUInt32LE(p + 20);
    const nlen = b.readUInt16LE(p + 28);
    const elen = b.readUInt16LE(p + 30);
    const clen = b.readUInt16LE(p + 32);
    const lho = b.readUInt32LE(p + 42);
    const name = b.slice(p + 46, p + 46 + nlen).toString("utf8");
    if (lho + 30 <= b.length && b.readUInt32LE(lho) === 0x04034b50) {
      const ln = b.readUInt16LE(lho + 26), le = b.readUInt16LE(lho + 28);
      const start = lho + 30 + ln + le;
      const raw = b.slice(start, start + csize);
      try {
        files[name] = method === 8 ? zlib.inflateRawSync(raw) : Buffer.from(raw);
      } catch (e) {}
    }
    p += 46 + nlen + elen + clen;
  }
  return files;
}

function parseSharedStrings(xml) {
  const out = [];
  const re = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  let m;
  while ((m = re.exec(xml || ""))) {
    const parts = [];
    const tre = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
    let tm;
    while ((tm = tre.exec(m[1]))) parts.push(unescXml(tm[1]));
    out.push(parts.join(""));
  }
  return out;
}

function parseSheet(xml, shared) {
  const rows = [];
  const rre = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
  let rm;
  while ((rm = rre.exec(xml || ""))) {
    const cells = [];
    const cre = /<c\b([^>]*)>([\s\S]*?)<\/c>|<c\b([^>]*)\/>/g;
    let cm;
    while ((cm = cre.exec(rm[1]))) {
      const attrs = cm[1] || cm[3] || "";
      const inner = cm[2] || "";
      const ref = /r="([^"]+)"/.exec(attrs);
      const idx = colIndex(ref ? ref[1] : "");
      if (idx < 0) continue;
      const type = /t="([^"]+)"/.exec(attrs);
      const t = type ? type[1] : "n";
      let v = "";
      if (t === "inlineStr") {
        const tre = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
        let tm, parts = [];
        while ((tm = tre.exec(inner))) parts.push(unescXml(tm[1]));
        v = parts.join("");
      } else {
        const ve = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(inner);
        const raw = ve ? unescXml(ve[1]) : "";
        if (t === "s") v = shared[parseInt(raw, 10)] == null ? "" : shared[parseInt(raw, 10)];
        else if (t === "b") v = raw === "1" ? "TRUE" : "FALSE";
        else v = raw;
      }
      cells[idx] = v;
    }
    rows.push(cells);
  }
  return rows;
}

/** 读 xlsx 第一张表 → 二维数组（空单元格为空字符串） */
function readXlsx(buf) {
  const files = zipRead(buf);
  const shared = files["xl/sharedStrings.xml"] ? parseSharedStrings(files["xl/sharedStrings.xml"].toString("utf8")) : [];
  let sheet = "xl/worksheets/sheet1.xml";
  const rels = files["xl/_rels/workbook.xml.rels"];
  if (rels) {
    const m = /Target="([^"]*worksheets\/[^"]+\.xml)"/.exec(rels.toString("utf8"));
    if (m) sheet = "xl/" + m[1].replace(/^\/?xl\//, "");
  }
  if (!files[sheet]) {
    const k = Object.keys(files).find((x) => /^xl\/worksheets\/[^/]+\.xml$/.test(x));
    if (k) sheet = k;
  }
  if (!files[sheet]) throw new Error("xlsx 里没有工作表");
  return parseSheet(files[sheet].toString("utf8"), shared);
}

module.exports = { buildXlsx, readXlsx, crc32, colName, escXml };
