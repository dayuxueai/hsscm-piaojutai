const { app, BrowserWindow, Menu, ipcMain, shell, screen, dialog } = require("electron");
const { execFile } = require("child_process");
const path = require("path");
const fs = require("fs");
const https = require("https");
const http = require("http");
const { URL } = require("url");
const fileConfig = require("./config");
const profileStore = require("./profile_store");
const smartfill = require("./smartfill");
const profileLib = require("./profile");
const presets = require("./presets");
const printHtml = require("./print_html");
const inbox = require("./inbox");
const printButler = require("./print_butler");
const ledger = require("./ledger");
const reconcile = require("./reconcile");
const report = require("./report");
const folderScan = require("./folder_scan");
const advance = require("./advance");

// 关闭硬件加速：办公类界面无需 GPU，也能避开部分机器/远程桌面下 GPU 进程起不来的问题
app.disableHardwareAcceleration();

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

let win = null;

function userConfig() {
  try {
    const p = path.join(app.getPath("userData"), "config.json");
    return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch (e) {
    return {};
  }
}

function cfg(key) {
  const u = userConfig();
  if (u && typeof u[key] === "string" && u[key]) return u[key];
  return fileConfig[key] || "";
}

function agent() {
  return "PiaoDaZi/" + app.getVersion();
}

/* ------------------------------ 登录态（本机加密保存，7 天记住） ------------------------------ */
// token 只留在主进程，不交给页面；落盘用 Windows 自带的 DPAPI（ProtectedData，CurrentUser 范围）加密：
// 密文只有当前这台电脑上的当前系统用户能解开，拷到别的机器/别的账户都是一堆乱码。
// （实测 Electron 45 的 safeStorage 在本机 Windows 10 上跨进程重启解不开，所以不走它。）
// 拿不到系统加密能力时只在内存里保留本次登录，绝不写明文文件。
let session = null; // { token, expires_at, user: { email, name } }
let sessionPersisted = false;

function dbgSession(msg) {
  if (!process.env.PIAODAZI_DEBUG) return;
  try {
    fs.mkdirSync(app.getPath("userData"), { recursive: true });
    fs.appendFileSync(path.join(app.getPath("userData"), "session-debug.log"), new Date().toISOString() + " " + msg + "\n");
  } catch (e) {}
}

function sessionFile() {
  return path.join(app.getPath("userData"), "session.dat");
}
function validSession(s) {
  return !!(s && typeof s.token === "string" && /^[a-f0-9]{64}$/.test(s.token) &&
    s.user && typeof s.user.email === "string" && s.user.email);
}
function normalizeSession(s) {
  return {
    token: s.token,
    expires_at: typeof s.expires_at === "string" ? s.expires_at : "",
    user: { email: s.user.email, name: typeof s.user.name === "string" ? s.user.name : "" }
  };
}

function psExe() {
  const root = process.env.SystemRoot || process.env.windir || "C:\\Windows";
  return path.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
}
function psRun(script, extraEnv) {
  return new Promise((resolve) => {
    try {
      const env = Object.assign({}, process.env, extraEnv || {});
      execFile(psExe(), ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script],
        { env, timeout: 20000, windowsHide: true, encoding: "utf8", maxBuffer: 64 * 1024 },
        (err, stdout) => resolve(err ? { ok: false, error: String(err.message || err).slice(0, 200) } : { ok: true, out: String(stdout || "") }));
    } catch (e) {
      resolve({ ok: false, error: String((e && e.message) || e).slice(0, 200) });
    }
  });
}
// DPAPI 加密：明文经环境变量传入（不进命令行），密文写到文件
function dpapiProtect(plainText, filePath) {
  const script = [
    "$ErrorActionPreference='Stop'",
    "Add-Type -AssemblyName System.Security",
    "$b=[Text.Encoding]::UTF8.GetBytes($env:PDZ_PLAIN)",
    "$p=[Security.Cryptography.ProtectedData]::Protect($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)",
    "[IO.File]::WriteAllBytes($env:PDZ_FILE,$p)"
  ].join("; ");
  return psRun(script, { PDZ_PLAIN: plainText, PDZ_FILE: filePath });
}
// DPAPI 解密：解出的 UTF-8 明文从标准输出取回（先强制控制台输出编码为 UTF-8，避免中文姓名乱码）
function dpapiUnprotect(filePath) {
  const script = [
    "$ErrorActionPreference='Stop'",
    "Add-Type -AssemblyName System.Security",
    "$p=[IO.File]::ReadAllBytes($env:PDZ_FILE)",
    "$b=[Security.Cryptography.ProtectedData]::Unprotect($p,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)",
    "[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)",
    "[Console]::Out.Write([Text.Encoding]::UTF8.GetString($b))"
  ].join("; ");
  return psRun(script, { PDZ_FILE: filePath });
}

let sessionReady = Promise.resolve();
function loadSession() {
  sessionReady = (async () => {
    session = null;
    sessionPersisted = false;
    try {
      const file = sessionFile();
      if (!fs.existsSync(file)) { dbgSession("load: no file"); return; }
      const r = await dpapiUnprotect(file);
      if (!r.ok) { dbgSession("load: dpapi fail " + r.error); return; }
      const s = JSON.parse(r.out);
      if (validSession(s)) {
        session = normalizeSession(s);
        sessionPersisted = true;
        dbgSession("load: ok email=" + session.user.email);
      } else {
        dbgSession("load: shape invalid");
      }
    } catch (e) {
      dbgSession("load: fail " + (e && e.message));
    }
  })();
  return sessionReady;
}
async function saveSession(s) {
  session = s;
  sessionPersisted = false;
  try {
    fs.mkdirSync(app.getPath("userData"), { recursive: true });
    const r = await dpapiProtect(JSON.stringify(s), sessionFile());
    sessionPersisted = !!r.ok;
    if (!r.ok) dbgSession("save: dpapi fail " + r.error);
  } catch (e) {
    sessionPersisted = false;
    dbgSession("save: fail " + (e && e.message));
  }
  return sessionPersisted;
}
function clearSession() {
  session = null;
  sessionPersisted = false;
  try { fs.unlinkSync(sessionFile()); } catch (e) {}
}
function sessionInfo() {
  if (!session || !session.token) return { loggedIn: false };
  return { loggedIn: true, user: session.user, expires_at: session.expires_at, persisted: sessionPersisted };
}

function apiBase() {
  return String(cfg("API_BASE") || "").replace(/\/+$/, "");
}
async function apiCall(method, pathname, body, timeoutMs, withAuth) {
  const base = apiBase();
  if (!base) return { ok: false, error: "not-open" };
  const headers = {};
  if (withAuth) {
    if (!session || !session.token) return { ok: false, error: "unauthorized" };
    headers.Authorization = "Bearer " + session.token;
  }
  if (method === "GET") return getJson(base + pathname, timeoutMs || 8000, headers);
  return postJson(base + pathname, body || {}, timeoutMs || 12000, headers);
}

function getJson(url, timeoutMs, extraHeaders) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (obj) => {
      if (!done) { done = true; resolve(obj); }
    };
    let u;
    try { u = new URL(url); } catch (e) { return finish({ ok: false, error: "bad-url" }); }
    const mod = u.protocol === "http:" ? http : https;
    const headers = Object.assign({ Accept: "application/json", "User-Agent": agent() }, extraHeaders || {});
    const req = mod.get(u, { headers }, (res) => {
      if (res.statusCode < 200 || res.statusCode >= 300) {
        res.resume();
        return finish({ ok: false, error: "http-" + res.statusCode });
      }
      let buf = "";
      let n = 0;
      res.setEncoding("utf8");
      res.on("data", (c) => {
        n += c.length;
        if (n > 200 * 1024) {
          req.destroy();
          finish({ ok: false, error: "too-large" });
        } else {
          buf += c;
        }
      });
      res.on("end", () => {
        try { finish({ ok: true, data: JSON.parse(buf) }); }
        catch (e) { finish({ ok: false, error: "bad-json" }); }
      });
    });
    req.setTimeout(timeoutMs, () => { req.destroy(); finish({ ok: false, error: "timeout" }); });
    req.on("error", () => finish({ ok: false, error: "net" }));
  });
}

function postJson(url, body, timeoutMs, extraHeaders) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (obj) => {
      if (!done) { done = true; resolve(obj); }
    };
    let u;
    try { u = new URL(url); } catch (e) { return finish({ ok: false, error: "bad-url" }); }
    const mod = u.protocol === "http:" ? http : https;
    const data = Buffer.from(JSON.stringify(body), "utf8");
    const req = mod.request(u, {
      method: "POST",
      headers: Object.assign({
        "Content-Type": "application/json; charset=utf-8",
        "Content-Length": data.length,
        "User-Agent": agent()
      }, extraHeaders || {})
    }, (res) => {
      let buf = "";
      res.setEncoding("utf8");
      res.on("data", (c) => { buf += c; });
      res.on("end", () => {
        let payload = null;
        try { payload = JSON.parse(buf); } catch (e) {}
        if (res.statusCode >= 200 && res.statusCode < 300) {
          finish({ ok: true, data: payload || {} });
        } else {
          finish({ ok: false, error: (payload && payload.error) || ("http-" + res.statusCode) });
        }
      });
    });
    req.setTimeout(timeoutMs, () => { req.destroy(); finish({ ok: false, error: "timeout" }); });
    req.on("error", () => finish({ ok: false, error: "net" }));
    req.write(data);
    req.end();
  });
}

function createWindow() {
  win = new BrowserWindow({
    width: 780,
    height: 660,
    minWidth: 700,
    minHeight: 560,
    show: false,
    backgroundColor: "#F2F4F2",
    title: "票搭子",
    icon: path.join(__dirname, "assets", "icon.ico"),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false
    }
  });

  // ready-to-show 正常时立刻显示；部分机器（远程桌面/显卡驱动特殊）事件不触发，1.5 秒后兜底显示
  let shown = false;
  const showWin = () => {
    if (shown || !win || win.isDestroyed()) return;
    shown = true;
    win.show();
  };
  win.once("ready-to-show", showWin);
  setTimeout(showWin, 1500);

  win.webContents.setWindowOpenHandler(({ url }) => {
    openExternal(url);
    return { action: "deny" };
  });
  win.loadFile(path.join(__dirname, "renderer", "index.html"));
  win.on("closed", () => { win = null; });
}

function openExternal(url) {
  try {
    const u = new URL(url);
    if (u.protocol === "http:" || u.protocol === "https:") {
      shell.openExternal(u.toString());
      return true;
    }
  } catch (e) {}
  return false;
}

function registerIpc() {
  ipcMain.on("app:version", (e) => { e.returnValue = app.getVersion(); });

  ipcMain.handle("feed:builtin", () => {
    try {
      const p = path.join(__dirname, "renderer", "feed.json");
      return { ok: true, data: JSON.parse(fs.readFileSync(p, "utf8")) };
    } catch (e) {
      return { ok: false, error: "no-builtin" };
    }
  });

  ipcMain.handle("feed:fetch", async () => {
    const url = cfg("FEED_URL");
    if (!url) return { ok: false, error: "no-url" };
    const r = await getJson(url, 3500);
    if (!r.ok) return r;
    const d = r.data;
    if (!d || typeof d !== "object" || (!d.update && !Array.isArray(d.ads))) {
      return { ok: false, error: "bad-feed" };
    }
    return r;
  });

  ipcMain.handle("apply:submit", async (e, payload) => {
    const base = cfg("API_BASE");
    if (!base) return { ok: false, error: "not-open" };
    const body = {
      email: payload && payload.email ? String(payload.email).slice(0, 120) : "",
      name: payload && payload.name ? String(payload.name).slice(0, 40) : "",
      purpose: payload && payload.purpose ? String(payload.purpose).slice(0, 100) : "",
      agree: !!(payload && payload.agree),
      client: "win/" + app.getVersion()
    };
    // 20 秒：服务端要同步发两封邮件（验证码 + 副本），留足时间
    return postJson(base.replace(/\/+$/, "") + "/api/apply", body, 20000);
  });

  ipcMain.handle("open-external", (e, url) => openExternal(url));

  /* ---------- 账号：验证码设密 / 登录 / 记住登录态 / 退出 ---------- */
  ipcMain.handle("auth:session", async () => {
    await sessionReady;
    return sessionInfo();
  });

  ipcMain.handle("auth:verify", async (e, payload) => {
    await sessionReady;
    const body = {
      email: payload && payload.email ? String(payload.email).trim().slice(0, 120) : "",
      code: payload && payload.code ? String(payload.code).trim().slice(0, 12) : "",
      password: payload && payload.password ? String(payload.password).slice(0, 128) : ""
    };
    const r = await apiCall("POST", "/api/verify", body, 15000, false);
    if (!r.ok) return r;
    const d = r.data || {};
    if (!d.token || !d.user) return { ok: false, error: "bad-response" };
    const persisted = await saveSession({
      token: String(d.token),
      expires_at: String(d.expires_at || ""),
      user: { email: String(d.user.email || body.email), name: String(d.user.name || "") }
    });
    return { ok: true, user: session.user, expires_at: session.expires_at, persisted: persisted };
  });

  ipcMain.handle("auth:login", async (e, payload) => {
    await sessionReady;
    const body = {
      email: payload && payload.email ? String(payload.email).trim().slice(0, 120) : "",
      password: payload && payload.password ? String(payload.password).slice(0, 128) : ""
    };
    const r = await apiCall("POST", "/api/login", body, 12000, false);
    if (!r.ok) return r;
    const d = r.data || {};
    if (!d.token || !d.user) return { ok: false, error: "bad-response" };
    const persisted = await saveSession({
      token: String(d.token),
      expires_at: String(d.expires_at || ""),
      user: { email: String(d.user.email || body.email), name: String(d.user.name || "") }
    });
    return { ok: true, user: session.user, expires_at: session.expires_at, persisted: persisted };
  });

  ipcMain.handle("auth:refresh", async () => {
    await sessionReady;
    if (!session || !session.token) return { ok: false, error: "unauthorized" };
    const r = await apiCall("GET", "/api/me", null, 7000, true);
    if (r.ok && r.data && r.data.user) {
      session.user = {
        email: String(r.data.user.email || session.user.email),
        name: String(r.data.user.name || session.user.name)
      };
      return { ok: true, user: session.user, persisted: sessionPersisted };
    }
    if (r.error === "http-401" || r.error === "unauthorized") {
      clearSession();
      return { ok: false, error: "unauthorized" };
    }
    // 断网 / 超时 / 服务端临时故障：保留本地登录态，按离线处理
    return { ok: false, error: r.error || "net" };
  });

  ipcMain.handle("auth:logout", async () => {
    await sessionReady;
    if (session && session.token) {
      try { await apiCall("POST", "/api/logout", {}, 5000, true); } catch (e) {}
    }
    clearSession();
    return { ok: true };
  });

  // 窗口随内容自适应高度（申请面板展开/收起时）
  ipcMain.on("win:fit", (e, h) => {
    const w = BrowserWindow.fromWebContents(e.sender);
    if (!w) return;
    let hh = Number(h) || 640;
    const work = screen.getDisplayMatching(w.getBounds()).workAreaSize;
    hh = Math.max(540, Math.min(hh, work.height - 40, 1040));
    const [cw] = w.getContentSize();
    w.setContentSize(cw, hh, false);
  });

  /* ---------- 配置层（v0.2）：读取 / 保存 / 导入 / 导出 / 税号校验 / 打印页 ---------- */
  ipcMain.handle("profile:presets", () => ({
    ok: true,
    presets: {
      SPACE_KEYS: presets.SPACE_KEYS,
      SPACE_NAMES: presets.SPACE_NAMES,
      SPACE_ROLE: presets.SPACE_ROLE,
      TICKET_TYPES: presets.TICKET_TYPES,
      PURPOSE_GROUPS: presets.PURPOSE_GROUPS,
      PURPOSE_POOL: presets.PURPOSE_POOL,
      GENERIC_TOP_PURPOSES: presets.GENERIC_TOP_PURPOSES,
      DEFAULT_NOTE: presets.DEFAULT_NOTE
    },
    defaultProfile: presets.defaultProfile()
  }));

  ipcMain.handle("profile:get", () => profileStore.loadProfile(profileDir()));
  ipcMain.handle("profile:save", (e, profile) => profileStore.saveProfile(profileDir(), profile));
  ipcMain.handle("profile:checkUscc", (e, code) => profileLib.checkUscc(code));
  ipcMain.handle("profile:reset", () => profileStore.resetProfile(profileDir()));
  ipcMain.handle("profile:backup-info", () => profileStore.backupInfo(profileDir()));
  ipcMain.handle("profile:restore-backup", () => profileStore.restoreBackup(profileDir()));

  // v0.2.22 双门分家：记住上次所在的门（ui.json 同步落盘——localStorage 延迟几秒才写盘，强杀/崩溃会丢）
  ipcMain.on("shell:get-space", (e) => {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(profileDir(), "ui.json"), "utf8"));
      e.returnValue = (j && (j.space === "company" || j.space === "personal")) ? j.space : "";
    } catch (er) { e.returnValue = ""; }
  });
  ipcMain.on("shell:set-space", (e, space) => {
    if (space !== "personal" && space !== "company") return;
    try { fs.writeFileSync(path.join(profileDir(), "ui.json"), JSON.stringify({ space: String(space), updated_at: new Date().toISOString() }), "utf8"); } catch (er) {}
  });

  // 主体建档智能填写（v0.2.17）：营业执照图片 → Windows 自带 OCR 出文字（零外部依赖）；缺中文语言包时提示走粘贴路线
  ipcMain.handle("smartfill:pick-image", async () => {
    const opts = { title: "选营业执照照片", filters: [{ name: "图片", extensions: ["png", "jpg", "jpeg", "bmp", "webp"] }], properties: ["openFile"] };
    const parent = win || BrowserWindow.getFocusedWindow() || null;
    const r = parent ? await dialog.showOpenDialog(parent, opts) : await dialog.showOpenDialog(opts);
    if (r.canceled || !r.filePaths || !r.filePaths[0]) return { ok: false, canceled: true };
    return { ok: true, path: r.filePaths[0] };
  });
  // OCR 公共函数（v0.2.19）：smartfill 与文件夹批量投递共用
  async function runOcr(imgPath) {
    try {
      if (!imgPath || !fs.existsSync(imgPath)) return { ok: false, error: "图片不存在或已被移动。" };
      const script = ["$ErrorActionPreference='Stop'","Add-Type -AssemblyName System.Runtime.WindowsRuntime","$null=[Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime]","$null=[Windows.Globalization.Language,Windows.Foundation,ContentType=WindowsRuntime]","$null=[Windows.Graphics.Imaging.BitmapDecoder,Windows.Graphics.Imaging,ContentType=WindowsRuntime]","$null=[Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime]","$null=[Windows.Storage.Streams.IRandomAccessStream,Windows.Storage.Streams,ContentType=WindowsRuntime]","$null=[Windows.Graphics.Imaging.SoftwareBitmap,Windows.Graphics.Imaging,ContentType=WindowsRuntime]","$null=[Windows.Media.Ocr.OcrResult,Windows.Media.Ocr,ContentType=WindowsRuntime]","$asTask=([System.WindowsRuntimeSystemExtensions].GetMethods()|?{$_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'})[0]","function Await($o,$t){$m=$asTask.MakeGenericMethod($t);$n=$m.Invoke($null,@($o));$n.Wait(-1)|Out-Null;$n.Result}","$eng=[Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()","if(!$eng){Write-Output 'ERR:no-ocr-pack';exit}","$f=Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($env:PDZ_IMG)) ([Windows.Storage.StorageFile])","$s=Await $f.OpenAsync([Windows.Storage.FileAccessMode]::Read) ([Windows.Storage.Streams.IRandomAccessStream])","$dec=Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($s)) ([Windows.Graphics.Imaging.BitmapDecoder])","$bmp=Await $dec.GetSoftwareBitmapAsync() ([Windows.Graphics.Imaging.SoftwareBitmap])","$res=Await $eng.RecognizeAsync($bmp) ([Windows.Media.Ocr.OcrResult])","[Console]::OutputEncoding=[Text.Encoding]::UTF8","Write-Output $res.Text"].join("; ");
      const out = await psRun(script, { PDZ_IMG: imgPath });
      if (!out.ok) return { ok: false, error: "系统识别没跑起来：" + out.error };
      const t = String(out.out || "").trim();
      if (!t) return { ok: false, error: "图里没认出文字。换个更清晰的照片，或走「粘贴文字」那条路。" };
      if (/^ERR:no-ocr-pack/.test(t)) return { ok: false, error: "这台 Windows 缺中文识别语言包（设置 → 时间和语言 → 语言，加「中文」后重启电脑）。也可以直接用「粘贴文字」那条路。" };
      return { ok: true, text: t };
    } catch (er) { return { ok: false, error: "识别失败：" + (er.message || er) }; }
  }
  ipcMain.handle("smartfill:ocr", async (e, imgPath) => runOcr(imgPath));
  ipcMain.handle("smartfill:parse", (e, text) => ({ ok: true, parsed: smartfill.parseBizText(String(text || "")) }));

  /* ---------- 投递票据·统一入口（v0.2.20：选文件直接收下 + 选文件夹自动过筛，合并原两个按钮）---------- */
  ipcMain.handle("folder_scan:pick", async () => {
    // 仅供自动化联调：PDZ_TEST_SCAN_DIR=文件夹 / PDZ_TEST_PICK=文件列表（| 分隔），不弹系统选择框
    if (process.env.PDZ_TEST_SCAN_DIR) return { ok: true, isDir: true, paths: [process.env.PDZ_TEST_SCAN_DIR] };
    if (process.env.PDZ_TEST_PICK) return { ok: true, isDir: false, paths: String(process.env.PDZ_TEST_PICK).split("|").filter(Boolean) };
    const opts = {
      title: "投递票据：选文件直接收下，选文件夹自动过筛",
      properties: ["openFile", "multiSelections", "openDirectory"]
    };
    const parent = win || BrowserWindow.getFocusedWindow() || null;
    const r = parent ? await dialog.showOpenDialog(parent, opts) : await dialog.showOpenDialog(opts);
    const paths = (r.filePaths || []).filter(Boolean);
    if (r.canceled || !paths.length) return { ok: false, canceled: true };
    let isDir = false;
    try { isDir = paths.length === 1 && fs.statSync(paths[0]).isDirectory(); } catch (e) { isDir = false; }
    return { ok: true, isDir, paths };
  });
  ipcMain.handle("folder_scan:run", async (e, target) => {
    const prof = currentProfile();
    if (!prof) return { ok: false, error: "先完成配置向导（至少要有一个主体），再投递票据" };
    const profiles = [];
    const spaces = (prof && prof.spaces) || {};
    for (const k of Object.keys(spaces)) {
      if (spaces[k] && spaces[k].enabled && spaces[k].entity) {
        profiles.push({ key: k, name: spaces[k].entity.name || "", tax_id: spaces[k].entity.tax_id || "" });
      }
    }
    const list = Array.isArray(target) ? target.map(String) : [String(target || "")];
    const label = list.length > 1 ? "所选文件 " + list.length + " 个" : (list[0] || "");
    const onProgress = (done, total, name) => {
      try { if (e && e.sender && !e.sender.isDestroyed()) e.sender.send("folder-scan-progress", { done, total, name }); } catch (_) {}
    };
    return folderScan.scanPaths(list, { profiles, ocrImage: runOcr, onProgress, folderLabel: label });
  });
  // v0.2.24 过筛列表点文件名 → 弹窗看原票：图片直接回 data URL；PDF 回字节让渲染层用内置 pdf.js 画
  ipcMain.handle("folder_scan:preview", async (e, file) => {
    const f = String(file || "");
    if (!f) return { ok: false, error: "没给文件" };
    let st0;
    try { st0 = fs.statSync(f); } catch (_) { return { ok: false, error: "文件不在了（可能被移走或改名）" }; }
    if (!st0.isFile()) return { ok: false, error: "不是文件" };
    if (st0.size > 60 * 1024 * 1024) return { ok: false, error: "文件太大（超过 60MB），预览不了" };
    const ext = path.extname(f).toLowerCase();
    const imgMime = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".bmp": "image/bmp", ".webp": "image/webp", ".gif": "image/gif" };
    const mime = imgMime[ext] || (ext === ".pdf" ? "application/pdf" : "");
    if (!mime) return { ok: false, error: "这种文件预览不了（只支持图片和 PDF）" };
    try {
      const buf = fs.readFileSync(f);
      return { ok: true, kind: ext === ".pdf" ? "pdf" : "image", name: path.basename(f), mime, b64: buf.toString("base64") };
    } catch (er) {
      return { ok: false, error: "读文件失败：" + String((er && er.message) || er).slice(0, 80) };
    }
  });
  ipcMain.handle("folder_scan:open", async (e, file) => {
    const f = String(file || "");
    try { if (!f || !fs.existsSync(f)) return { ok: false, error: "文件不在了" }; } catch (_) { return { ok: false, error: "文件不在了" }; }
    const msg = await shell.openPath(f);
    return msg ? { ok: false, error: msg } : { ok: true };
  });
  ipcMain.handle("inbox:import-paths", (e, paths, space) => {
    const prof = currentProfile();
    if (!prof) return { ok: false, error: "先完成配置向导（至少要有一个主体），再投递票据" };
    if (!Array.isArray(paths) || !paths.length) return { ok: true, added: [], merged: [], skipped: [] };
    return inbox.importFiles(profileDir(), prof, paths, space);
  });


  ipcMain.handle("profile:import", async () => {
    const opts = { title: "导入配置包", filters: [{ name: "票搭子配置包", extensions: ["json"] }], properties: ["openFile"] };
    const parent = win || BrowserWindow.getFocusedWindow() || null;
    const r = parent ? await dialog.showOpenDialog(parent, opts) : await dialog.showOpenDialog(opts);
    if (r.canceled || !r.filePaths || !r.filePaths[0]) return { ok: false, canceled: true };
    let txt;
    try { txt = fs.readFileSync(r.filePaths[0], "utf8"); } catch (e) { return { ok: false, errors: [{ path: "", message: "读不了这个文件：" + (e.message || e) }] }; }
    const p = profileLib.parseImport(txt);
    if (!p.ok) return { ok: false, errors: p.errors || [], warnings: p.warnings || [] };
    return { ok: true, profile: p.profile, warnings: p.warnings || [], file: path.basename(r.filePaths[0]) };
  });

  ipcMain.handle("profile:export", async (e, profile) => {
    const v = profileLib.validateProfile(profile);
    if (!v.ok) return { ok: false, errors: v.errors };
    const opts = { title: "导出配置包", defaultPath: "票搭子配置包.json", filters: [{ name: "票搭子配置包", extensions: ["json"] }] };
    const parent = win || BrowserWindow.getFocusedWindow() || null;
    const r = parent ? await dialog.showSaveDialog(parent, opts) : await dialog.showSaveDialog(opts);
    if (r.canceled || !r.filePath) return { ok: false, canceled: true };
    try { fs.writeFileSync(r.filePath, profileLib.serialize(profile), "utf8"); } catch (er) { return { ok: false, errors: [{ path: "", message: "写入失败：" + (er.message || er) }] }; }
    return { ok: true, path: r.filePath };
  });

  ipcMain.handle("print:doc", async (e, payload) => {
    const kind = payload && payload.kind === "calibration" ? "calibration" : "sample";
    let pr = null;
    if (payload && payload.profile && payload.profile.print) {
      pr = payload.profile.print;
    } else {
      const cur = profileStore.loadProfile(profileDir());
      pr = (cur.ok && cur.profile ? cur.profile : presets.defaultProfile()).print;
    }
    const lc = profileLib.layoutCheck(pr);
    if (!lc.ok) return { ok: false, errors: lc.errors };
    const html = kind === "calibration" ? printHtml.buildCalibrationHtml(pr) : printHtml.buildSampleHtml(pr);
    const r = await htmlToPdf(html);
    if (!r.ok) return r;
    const out = path.join(exportDir(), (kind === "calibration" ? "试印校准_" : "示例拼版_") + tsStamp() + ".pdf");
    try { fs.writeFileSync(out, r.buf); } catch (er) { return { ok: false, error: "写入失败：" + (er.message || er) }; }
    let opened = false;
    if (!payload || payload.open !== false) {
      try { const msg = await shell.openPath(out); opened = !msg; } catch (er) {}
    }
    return { ok: true, path: out, opened, size: r.buf.length };
  });

  /* ---------- 票据箱（v0.2）：投递 → 四道关 → 三色出口 ---------- */
  ipcMain.handle("inbox:list", () => inbox.listInbox(profileDir()));

  ipcMain.handle("inbox:new", (e, space) => {
    const prof = currentProfile();
    if (!prof) return { ok: false, error: "先完成配置向导（至少要有一个主体），再手填票据" };
    return inbox.createEmpty(profileDir(), prof, space);
  });

  ipcMain.handle("inbox:save", (e, payload) => {
    const prof = currentProfile();
    if (!prof) return { ok: false, error: "先完成配置向导（至少要有一个主体）" };
    return inbox.saveTicket(profileDir(), prof, payload);
  });

  ipcMain.handle("inbox:decide", (e, payload) => {
    const prof = currentProfile();
    if (!prof) return { ok: false, error: "先完成配置向导（至少要有一个主体）" };
    return inbox.decide(profileDir(), prof, payload);
  });

  ipcMain.handle("inbox:open", async (e, id) => {
    const r = inbox.loadInbox(profileDir());
    const t = (r.tickets || []).find((x) => x.id === id);
    const file = inbox.filePathOf(profileDir(), t);
    if (!file || !fs.existsSync(file)) return { ok: false, error: "这张票没有原始文件，或文件已不在了" };
    const msg = await shell.openPath(file);
    return msg ? { ok: false, error: msg } : { ok: true };
  });

  /* ---------- 垫付报销（v0.2.23）：一人公司单独板块——老板/员工先替公司掏的钱 ---------- */
  ipcMain.handle("advance:list", () => advance.listAdvance(profileDir()));
  ipcMain.handle("advance:add", (e, payload) => advance.addAdvance(profileDir(), payload, { today: reconcile.todayStr() }));
  ipcMain.handle("advance:submit", (e, payload) => advance.submitAdvance(profileDir(), payload, { today: reconcile.todayStr() }));
  ipcMain.handle("advance:pay", (e, payload) => advance.payAdvance(profileDir(), payload, { today: reconcile.todayStr() }));
  ipcMain.handle("advance:remove", (e, payload) => advance.removeAdvance(profileDir(), payload));

  /* ---------- 打印管家（v0.2）：已入账票据按「空间 + 批次」拼成 A4 横向 2×2 ---------- */
  ipcMain.handle("print:batches", () => {
    const r = inbox.loadInbox(profileDir());
    if (r.ok === false) return { ok: false, errors: r.errors, batches: [] };
    return { ok: true, batches: printButler.buckets(r.tickets || []) };
  });

  ipcMain.handle("print:impose", async (e, payload) => {
    const prof = currentProfile();
    if (!prof) return { ok: false, error: "先完成配置向导（至少要有一个主体），再拼版打印" };
    const space = payload && payload.space, month = payload && payload.month;
    if (!space || !month) return { ok: false, error: "先选要打印的空间和批次（月份）" };
    const r = inbox.loadInbox(profileDir());
    if (r.ok === false) return { ok: false, errors: r.errors };
    const name = "票据拼版_" + (space === "personal" ? "个人报销" : space === "company" ? "一人公司" : space) + "_" + month + "_" + tsStamp() + ".pdf";
    const out = path.join(exportDir(), name);
    const res = await printButler.impose({
      profile: prof, tickets: r.tickets || [], space, month, outFile: out,
      getBytes: (t) => { const f = inbox.filePathOf(profileDir(), t); return f && fs.existsSync(f) ? fs.readFileSync(f) : null; },
      frameToPdf: (html) => htmlToPdf(html)
    });
    if (!res.ok) return res;
    let opened = false;
    if (!payload || payload.open !== false) {
      try { const msg = await shell.openPath(res.path); opened = !msg; } catch (er) {}
    }
    return Object.assign({}, res, { opened });
  });

  /* ---------- 账本（v0.2）：已入账票据台账 + 导出 Excel 明细表 ---------- */
  // 16.1：台账带「报销期间 / 报销批次」两列（按发生日归属，不按报销日；报销期间来自行程的报销登记）
  function reimbMapNow(tickets) {
    const st = reconcile.loadState(profileDir());
    return reconcile.ticketReimbMap(st.ok === false ? reconcile.emptyState() : st.state, tickets);
  }
  ipcMain.handle("ledger:list", (e, payload) => {
    const r = inbox.loadInbox(profileDir());
    if (r.ok === false) return { ok: false, errors: r.errors, rows: [], summary: null, months: [], spaces: [] };
    const f = payload || {};
    const space = f.space === "company" ? "company" : "personal"; // 两空间分开看，不接受「混合/全部空间」
    const month = f.month && f.month !== "all" ? String(f.month) : "all";
    return ledger.list(r.tickets || [], { space, month }, reimbMapNow(r.tickets || []));
  });

  ipcMain.handle("ledger:export", async (e, payload) => {
    const prof = currentProfile();
    if (!prof) return { ok: false, error: "先完成配置向导（至少要有一个主体），再导出明细表" };
    const r = inbox.loadInbox(profileDir());
    if (r.ok === false) return { ok: false, errors: r.errors };
    const space = payload && payload.space === "company" ? "company" : "personal";
    const month = payload && payload.month && payload.month !== "all" ? String(payload.month) : "all";
    const res = ledger.list(r.tickets || [], { space, month }, reimbMapNow(r.tickets || []));
    if (!res.rows.length) return { ok: false, error: "这个范围还没有已入账的票据，没有能导出的明细" };
    const spaceLabel = ledger.spaceName(space);
    const monthLabel = month === "all" ? "全部" : month;
    const x = ledger.toXlsx(res.rows, { spaceName: spaceLabel, monthLabel });
    const out = path.join(exportDir(), "费用明细表_" + spaceLabel + "_" + monthLabel + "_" + tsStamp() + ".xlsx");
    try { fs.writeFileSync(out, x.buffer); } catch (er) { return { ok: false, error: "写入失败：" + String((er && er.message) || er) }; }
    let opened = false;
    if ((!payload || payload.open !== false) && !process.env.PDZ_TEST_NO_OPEN) {
      try { const msg = await shell.openPath(out); opened = !msg; } catch (er) {}
    }
    return { ok: true, path: out, opened, rows: res.rows.length, total: res.summary.total, size: x.buffer.length };
  });

  /* ---------- 对账（v0.2）：一人公司流水佐证 + 手填待佐证；个人报销票据×行程核对 ---------- */
  // 读票据箱（已入账票据）
  function inboxTickets() {
    const inboxR = inbox.loadInbox(profileDir());
    return inboxR.ok === false ? [] : (inboxR.tickets || []);
  }
  // 导入一份流水文件：解析 → 指纹/去重（R40 / 增量）→ 按指纹只读留档副本，原文件不动
  function importStatementFile(file) {
    let buf;
    try { buf = fs.readFileSync(file); } catch (er) { return { ok: false, error: "读不了这个文件：" + (er.message || er) }; }
    if (buf.length > 40 * 1024 * 1024) return { ok: false, error: "这份流水超过 40MB，请先按月份拆分再导入" };
    const st = reconcile.loadState(profileDir());
    if (st.ok === false) return st;
    const res = reconcile.importStatement(st.state, { buf, fileName: path.basename(file), today: reconcile.todayStr() });
    if (!res.ok) return res;
    const fp = res.batch.fingerprint;
    const ext = path.extname(file).toLowerCase() || ".xlsx";
    const archiveDir = path.join(profileDir(), "reconcile_files");
    try {
      fs.mkdirSync(archiveDir, { recursive: true });
      const dst = path.join(archiveDir, fp + ext);
      if (!fs.existsSync(dst)) fs.writeFileSync(dst, buf);
    } catch (er) {}
    const saved = reconcile.saveState(profileDir(), st.state);
    if (!saved.ok) return saved;
    return { ok: true, state: saved.state, added: res.added, skipped: res.skipped, batch: res.batch, confirmed: res.confirmed };
  }
  // 绑定了网银目录且开了「自动导入」（R44）：发现新流水就自动导入，最多一轮 10 个
  function autoImportWatched() {
    const st = reconcile.loadState(profileDir());
    if (st.ok === false || !st.state.company.watch || !st.state.company.watch.auto) return 0;
    const scan = reconcile.scanWatchDirs(st.state, {});
    let n = 0;
    for (const f of scan.found) {
      if (!f.importable || n >= 10) continue;
      const r = importStatementFile(f.path);
      if (r && r.ok) n++;
    }
    return n;
  }
  // 一人公司视图（带绑定目录扫描结果，R44 黄条随之出来）
  function companyNow(state) {
    const scan = reconcile.scanWatchDirs(state, {});
    return reconcile.companyView(state, inboxTickets(), reconcile.todayStr(), scan);
  }
  function companyReload() {
    const st = reconcile.loadState(profileDir());
    return companyNow(st.ok === false ? reconcile.emptyState() : st.state);
  }

  ipcMain.handle("reconcile:get", () => {
    autoImportWatched();
    const r = reconcile.loadState(profileDir());
    if (r.ok === false) return { ok: false, errors: r.errors };
    const inboxR = inbox.loadInbox(profileDir());
    const tickets = inboxR.ok === false ? [] : (inboxR.tickets || []);
    const scan = reconcile.scanWatchDirs(r.state, {});
    return {
      ok: true,
      errors: inboxR.errors || [],
      company: reconcile.companyView(r.state, tickets, reconcile.todayStr(), scan),
      personal: reconcile.personalView(r.state, tickets, reconcile.todayStr())
    };
  });

  ipcMain.handle("reconcile:manual", (e, payload) => {
    const r = reconcile.loadState(profileDir());
    if (r.ok === false) return r;
    const add = reconcile.addManual(r.state, payload, { today: reconcile.todayStr() });
    if (!add.ok) return add;
    const saved = reconcile.saveState(profileDir(), r.state);
    if (!saved.ok) return saved;
    return Object.assign({ ok: true, manual: add.manual, confirmed: add.confirmed }, { company: companyNow(saved.state) });
  });

  ipcMain.handle("reconcile:trip", (e, payload) => {
    const r = reconcile.loadState(profileDir());
    if (r.ok === false) return r;
    const inboxR = inbox.loadInbox(profileDir());
    const tickets = inboxR.ok === false ? [] : (inboxR.tickets || []);
    const add = reconcile.addTrip(r.state, payload, tickets);
    if (!add.ok) return add;
    const saved = reconcile.saveState(profileDir(), r.state);
    if (!saved.ok) return saved;
    return { ok: true, trip: add.trip, personal: reconcile.personalView(saved.state, tickets, reconcile.todayStr()) };
  });

  /* ---------- 16.2 差旅金额差异：实付登记 + 《差旅报销差异说明单》 ---------- */
  ipcMain.handle("reconcile:trip:paid", (e, payload) => {
    const r = reconcile.loadState(profileDir());
    if (r.ok === false) return r;
    const add = reconcile.setTripPaid(r.state, payload);
    if (!add.ok) return add;
    const saved = reconcile.saveState(profileDir(), r.state);
    if (!saved.ok) return saved;
    const inboxR = inbox.loadInbox(profileDir());
    const tickets = inboxR.ok === false ? [] : (inboxR.tickets || []);
    return { ok: true, paid: add.paid, personal: reconcile.personalView(saved.state, tickets, reconcile.todayStr()) };
  });

  ipcMain.handle("reconcile:trip:variance:save", (e, payload) => {
    const r = reconcile.loadState(profileDir());
    if (r.ok === false) return r;
    const inboxR = inbox.loadInbox(profileDir());
    const tickets = inboxR.ok === false ? [] : (inboxR.tickets || []);
    const add = reconcile.saveTripVariance(r.state, payload, tickets);
    if (!add.ok) return add;
    const saved = reconcile.saveState(profileDir(), r.state);
    if (!saved.ok) return saved;
    return { ok: true, variance: add.variance, personal: reconcile.personalView(saved.state, tickets, reconcile.todayStr()) };
  });

  ipcMain.handle("reconcile:trip:variance:pdf", async (e, payload) => {
    const st = reconcile.loadState(profileDir());
    if (st.ok === false) return st;
    const inboxR = inbox.loadInbox(profileDir());
    const tickets = inboxR.ok === false ? [] : (inboxR.tickets || []);
    const tripId = String((payload && payload.trip_id) || "");
    const rec = reconcile.buildTripVarianceRecord(st.state, tickets, tripId, { today: reconcile.todayStr() });
    if (!rec.ok) return rec;
    const pdf = await htmlToPdf(reconcile.tripVarianceDocHtml(rec.record), { landscape: false });
    if (!pdf.ok) return { ok: false, error: "生成 PDF 失败：" + pdf.error };
    const out = path.join(exportDir(), rec.record.fileName);
    try { fs.writeFileSync(out, pdf.buf); } catch (er) { return { ok: false, error: "写入失败：" + String((er && er.message) || er) }; }
    const tr = (st.state.personal.trips || []).find((x) => x.id === tripId);
    if (tr && tr.variance) { tr.variance.pdf_path = out; tr.variance.pdf_at = new Date().toISOString(); }
    reconcile.saveState(profileDir(), st.state);
    let opened = false;
    if ((!payload || payload.open !== false) && !process.env.PDZ_TEST_NO_OPEN) {
      try { const msg = await shell.openPath(out); opened = !msg; } catch (er) {}
    }
    return { ok: true, path: out, opened, size: pdf.buf.length, personal: reconcile.personalView(st.state, tickets, reconcile.todayStr()) };
  });

  /* ---------- 16.1 延迟报销：提交报销（合并历史未报）/ 撤销 + 未报池 ---------- */
  ipcMain.handle("reconcile:trip:reimb", (e, payload) => {
    const r = reconcile.loadState(profileDir());
    if (r.ok === false) return r;
    const inboxR = inbox.loadInbox(profileDir());
    const tickets = inboxR.ok === false ? [] : (inboxR.tickets || []);
    const res = reconcile.submitTripReimb(r.state, payload, tickets, reconcile.todayStr());
    if (!res.ok) return res;
    const saved = reconcile.saveState(profileDir(), r.state);
    if (!saved.ok) return saved;
    return Object.assign({}, res, { personal: reconcile.personalView(saved.state, tickets, reconcile.todayStr()) });
  });

  ipcMain.handle("reconcile:trip:reimb:undo", (e, payload) => {
    const r = reconcile.loadState(profileDir());
    if (r.ok === false) return r;
    const inboxR = inbox.loadInbox(profileDir());
    const tickets = inboxR.ok === false ? [] : (inboxR.tickets || []);
    const res = reconcile.undoTripReimb(r.state, payload, reconcile.todayStr());
    if (!res.ok) return res;
    const saved = reconcile.saveState(profileDir(), r.state);
    if (!saved.ok) return saved;
    return Object.assign({}, res, { personal: reconcile.personalView(saved.state, tickets, reconcile.todayStr()) });
  });

  /* ---------- 16.3 差旅标准：住宿/伙食上限 + 超标必填理由手工确认 ---------- */
  ipcMain.handle("reconcile:standard:save", (e, payload) => {
    const r = reconcile.loadState(profileDir());
    if (r.ok === false) return r;
    const res = reconcile.setTravelStandard(r.state, payload);
    if (!res.ok) return res;
    const saved = reconcile.saveState(profileDir(), r.state);
    if (!saved.ok) return saved;
    return Object.assign({}, res, { personal: reconcile.personalView(saved.state, inboxTickets(), reconcile.todayStr()) });
  });

  ipcMain.handle("reconcile:trip:standard:save", (e, payload) => {
    const r = reconcile.loadState(profileDir());
    if (r.ok === false) return r;
    const tickets = inboxTickets();
    const res = reconcile.saveTripStandard(r.state, payload, tickets, reconcile.todayStr());
    if (!res.ok) return res;
    const saved = reconcile.saveState(profileDir(), r.state);
    if (!saved.ok) return saved;
    return Object.assign({}, res, { personal: reconcile.personalView(saved.state, tickets, reconcile.todayStr()) });
  });

  ipcMain.handle("reconcile:pick", async () => {
    let file = process.env.PDZ_TEST_PICK || ""; // 仅供自动化联调，正式版不会设置
    if (!file) {
      const opts = {
        title: "选择最新银行流水（xlsx / csv）",
        filters: [{ name: "银行流水", extensions: ["xlsx", "csv", "txt"] }],
        properties: ["openFile"]
      };
      const parent = win || BrowserWindow.getFocusedWindow() || null;
      const r = parent ? await dialog.showOpenDialog(parent, opts) : await dialog.showOpenDialog(opts);
      if (r.canceled || !r.filePaths || !r.filePaths[0]) return { ok: false, canceled: true };
      file = r.filePaths[0];
    }
    const res = importStatementFile(file);
    if (!res.ok) return res;
    return { ok: true, added: res.added, skipped: res.skipped, batch: res.batch, confirmed: res.confirmed, company: companyNow(res.state) };
  });

  ipcMain.handle("reconcile:export", async (e, payload) => {
    const st = reconcile.loadState(profileDir());
    if (st.ok === false) return st;
    const view = companyNow(st.state);
    if (!view.evidence.canExport) return { ok: false, error: "按 R39：流水佐证条缺项（指纹/最新交易日/导入时间），这份对账表不能导出" };
    const x = reconcile.exportXlsx(view, { spaceName: "一人公司", sheetName: "一人公司对账表" });
    const out = path.join(exportDir(), "对账表_一人公司_" + tsStamp() + ".xlsx");
    try { fs.writeFileSync(out, x.buffer); } catch (er) { return { ok: false, error: "写入失败：" + String((er && er.message) || er) }; }
    let opened = false;
    if ((!payload || payload.open !== false) && !process.env.PDZ_TEST_NO_OPEN) {
      try { const msg = await shell.openPath(out); opened = !msg; } catch (er) {}
    }
    return { ok: true, path: out, opened, size: x.buffer.length };
  });

  /* ---------- R44：绑定网银导出目录 / 发现新流水（导入 / 忽略 / 自动导入） ---------- */
  ipcMain.handle("reconcile:watch:add", async () => {
    let dir = process.env.PDZ_TEST_PICK_DIR || ""; // 仅供自动化联调
    if (!dir) {
      const opts = { title: "选择网银导出目录 / 浏览器下载目录", properties: ["openDirectory"] };
      const parent = win || BrowserWindow.getFocusedWindow() || null;
      const r = parent ? await dialog.showOpenDialog(parent, opts) : await dialog.showOpenDialog(opts);
      if (r.canceled || !r.filePaths || !r.filePaths[0]) return { ok: false, canceled: true };
      dir = r.filePaths[0];
    }
    const st = reconcile.loadState(profileDir());
    if (st.ok === false) return st;
    const add = reconcile.watchAdd(st.state, dir);
    if (!add.ok) return add;
    const saved = reconcile.saveState(profileDir(), st.state);
    if (!saved.ok) return saved;
    return { ok: true, dir, company: companyNow(saved.state) };
  });

  ipcMain.handle("reconcile:watch:remove", (e, payload) => {
    const st = reconcile.loadState(profileDir());
    if (st.ok === false) return st;
    reconcile.watchRemove(st.state, payload && payload.dir);
    const saved = reconcile.saveState(profileDir(), st.state);
    if (!saved.ok) return saved;
    return { ok: true, company: companyNow(saved.state) };
  });

  ipcMain.handle("reconcile:watch:auto", (e, payload) => {
    const st = reconcile.loadState(profileDir());
    if (st.ok === false) return st;
    const on = !!(payload && payload.on);
    reconcile.watchSetAuto(st.state, on);
    const saved = reconcile.saveState(profileDir(), st.state);
    if (!saved.ok) return saved;
    if (on) autoImportWatched();
    return { ok: true, company: companyReload() };
  });

  ipcMain.handle("reconcile:watch:import", (e, payload) => {
    const file = String((payload && payload.path) || "");
    const st = reconcile.loadState(profileDir());
    if (st.ok === false) return st;
    const dirs = (st.state.company.watch && st.state.company.watch.dirs) || [];
    const inside = dirs.some((d) => {
      const rel = path.relative(d, file);
      return !!rel && !rel.startsWith("..") && !path.isAbsolute(rel);
    });
    if (!inside) return { ok: false, error: "这个文件不在已绑定的网银导出目录里，已拒绝导入" };
    const res = importStatementFile(file);
    if (!res.ok) return res;
    return { ok: true, added: res.added, skipped: res.skipped, batch: res.batch, confirmed: res.confirmed, company: companyNow(res.state) };
  });

  ipcMain.handle("reconcile:watch:ignore", (e, payload) => {
    const st = reconcile.loadState(profileDir());
    if (st.ok === false) return st;
    const r = reconcile.watchIgnore(st.state, payload && payload.fp);
    if (!r.ok) return r;
    const saved = reconcile.saveState(profileDir(), st.state);
    if (!saved.ok) return saved;
    return { ok: true, company: companyNow(saved.state) };
  });

  /* ---------- R47 金额不符：差异登记 +《往来差异说明单》PDF（不改数、不转正） ---------- */
  ipcMain.handle("reconcile:variance:save", (e, payload) => {
    const st = reconcile.loadState(profileDir());
    if (st.ok === false) return st;
    const r = reconcile.saveVariance(st.state, payload);
    if (!r.ok) return r;
    const saved = reconcile.saveState(profileDir(), st.state);
    if (!saved.ok) return saved;
    return { ok: true, variance: r.variance, company: companyNow(saved.state) };
  });

  ipcMain.handle("reconcile:variance:pdf", async (e, payload) => {
    const st = reconcile.loadState(profileDir());
    if (st.ok === false) return st;
    const manualId = String((payload && payload.manual_id) || "");
    const rec = reconcile.buildVarianceRecord(st.state, manualId, { today: reconcile.todayStr() });
    if (!rec.ok) return rec;
    const pdf = await htmlToPdf(reconcile.varianceDocHtml(rec.record), { landscape: false });
    if (!pdf.ok) return { ok: false, error: "生成 PDF 失败：" + pdf.error };
    const out = path.join(exportDir(), rec.record.fileName);
    try { fs.writeFileSync(out, pdf.buf); } catch (er) { return { ok: false, error: "写入失败：" + String((er && er.message) || er) }; }
    const m = (st.state.company.manuals || []).find((x) => x.id === manualId);
    if (m && m.variance) { m.variance.pdf_path = out; m.variance.pdf_at = new Date().toISOString(); }
    reconcile.saveState(profileDir(), st.state);
    let opened = false;
    if ((!payload || payload.open !== false) && !process.env.PDZ_TEST_NO_OPEN) {
      try { const msg = await shell.openPath(out); opened = !msg; } catch (er) {}
    }
    return { ok: true, path: out, opened, size: pdf.buf.length, company: companyReload() };
  });

  /* ---------- 报表（v0.2）：月度汇总 + 费用分类占比；一人公司带流水佐证条，个人报销按报销单/行程/票据汇总 ---------- */
  ipcMain.handle("report:get", (e, payload) => {
    const inboxR = inbox.loadInbox(profileDir());
    if (inboxR.ok === false) return { ok: false, errors: inboxR.errors || [] };
    autoImportWatched();
    const recR = reconcile.loadState(profileDir());
    const recState = recR.ok === false ? reconcile.emptyState() : recR.state;
    const space = payload && payload.space === "company" ? "company" : "personal";
    const month = payload && payload.month && payload.month !== "all" ? String(payload.month) : "all";
    return report.build(inboxR.tickets || [], recState,
      { space, month, today: reconcile.todayStr(), watch: reconcile.scanWatchDirs(recState, {}) });
  });

  ipcMain.handle("report:export", async (e, payload) => {
    const prof = currentProfile();
    if (!prof) return { ok: false, error: "先完成配置向导（至少要有一个主体），再导出报表" };
    const inboxR = inbox.loadInbox(profileDir());
    if (inboxR.ok === false) return { ok: false, errors: inboxR.errors || [] };
    autoImportWatched();
    const recR = reconcile.loadState(profileDir());
    const recState = recR.ok === false ? reconcile.emptyState() : recR.state;
    const space = payload && payload.space === "company" ? "company" : "personal";
    const month = payload && payload.month && payload.month !== "all" ? String(payload.month) : "all";
    const data = report.build(inboxR.tickets || [], recState,
      { space, month, today: reconcile.todayStr(), watch: reconcile.scanWatchDirs(recState, {}) });
    const hasManual = !!(data.company && data.company.totals && ((data.company.totals.confirmed_count || 0) + (data.company.totals.pending_count || 0)) > 0);
    if (!data.summary.count && !hasManual) {
      return { ok: false, error: "这个范围还没有已入账的票据，也没有未收/待付记录，没有能导出的报表" };
    }
    const d = new Date();
    const p = (n) => String(n).padStart(2, "0");
    const genAt = d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + " " + p(d.getHours()) + ":" + p(d.getMinutes());
    const x = report.toXlsx(data, { generatedAt: genAt });
    const monthLabel = month === "all" ? "全部" : month;
    const out = path.join(exportDir(), "月度报表_" + data.spaceName + "_" + monthLabel + "_" + tsStamp() + ".xlsx");
    try { fs.writeFileSync(out, x.buffer); } catch (er) { return { ok: false, error: "写入失败：" + String((er && er.message) || er) }; }
    let opened = false;
    if ((!payload || payload.open !== false) && !process.env.PDZ_TEST_NO_OPEN) {
      try { const msg = await shell.openPath(out); opened = !msg; } catch (er) {}
    }
    return { ok: true, path: out, opened, count: data.summary.count, total: data.summary.total, size: x.buffer.length };
  });
}

/* ------------------------------ 配置层 / 打印页的小工具 ------------------------------ */
function profileDir() {
  return app.getPath("userData");
}

// 当前生效配置；没配置或配置坏了返回 null（票据箱/打印等业务操作都要求先有配置）
function currentProfile() {
  const r = profileStore.loadProfile(profileDir());
  if (r && r.ok && r.profile) return r.profile;
  return null;
}

function exportDir() {
  const d = path.join(app.getPath("userData"), "exports");
  fs.mkdirSync(d, { recursive: true });
  return d;
}

function tsStamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return "" + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + "-" + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
}

// 隐藏窗口加载 HTML → printToPDF（默认 A4 横向、零边距、按 CSS 尺寸出页；pageOpts.landscape=false 可出竖版，如《往来差异说明单》）
async function htmlToPdf(html, pageOpts) {
  const po = pageOpts || {};
  const file = path.join(app.getPath("temp"), "piaodazi-print-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8) + ".html");
  let w = null;
  try {
    fs.writeFileSync(file, html, "utf8");
    w = new BrowserWindow({
      show: false,
      width: 1123,
      height: 794,
      webPreferences: { sandbox: false, contextIsolation: true, nodeIntegration: false }
    });
    await w.loadFile(file);
    const buf = await w.webContents.printToPDF({
      landscape: po.landscape !== false,
      pageSize: "A4",
      printBackground: true,
      margins: { top: 0, bottom: 0, left: 0, right: 0 },
      preferCSSPageSize: true,
      displayHeaderFooter: false
    });
    return { ok: true, buf };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e).slice(0, 200) };
  } finally {
    try { if (w) w.destroy(); } catch (e) {}
    try { fs.unlinkSync(file); } catch (e) {}
  }
}

if (gotLock) {
  app.on("second-instance", () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });

  app.whenReady().then(() => {
    app.setAppUserModelId("cn.dayuai.piaodazi");
    Menu.setApplicationMenu(null);
    loadSession();
    registerIpc();
    createWindow();
    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });
}
