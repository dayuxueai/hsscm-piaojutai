const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("piaodazi", {
  version: ipcRenderer.sendSync("app:version"),
  builtinFeed: () => ipcRenderer.invoke("feed:builtin"),
  fetchFeed: () => ipcRenderer.invoke("feed:fetch"),
  apply: (payload) => ipcRenderer.invoke("apply:submit", payload),
  openExternal: (url) => ipcRenderer.invoke("open-external", url),
  fit: (h) => ipcRenderer.send("win:fit", h)
});
