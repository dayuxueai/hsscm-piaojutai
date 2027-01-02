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
  // v0.2 配置层（配置包存在本机 %APPDATA%\票搭子\profile.json）
  profilePresets: () => ipcRenderer.invoke("profile:presets"),
  profileGet: () => ipcRenderer.invoke("profile:get"),
  profileSave: (profile) => ipcRenderer.invoke("profile:save", profile),
  profileImport: () => ipcRenderer.invoke("profile:import"),
  profileExport: (profile) => ipcRenderer.invoke("profile:export", profile),
  profileReset: () => ipcRenderer.invoke("profile:reset"),
  profileBackupInfo: () => ipcRenderer.invoke("profile:backup-info"),
  profileRestoreBackup: () => ipcRenderer.invoke("profile:restore-backup"),
  smartfillPickImage: () => ipcRenderer.invoke("smartfill:pick-image"),
  smartfillOcr: (imgPath) => ipcRenderer.invoke("smartfill:ocr", imgPath),
  smartfillParse: (text) => ipcRenderer.invoke("smartfill:parse", text),
  // v0.2.19 文件夹批量投递（自动过筛）
  folderScanPick: () => ipcRenderer.invoke("folder_scan:pick"),
  folderScanRun: (target) => ipcRenderer.invoke("folder_scan:run", target),
  folderScanPreview: (file) => ipcRenderer.invoke("folder_scan:preview", file),
  folderScanOpen: (file) => ipcRenderer.invoke("folder_scan:open", file),
  onScanProgress: (cb) => ipcRenderer.on("folder-scan-progress", (_e, d) => { try { cb(d); } catch (err) {} }),
  inboxImportPaths: (paths, space) => ipcRenderer.invoke("inbox:import-paths", paths, space),
  // v0.2.22 双门分家：上次所在的门（主进程 ui.json 同步落盘；启动时一次性读入，切门时写回）
  shellSpace: (() => { try { return ipcRenderer.sendSync("shell:get-space") || ""; } catch (e) { return ""; } })(),
  shellSetSpace: (space) => { try { ipcRenderer.send("shell:set-space", space); } catch (e) {} },
  checkUscc: (code) => ipcRenderer.invoke("profile:checkUscc", code),
  // 打印页（返回 PDF 路径并打开）
  printDoc: (payload) => ipcRenderer.invoke("print:doc", payload),
  // v0.2 票据箱（本机）
  inboxList: () => ipcRenderer.invoke("inbox:list"),
  inboxNew: (space) => ipcRenderer.invoke("inbox:new", space),
  inboxSave: (payload) => ipcRenderer.invoke("inbox:save", payload),
  inboxDecide: (payload) => ipcRenderer.invoke("inbox:decide", payload),
  inboxOpen: (id) => ipcRenderer.invoke("inbox:open", id),
  // v0.2.23 垫付报销（一人公司单独板块：老板/员工先替公司掏的钱）
  advanceList: () => ipcRenderer.invoke("advance:list"),
  advanceAdd: (payload) => ipcRenderer.invoke("advance:add", payload),
  advanceSubmit: (payload) => ipcRenderer.invoke("advance:submit", payload),
  advancePay: (payload) => ipcRenderer.invoke("advance:pay", payload),
  advanceRemove: (payload) => ipcRenderer.invoke("advance:remove", payload),
  // v0.2 账本（已入账台账 + 导出 Excel 明细表）
  ledgerList: (payload) => ipcRenderer.invoke("ledger:list", payload),
  ledgerExport: (payload) => ipcRenderer.invoke("ledger:export", payload),
  // v0.2 打印管家（真实票据拼版）
  printBatches: () => ipcRenderer.invoke("print:batches"),
  printImpose: (payload) => ipcRenderer.invoke("print:impose", payload),
  // v0.2 对账（一人公司流水佐证 + 个人报销行程核对）
  reconcileGet: () => ipcRenderer.invoke("reconcile:get"),
  reconcileManual: (payload) => ipcRenderer.invoke("reconcile:manual", payload),
  reconcileTrip: (payload) => ipcRenderer.invoke("reconcile:trip", payload),
  reconcilePick: () => ipcRenderer.invoke("reconcile:pick"),
  reconcileExport: (payload) => ipcRenderer.invoke("reconcile:export", payload),
  // v0.2 R44 绑定网银导出目录 / 发现新流水 / 差异说明单（R47 金额不符）
  reconcileWatchAdd: () => ipcRenderer.invoke("reconcile:watch:add"),
  reconcileWatchRemove: (payload) => ipcRenderer.invoke("reconcile:watch:remove", payload),
  reconcileWatchAuto: (payload) => ipcRenderer.invoke("reconcile:watch:auto", payload),
  reconcileWatchImport: (payload) => ipcRenderer.invoke("reconcile:watch:import", payload),
  reconcileWatchIgnore: (payload) => ipcRenderer.invoke("reconcile:watch:ignore", payload),
  reconcileVarianceSave: (payload) => ipcRenderer.invoke("reconcile:variance:save", payload),
  reconcileVariancePdf: (payload) => ipcRenderer.invoke("reconcile:variance:pdf", payload),
  // v0.2 16.2 差旅金额差异：实付登记 +《差旅报销差异说明单》
  reconcileTripPaid: (payload) => ipcRenderer.invoke("reconcile:trip:paid", payload),
  reconcileTripVarSave: (payload) => ipcRenderer.invoke("reconcile:trip:variance:save", payload),
  reconcileTripVarPdf: (payload) => ipcRenderer.invoke("reconcile:trip:variance:pdf", payload),
  reconcileTripReimb: (payload) => ipcRenderer.invoke("reconcile:trip:reimb", payload),
  reconcileTripReimbUndo: (payload) => ipcRenderer.invoke("reconcile:trip:reimb:undo", payload),
  reconcileStandardSave: (payload) => ipcRenderer.invoke("reconcile:standard:save", payload),
  reconcileTripStandardSave: (payload) => ipcRenderer.invoke("reconcile:trip:standard:save", payload),
  // v0.2 报表（月度汇总 + 费用分类占比）
  reportGet: (payload) => ipcRenderer.invoke("report:get", payload),
  reportExport: (payload) => ipcRenderer.invoke("report:export", payload),
  openExternal: (url) => ipcRenderer.invoke("open-external", url),
  fit: (h) => ipcRenderer.send("win:fit", h)
});
