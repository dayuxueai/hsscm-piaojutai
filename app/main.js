const { app, BrowserWindow, Menu, ipcMain, shell, screen } = require("electron");
const { execFile } = require("child_process");
const path = require("path");
const fs = require("fs");
const https = require("https");
const http = require("http");
const { URL } = require("url");
const fileConfig = require("./config");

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
      sandbox: false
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
