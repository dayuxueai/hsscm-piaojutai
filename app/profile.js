"use strict";

/**
 * 配置层：校验、归一化、导入导出（纯函数，不依赖 Electron，方便单测与构建期检查）。
 * 配置包 = 某个用户自己的主体档案 / 两空间词表 / 打印参数 / 阈值；产品只带 presets.js 的通用预设。
 */

const P = require("./presets.js");
const PH = require("./print_html.js");

const USCC_CHARS = "0123456789ABCDEFGHJKLMNPQRTUWXY";
const USCC_WEIGHTS = [1, 3, 9, 27, 19, 26, 16, 17, 20, 29, 25, 13, 8, 24, 10, 30, 28];

/** 统一社会信用代码（18 位）国标校验位校验。返回 { ok, error? } */
function checkUscc(raw) {
  const code = String(raw == null ? "" : raw).trim().toUpperCase();
  if (!code) return { ok: false, error: "税号为空" };
  if (code.length !== 18) return { ok: false, error: "税号应为 18 位，现在是 " + code.length + " 位" };
  for (const ch of code) {
    if (USCC_CHARS.indexOf(ch) < 0) return { ok: false, error: "税号含有不该出现的字符：" + ch };
  }
  let sum = 0;
  for (let i = 0; i < 17; i++) sum += USCC_CHARS.indexOf(code[i]) * USCC_WEIGHTS[i];
  const expect = USCC_CHARS[(31 - (sum % 31)) % 31];
  if (expect !== code[17]) return { ok: false, error: "税号校验位不对（末位应为 " + expect + "），请核对营业执照" };
  return { ok: true };
}

function normalizeCode(v) {
  return String(v == null ? "" : v).trim().toUpperCase();
}

/** 打印排版几何校验：票面框 ∩ 粘贴位框 必须为空（设计稿 13.3 防重叠校验）。 */
function layoutCheck(print) {
  const errors = [];
  const warnings = [];
  const pr = print && typeof print === "object" ? print : {};
  const cols = pr.grid && pr.grid.cols, rows = pr.grid && pr.grid.rows;
  const page = pr.page_mm || {};
  const inv = pr.invoice || {};
  const box = pr.paste_box || {};
  const pad = Number(pr.cell_padding_mm || 0);
  const corner = box.corner === "top-right" ? "top-right" : "top-left";
  const cornerName = corner === "top-right" ? "右上" : "左上";
  if (!(cols >= 1 && rows >= 1)) return { ok: false, errors: ["行列必须 ≥ 1"], warnings, cells: [] };
  if (!(page.width > 0 && page.height > 0)) return { ok: false, errors: ["纸型尺寸不合法"], warnings, cells: [] };

  // 2027-01-01 20:00 可打印区补偿版：格子的实际几何取 PH.gridRect（版心 272×182 居中，每格 136×91），
  // 不是整张 A4 四等分（整张 A4 的右边/下边 16.7mm 打不到，WPS 还会缩到 0.9323 并偏上）。
  const R = PH.gridRect({ grid: { cols, rows } });
  const cellW = R.cellW, cellH = R.cellH;
  const invW = Number(inv.width_mm);
  const aspect = Number(inv.aspect);
  if (!(invW > 0) || !(aspect > 0)) errors.push("票面宽度/比例必须大于 0");
  const invH = invW / aspect;
  const cells = [];
  let overlap = false;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const ox = R.x + c * cellW, oy = R.y + r * cellH;
      // 票面：锚右下（距右 offset_right，距下 offset_bottom）
      const invRight = ox + cellW - Number(inv.offset_right_mm || 0);
      const invBottom = oy + cellH - Number(inv.offset_bottom_mm || 0);
      const invBox = { x1: invRight - invW, y1: invBottom - invH, x2: invRight, y2: invBottom };
      // 粘贴位：默认左上角（距上/左各 pad），corner=top-right 时贴右上
      const bw = Number(box.width_mm || 0), bh = Number(box.height_mm || 0);
      const pbox = corner === "top-right"
        ? { x1: ox + cellW - pad - bw, y1: oy + pad, x2: ox + cellW - pad, y2: oy + pad + bh }
        : { x1: ox + pad, y1: oy + pad, x2: ox + pad + bw, y2: oy + pad + bh };
      // 容差 0.001mm：贴边（如 122.7mm 上限、票顶正好贴粘贴位底）不算重叠
      const inter = !(invBox.x2 <= pbox.x1 + 0.001 || invBox.x1 >= pbox.x2 - 0.001 || invBox.y2 <= pbox.y1 + 0.001 || invBox.y1 >= pbox.y2 - 0.001);
      const inside = invBox.x1 >= ox + pad - 0.001 && invBox.x2 <= ox + cellW - pad + 0.001 &&
                     invBox.y1 >= oy + pad - 0.001 && invBox.y2 <= oy + cellH - pad + 0.001;
      if (inter) overlap = true;
      if (!inter) {
        // 票面顶边与粘贴位底边之间的净距提醒阈值（print.paste_warn_mm，默认 0.4mm）：
        // 2027-01-01 20:00 补偿版：版心 136×89、票面 100mm → 到粘贴位（25×15）横向净距 2.8mm（纵向票面顶 38.68 已高过粘贴位底 39.55，靠横向错开）
        const warnMm = pr.paste_warn_mm == null ? 0.4 : Number(pr.paste_warn_mm);
        const clearance = Math.min(
          Math.abs(invBox.y1 - pbox.y2),
          corner === "top-right" ? Math.abs(pbox.x1 - invBox.x2) : Math.abs(pbox.x2 - invBox.x1)
        );
        if (clearance < warnMm - 1e-9) {
          warnings.push("第 " + (r * cols + c + 1) + " 格：票面与" + cornerName + "粘贴位只隔 " + clearance.toFixed(1) + "mm（未重叠，但余量很小；试印后建议微调票面宽度或粘贴位）");
        }
      }
      if (!inside) errors.push("第 " + (r * cols + c + 1) + " 格：票面超出格内边距（票面 " +
        invW.toFixed(1) + "×" + invH.toFixed(1) + "mm，格内可用 " + (cellW - pad * 2).toFixed(1) + "×" + (cellH - pad * 2).toFixed(1) + "mm）");
      cells.push({ index: r * cols + c + 1, cell: { x: ox, y: oy, w: cellW, h: cellH }, inv: invBox, paste: pbox, overlap: inter });
    }
  }
  if (overlap) errors.push("票面与" + cornerName + "粘贴位重叠（" + (box.width_mm || 0) + "×" + (box.height_mm || 0) + "mm）：不允许出图，请调小票面宽度或粘贴位尺寸");
  return { ok: errors.length === 0, errors, warnings: Array.from(new Set(warnings)), cells };
}

/** 校验配置包。返回 { ok, errors: [{ path, message }], warnings: [...] } */
function validateProfile(p) {
  const errors = [];
  const warnings = [];
  const E = (path, message) => errors.push({ path, message });
  const W = (path, message) => warnings.push({ path, message });

  if (!p || typeof p !== "object") return { ok: false, errors: [{ path: "", message: "配置包不是 JSON 对象" }], warnings };
  if (p.schema_version !== P.SCHEMA_VERSION) {
    E("schema_version", "配置包版本不兼容：需要 " + P.SCHEMA_VERSION + "，收到 " + String(p.schema_version));
    return { ok: false, errors, warnings };
  }
  if (!p.spaces || typeof p.spaces !== "object") {
    E("spaces", "缺少 spaces");
    return { ok: false, errors, warnings };
  }
  let enabledCount = 0;
  for (const key of P.SPACE_KEYS) {
    const sp = p.spaces[key];
    const base = "spaces." + key;
    if (!sp || typeof sp !== "object") { E(base, "缺少空间「" + P.SPACE_NAMES[key] + "」"); continue; }
    if (sp.enabled) enabledCount++;
    const ent = sp.entity;
    if (!ent || typeof ent !== "object") { E(base + ".entity", "缺少主体档案"); continue; }
    if (sp.enabled) {
      if (!String(ent.name || "").trim()) E(base + ".entity.name", "启用「" + P.SPACE_NAMES[key] + "」就必须填主体全称（营业执照上的名字）");
      const uc = checkUscc(ent.tax_id);
      if (!uc.ok) E(base + ".entity.tax_id", uc.error);
    } else if (String(ent.tax_id || "").trim()) {
      const uc = checkUscc(ent.tax_id);
      if (!uc.ok) E(base + ".entity.tax_id", uc.error);
    }
    if (Array.isArray(ent.banks)) {
      ent.banks.forEach((b, i) => {
        if (!b || typeof b !== "object") { E(base + ".entity.banks[" + i + "]", "开户行记录格式不对"); return; }
        if (!String(b.bank || "").trim()) E(base + ".entity.banks[" + i + "].bank", "开户行名称不能为空");
        if (!String(b.account || "").trim()) E(base + ".entity.banks[" + i + "].account", "账号不能为空");
      });
    } else if (ent.banks !== undefined) {
      E(base + ".entity.banks", "banks 应为数组");
    }
    if (!Array.isArray(sp.purposes) || sp.purposes.length === 0) {
      E(base + ".purposes", "用途词表至少要有一项");
    } else {
      const seen = new Set();
      for (const it of sp.purposes) {
        if (typeof it !== "string" || !it.trim()) { E(base + ".purposes", "用途词条必须是非空文字"); continue; }
        if (seen.has(it)) W(base + ".purposes", "用途重复：" + it);
        seen.add(it);
      }
      if (Array.isArray(sp.top_purposes)) {
        for (const t of sp.top_purposes) {
          if (seen.size && !seen.has(t)) W(base + ".top_purposes", "置顶项不在词表里：" + t);
        }
      } else E(base + ".top_purposes", "top_purposes 应为数组");
    }
    const maxChars = sp.note && sp.note.max_chars;
    if (!(Number.isInteger(maxChars) && maxChars >= 10 && maxChars <= 200)) {
      E(base + ".note.max_chars", "备注上限应为 10–200 之间的整数（默认 80 汉字）");
    }
  }
  if (enabledCount === 0) E("spaces", "两个空间至少要启用一个（个人报销 / 一人公司）");

  if (!Array.isArray(p.ticket_types) || p.ticket_types.length === 0) E("ticket_types", "票种至少留一项（可用「其他票据」兜底）");
  if (!p.print || typeof p.print !== "object") {
    E("print", "缺少打印模板");
  } else {
    const lc = layoutCheck(p.print);
    for (const m of lc.errors) E("print", m);
    for (const m of lc.warnings) W("print", m);
    if (p.print.orientation !== "landscape") W("print.orientation", "默认模板按 A4 横向设计；改成纵向时请确认粘贴位与票面不重叠");
  }
  if (!p.thresholds || typeof p.thresholds !== "object") E("thresholds", "缺少阈值配置");
  return { ok: errors.length === 0, errors, warnings };
}

/** 解析导入的配置包文本（R50：版本不兼容或校验不过 → 拒绝并逐条说明）。 */
function parseImport(text) {
  let obj;
  try {
    obj = JSON.parse(String(text || ""));
  } catch (e) {
    return { ok: false, errors: [{ path: "", message: "不是合法的 JSON 文件：" + e.message }], warnings: [] };
  }
  const v = validateProfile(obj);
  return v.ok ? { ok: true, profile: obj, errors: [], warnings: v.warnings } : v;
}

/** 导出：带格式版本，可直接存的 JSON 文本。 */
function serialize(profile) {
  return JSON.stringify(profile, null, 2);
}

module.exports = { checkUscc, normalizeCode, layoutCheck, validateProfile, parseImport, serialize };
