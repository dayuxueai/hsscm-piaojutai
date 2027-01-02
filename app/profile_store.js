"use strict";

/**
 * 配置存储：%APPDATA%/票搭子/profile.json（每个用户一份，本机保存，不上传）。
 * 纯 Node，不依赖 Electron，方便单测。
 */

const fs = require("fs");
const path = require("path");
const R = require("./profile");

function storePath(dir) {
  return path.join(dir, "profile.json");
}

/** 读取配置。没有文件 → { ok:true, profile:null }；文件坏了/校验不过 → ok:false + 逐条原因。 */
function loadProfile(dir) {
  try {
    const p = storePath(dir);
    if (!fs.existsSync(p)) return { ok: true, profile: null, errors: [], warnings: [] };
    const txt = fs.readFileSync(p, "utf8");
    const r = R.parseImport(txt);
    if (!r.ok) return { ok: false, profile: null, errors: r.errors || [], warnings: r.warnings || [] };
    return { ok: true, profile: r.profile, errors: [], warnings: r.warnings || [] };
  } catch (e) {
    return { ok: false, profile: null, errors: [{ path: "", message: "读取配置失败：" + (e.message || e) }], warnings: [] };
  }
}

/** 校验 → 写入（先写临时文件再改名，避免写一半断电把配置写坏）。
 * v0.2.17：写入前把当前 profile.json 复制为 profile.backup.json（自动备份，小白不用手动导出）。 */
function saveProfile(dir, profile) {
  const v = R.validateProfile(profile);
  if (!v.ok) return { ok: false, errors: v.errors, warnings: v.warnings || [] };
  const p = Object.assign({}, profile, { updated_at: new Date().toISOString() });
  try {
    fs.mkdirSync(dir, { recursive: true });
    const dst = storePath(dir);
    const bak = backupPath(dir);
    try { if (fs.existsSync(dst)) fs.copyFileSync(dst, bak); } catch (e) { /* 备份失败不阻塞保存 */ }
    const tmp = dst + ".tmp";
    fs.writeFileSync(tmp, R.serialize(p), "utf8");
    try {
      fs.renameSync(tmp, dst);
    } catch (e) {
      fs.writeFileSync(dst, R.serialize(p), "utf8");
      try { fs.unlinkSync(tmp); } catch (e2) {}
    }
    return { ok: true, profile: p, errors: [], warnings: v.warnings || [] };
  } catch (e) {
    return { ok: false, errors: [{ path: "", message: "保存配置失败：" + (e.message || e) }], warnings: v.warnings || [] };
  }
}

function backupPath(dir) {
  return path.join(dir, "profile.backup.json");
}

/** 自动备份信息：有没有、什么时候备份的（取备份文件里 updated_at）。 */
function backupInfo(dir) {
  try {
    const p = backupPath(dir);
    if (!fs.existsSync(p)) return { ok: true, exists: false };
    const txt = fs.readFileSync(p, "utf8");
    const r = R.parseImport(txt);
    if (!r.ok) return { ok: true, exists: false };
    return { ok: true, exists: true, updated_at: (r.profile && r.profile.updated_at) || "", label: (r.profile && r.profile.label) || "" };
  } catch (e) {
    return { ok: true, exists: false };
  }
}

/** 恢复自动备份：读 profile.backup.json → 校验 → 写回 profile.json（备份本身保留）。 */
function restoreBackup(dir) {
  try {
    const p = backupPath(dir);
    if (!fs.existsSync(p)) return { ok: false, errors: [{ path: "", message: "还没有自动备份可恢复。" }] };
    const txt = fs.readFileSync(p, "utf8");
    const r = R.parseImport(txt);
    if (!r.ok) return { ok: false, errors: r.errors || [{ path: "", message: "备份文件校验不过。" }] };
    const cur = fs.existsSync(storePath(dir)) ? fs.readFileSync(storePath(dir), "utf8") : "";
    try { if (cur) fs.writeFileSync(backupPath(dir) + ".prev", cur, "utf8"); } catch (e) {}
    const w = saveProfile(dir, r.profile);
    if (!w.ok) return w;
    return { ok: true, profile: w.profile, warnings: w.warnings || [] };
  } catch (e) {
    return { ok: false, errors: [{ path: "", message: "恢复备份失败：" + (e.message || e) }] };
  }
}

/** 恢复通用预设：只清配置，不动其它任何数据（设计稿 R51：二次确认由界面负责）。 */
function resetProfile(dir) {
  try { fs.unlinkSync(storePath(dir)); } catch (e) {}
  return { ok: true };
}

module.exports = { storePath, loadProfile, saveProfile, resetProfile, backupPath, backupInfo, restoreBackup };
