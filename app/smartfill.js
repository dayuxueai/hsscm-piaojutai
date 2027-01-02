"use strict";

/**
 * 主体建档智能填写（v0.2.17，大鱼反馈「手动填太浪费时间」）：
 * 1) 粘贴文字（企查查/国家企业信用信息公示系统复制的文本）→ 解析
 * 2) 营业执照图片 → Windows 系统自带 OCR（main.js 出文字）→ 同一解析器
 * 解析结果只做「候选值」，必须由用户确认后才写进表单；已填过的字段默认不动。
 * 纯 Node，不依赖 Electron，方便单测。
 */

// 统一社会信用代码字符表（不含 I O S V Z）
const USCC_CHARS = "0123456789ABCDEFGHJKLMNPQRTUWXY";
const USCC_RE = new RegExp("[0-9A-HJ-NPQRTUWXY]{18}", "g");

function trim(v) { return String(v == null ? "" : v).trim(); }

function looksLikeOrgName(s) {
  return /(有限公司|有限责任公司|股份有限公司|集团有限公司|合伙企业|个体工商|集体所有制|全民所有制|经营部|服务中心|工作室|商店|商行|专业合作社|销售部|运输部)/.test(s) &&
    !/(法定代表人|社会信用代码|注册资本|成立日期|经营范围|住所|类型|日期|统一社会)/.test(s);
}

/** 从一段文本中找出最像「主体全称」的候选。 */
function pickName(text) {
  var t = trim(text).replace(/\r/g, "");
  var lines = t.split("\n").map(trim).filter(Boolean);
  // 1) 带标签行：名 称：XXX / 企业名称 XXX（OCR 糊串交给 extractCompanyName 兜底清洗）
  var m = t.match(/(?:企业名\s*称|名\s*称|名称)\s*[:：]?\s*([^\n]{4,60}?)(?=(?:类\s*型|类 型|统一社会|社\s*会\s*信\s*用|法定代表人|住\s*所|住所|经\s*营\s*场\s*所|注册资本|成\s*立\s*日\s*期|成 立日 期|经营范围|$))/);
  if (m && trim(m[1])) { var c1 = extractCompanyName(m[1]); if (c1) return c1; }
  // 2) 逐行找像公司名的
  for (var i = 0; i < lines.length; i++) {
    var l = lines[i];
    // 行内带标签前缀（OCR 常把「名 称」和值挤一行）
    var m2 = l.match(/^(?:企业名\s*称|名\s*称|名称)\s*[:：]?\s*(.{4,60})$/);
    if (m2) { var c2 = extractCompanyName(m2[1]); if (c2) return c2; }
    if (looksLikeOrgName(l) && l.length >= 6 && l.length <= 60 && !/[:：]/.test(l)) return extractCompanyName(l) || cleanName(l);
  }
  // 3) 整段里搜「XX有限公司」式片段
  var m3 = t.match(/([\u4e00-\u9fa5A-Za-z0-9（）()]{4,40}?(?:有限公司|有限责任公司|股份有限公司|集团有限公司|合伙企业|经营部|服务中心|工作室|商店|商行|厂|中心|经营店))/);
  if (m3) { var c3 = extractCompanyName(m3[1]); if (c3) return c3; return cleanName(m3[1]); }
  return "";
}
/** 公司名提取器（v0.2.19，修「各名称湖北汉塑管业集团有限公司型有限责任公司」类 OCR 糊串）：
 * 从一段值里剥掉标签残渣、括号附注，用「惰性前缀 + 公司后缀」取出最短的可信全称。 */
function extractCompanyName(seg) {
  var s = trim(seg)
    .replace(/[·•・]/g, "")
    .replace(/^[\u4e00-\u9fa5A-Za-z0-9]{0,4}?(?:企业名\s*称|名\s*称|名称)\s*[:：]?/, "")
    .replace(/^(?:企业名\s*称|名\s*称|名称)\s*[:：]?/, "")
    .replace(/^称\s*[:：]?/, ""); // OCR 会把「名称」糊成「名称称/各名称」
  s = s.split(/（|\(|[，,。；;、|]/)[0]; // 截掉括号附注/分隔符之后的内容
  s = s.replace(/(?:类型|公司类型|住所|经营场所|法定代表人|注册资本|成立日期|经营范围|统一社会|登记机关|营业期限|组成形式|登记状态|合伙期限).{0,60}$/, ""); // 截掉尾部标签糊串
  s = trim(s);
  var m = s.match(/^[\u4e00-\u9fa5A-Za-z0-9]{2,30}?(?:股份有限公司|有限责任公司|集团有限公司|有限公司|合伙企业|个体工商户|经营部|服务中心|商店|商行|经营店|厂|中心)/);
  if (m) return trim(m[0]);
  // 没匹配到后缀：整体不像公司名就别硬凑（返回空，宁缺勿错）
  return looksLikeOrgName(s) ? s : "";
}
function cleanName(s) {
  return trim(s).replace(/^(?:企业名\s*称|名\s*称|名称)\s*[:：]?/, "")
    .replace(/(统一社会信用代码|法定代表人|类型|住所|注册资本|成立日期|经营范围).*$/, "")
    .replace(/[:：]\s*$/, "").trim();
}

/** 统一社会信用代码：取唯一命中；多个命中则取与「统一社会信用代码」同行的那个，仍多个则取第一个并标注存疑。 */
function pickTaxId(text) {
  var t = trim(text).toUpperCase().replace(/\s+/g, " ");
  var labeled = t.match(/(?:统一社会信用代码|社\s*会\s*信\s*用\s*代\s*码|信用代码|注\s*册\s*号|注册号)\s*[:：]?\s*([0-9A-HJ-NPQRTUWXY]{18})/);
  if (labeled) return labeled[1];
  var all = t.match(USCC_RE) || [];
  var uniq = all.filter(function (x, i) { return all.indexOf(x) === i; });
  if (uniq.length === 1) return uniq[0];
  if (uniq.length > 1) return { ambiguous: uniq.slice(0, 4) }; // 存疑：让用户挑
  return "";
}

function pickLegalRep(text) {
  var m = trim(text).match(/(?:法定代表人|法\s*定\s*代\s*表\s*人|负责人|经\s*营\s*者|经营者|执\s*行\s*事\s*务\s*合\s*伙\s*人|投资人)\s*[:：]?\s*([\u4e00-\u9fa5·]{2,8})/);
  if (!m) return "";
  return m[1].replace(/(住所|地址|注册资本|成立日期|类型|统一社会|经营范围|登记机关|营业期限|电话|传真|邮箱|组成形式|从业人数).*$/, "");
}

function pickAddress(text) {
  var t = trim(text).replace(/\r/g, "");
  // 1) 整段非锚定匹配（OCR 常把全部内容挤一行）：标签后取到下一个标签词或行尾
  var lines = t.split("\n").map(trim).filter(Boolean);
  for (var li = 0; li < lines.length; li++) {
    var m0 = lines[li].match(/(?:企\s*业\s*住\s*所|住\s*所|住所|经\s*营\s*场\s*所|经营场所|注\s*册\s*地\s*址|注册地址)(?![:：]*\s*(?:类型|法定代表|注册资|成立))\s*[:：]?\s*(.{5,80}?)(?=(?:法定代表人|法\s*定\s*代\s*表\s*人|登记机关|登\s*记\s*机\s*关|成立日期|成\s*立\s*日\s*期|注册资本|注\s*册\s*资\s*本|经营范围|经\s*营\s*范\s*围|营业期限|组\s*成\s*形\s*式|电话|$))/);
    if (m0 && trim(m0[1])) return trim(m0[1]).replace(/[:：\s]+$/, "").replace(/[（(]+$/, "");
  }
  // 2) 带标签行
  for (var i = 0; i < lines.length; i++) {
    var m2 = lines[i].match(/^(?:企\s*业\s*住\s*所|住\s*所|住所|经\s*营\s*场\s*所|经营场所|注\s*册\s*地\s*址|注册地址|地\s*址|地址)\s*[:：]?\s*(.{5,80})$/);
    if (m2) return trim(m2[1]);
  }
  // 3) 无标签但像地址的行：须含行政区/道路词，且排除证件关键字行（注册号/执照/代码行）
  for (var j = 0; j < lines.length; j++) {
    var l = lines[j];
    if (/(省|市|区|县|镇|乡|街道|路|街|巷|楼|室|栋|幢|大道)/.test(l) && l.length >= 8 && l.length <= 80 &&
      !/(法定代表人|社会信用代码|注册号|统一社会|注册资本|成立日期|经营范围|热线|电话|网址|http|营业执照|营业期限)/.test(l) && !looksLikeOrgName(l) && !/[:：]/.test(l)) {
      return l;
    }
  }
  // 4) 整段运行式兜底（OCR 把执照全挤成一行、标签丢失）：行政区 + 道路 + 门牌
  var m4 = t.match(/[\u4e00-\u9fa5]{1,8}(?:省|市)[\u4e00-\u9fa5]{1,10}(?:区|县|旗|市)[\u4e00-\u9fa5]{0,15}?(?:镇|乡|路|街|大道|巷|村)[\u4e00-\u9fa5\d]{0,10}?\d{1,5}\s*号(?:[\u4e00-\u9fa5\d]{0,8}(?:栋|幢|号楼|层|室|院))?/);
  if (m4) return trim(m4[0]);
  // 5) 次级兜底：没有省/市前缀，但有区县 + 道路 + 门牌
  var m5 = t.match(/[\u4e00-\u9fa5]{2,10}(?:区|县|旗)[\u4e00-\u9fa5]{0,15}?(?:镇|乡|路|街|大道|巷|村)[\u4e00-\u9fa5\d]{0,10}?\d{1,5}\s*号/);
  if (m5) return trim(m5[0]);
  return "";
}

function pickPhone(text) {
  var m = trim(text).match(/(?:联系电话|电\s*话|电话|Tel|TEL)\s*[:：]?\s*(1[3-9]\d{9}|0\d{2,3}-?\d{7,8})/);
  return m ? m[1] : "";
}

/** 主入口：解析一段文本（粘贴的或 OCR 出来的），返回候选字段。
 * 预处理：Windows OCR 会在汉字间插空格（"武 汉 市"）→ 压掉汉字间空格，再解析。 */
function parseBizText(text) {
  var raw = trim(text).replace(/\r/g, "");
  var collapsed = raw.split("\n").map(function (l) {
    return l.replace(/([\u4e00-\u9fa5（）、，。：·])\s+(?=[\u4e00-\u9fa5（）、，。：·])/g, "$1");
  }).join("\n");
  var t = collapsed;
  var parsed = { name: pickName(t), tax_id: "", legal_rep: pickLegalRep(t), address: pickAddress(t), phone: pickPhone(t) };
  var tax = pickTaxId(t);
  parsed.tax_id = typeof tax === "string" ? tax : "";
  parsed.tax_ambiguous = tax && typeof tax === "object" ? tax.ambiguous : null;
  parsed.found_count = ["name", "tax_id", "legal_rep", "address", "phone"].filter(function (k) { return parsed[k]; }).length;
  return parsed;
}

/** 把候选填进实体对象。emptyOnly=true 时只填空字段（用户已填的不覆盖）；overwrite=true 时覆盖。
 * 返回 {filled:{key:value}, skipped:[keys], filledKeys:[keys]}。 */
function applyParsed(entity, parsed, opts) {
  opts = opts || {};
  var e = entity || {};
  var keys = ["name", "tax_id", "legal_rep", "address", "phone"];
  var filled = {}, skipped = [], filledKeys = [];
  keys.forEach(function (k) {
    var v = parsed[k];
    if (!v) return;
    var old = trim(e[k]);
    if (old && !opts.overwrite) { skipped.push(k); return; }
    if (old === v) { skipped.push(k); return; }
    e[k] = v;
    filled[k] = v;
    filledKeys.push(k);
  });
  return { filled: filled, skipped: skipped, filledKeys: filledKeys };
}

module.exports = { parseBizText, applyParsed, pickTaxId, pickName, pickLegalRep, pickAddress, pickPhone, USCC_CHARS };
