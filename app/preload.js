const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("piaodazi", {
  version: ipcRenderer.sendSync("app:version"),
  builtinFeed: () => ipcRenderer.invoke("feed:builtin"),
  fetchFeed: () => ipcRenderer.invoke("feed:fetch"),
  apply: (payload) => ipcRenderer.invoke("apply:submit", payload),
  authSession: () => ipcRenderer.invoke("auth:session"),
  authVerify: (payload) => ipcRenderer.invoke("auth:verify", payload),
  authLogin: (payload) => ipcRenderer.invoke("auth:login", payload),
  authRefresh: () => ipcRenderer.invoke("auth:refresh"),
  authLogout: () => ipcRenderer.invoke("auth:logout"),
  openExternal: (url) => ipcRenderer.invoke("open-external", url),
  fit: (h) => ipcRenderer.send("win:fit", h)
});
