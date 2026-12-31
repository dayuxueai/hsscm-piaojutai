const { app, BrowserWindow, Menu, ipcMain, shell, screen } = require("electron");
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

function getJson(url, timeoutMs) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (obj) => {
      if (!done) { done = true; resolve(obj); }
    };
    let u;
    try { u = new URL(url); } catch (e) { return finish({ ok: false, error: "bad-url" }); }
    const mod = u.protocol === "http:" ? http : https;
    const req = mod.get(u, { headers: { Accept: "application/json", "User-Agent": agent() } }, (res) => {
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

function postJson(url, body, timeoutMs) {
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
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Length": data.length,
        "User-Agent": agent()
      }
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
