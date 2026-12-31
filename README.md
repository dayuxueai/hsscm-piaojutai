# 汉塑票据台

本地 Windows 软件：发票、流水、报销，一个人也能管明白。

- `app/`　Electron 桌面应用源码（v0.1.0）
- `docs/`　GitHub Pages 落地页（`index.html`、`feed.json`、隐私政策、用户协议）
- `tools/`　图标生成脚本

## 开发与打包

```bash
cd app
npm install
npm start          # 本地运行
npm run dist       # 打包 → dist/HansuPiaojutai-Setup-0.1.0.exe
```

（国内网络可设 `ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/` 与
`ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/`。）

打包配置说明：`build.compression = maximum`；`build.electronDist` 指向仓库外的精简运行时 `.build/electron-slim`（由 `app/node_modules/electron/dist` 复制，仅保留 `zh-CN`/`en-US` 语言包并去掉未使用的 `dxcompiler.dll`），这样安装包从 116 MB 压到约 101 MB。缺这个目录时把 `electronDist` 改回 `node_modules/electron/dist` 即可。

## 上线信息（已配置好）

- 仓库：<https://github.com/dayuxueai/hansu-piaojutai>
- 落地页：<https://dayuxueai.github.io/hansu-piaojutai/>
- 公告 feed：<https://dayuxueai.github.io/hansu-piaojutai/feed.json>
- 下载（Releases）：<https://github.com/dayuxueai/hansu-piaojutai/releases/latest>
- 已就位：4 处 `OWNER/REPO` 已替换为 `dayuxueai/hansu-piaojutai`；`app/config.js` 的 `FEED_URL` 已填 Pages 地址；`docs/index.html` 的大小/SHA-256 已按当前 v0.1.0 安装包填好（`becc010b…`，约 101 MB）。

每次重新打包安装包的顺序：
1. `cd app && npm run dist` → `dist/HansuPiaojutai-Setup-<版本>.exe`；
2. 用 `python -c "import hashlib;print(hashlib.sha256(open(r'dist/HansuPiaojutai-Setup-0.1.0.exe','rb').read()).hexdigest())"` 算新值，同步到 `docs/index.html` 的「大小」与「SHA-256」；
3. `git add -A && git commit && git push`；
4. 在 Releases 里给新版本标签上传 exe（旧版本保留）。

> 临时调试可不重打包：在 `%APPDATA%\汉塑票据台\config.json` 写 `{"FEED_URL":"https://..."}` 即可覆盖内置配置。

## feed.json 怎么改

`docs/feed.json` 是软件打开时拉取的公告：`update` 里 `version` 大于客户端版本就显示更新条，`ads` 按 `start`/`end` 日期上下线。改它、提交、刷新即可换广告或提示更新，**不用重新发版**；只有当客户端本身要升级时才需要重新打包。

## 版本

- `v0.1.0` 2026-12-31　首个安装版：启动卡、更新提示、广告位、注册申请通道；登录与主界面 v0.2 接入
