# 汉塑供应链智能体-票据台 · 票搭子

> 有搭子，不费事。

本地 Windows 软件：发票、流水、报销，一个人也能管明白。给跑外勤的业务员与一人公司。

- `app/`　Electron 桌面应用源码（v0.1.4）
- `docs/`　GitHub Pages 落地页（`index.html`、`feed.json`、隐私政策、用户协议）
- `tools/`　图标生成脚本
- `docs/server/`　注册发码服务端（零依赖 `server.js` + `install.ps1` 一键安装，部署在台式机 `E:\HansuData\`，见该目录 README）

## 开发与打包

```bash
cd app
npm install
npm start          # 本地运行
npm run dist       # 打包 → dist/PiaoDaZi-Setup-0.1.4.exe
```

（国内网络可设 `ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/` 与
`ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/`。）

打包配置说明：`build.compression = maximum`；`build.electronDist` 指向仓库外的精简运行时 `.build/electron-slim`（由 `app/node_modules/electron/dist` 复制，仅保留 `zh-CN`/`en-US` 语言包并去掉未使用的 `dxcompiler.dll`），这样安装包从 116 MB 压到约 101 MB。缺这个目录时把 `electronDist` 改回 `node_modules/electron/dist` 即可。

## 上线信息（已配置好）

- 项目名：**汉塑供应链智能体-票据台**；产品名：**票搭子**
- 仓库：<https://github.com/dayuxueai/hsscm-piaojutai>
- 落地页：<https://dayuxueai.github.io/hsscm-piaojutai/>
- 公告 feed：<https://dayuxueai.github.io/hsscm-piaojutai/feed.json>
- 下载（Releases）：<https://github.com/dayuxueai/hsscm-piaojutai/releases/latest>
- `app/config.js` 的 `FEED_URL` 已填 Pages 地址，`API_BASE` 已填注册服务公网入口 `https://ai-01.tailec0fb8.ts.net`（台式机 ai-01 上的服务 + Tailscale Funnel，台式机与 Tailscale 需保持在线）；`docs/index.html` 的大小/SHA-256 按当前 v0.1.4 安装包填好（见下）。

每次重新打包安装包的顺序：
1. `cd app && npm run dist` → `dist/PiaoDaZi-Setup-<版本>.exe`；
2. 用 `python -c "import hashlib;print(hashlib.sha256(open(r'dist/PiaoDaZi-Setup-0.1.4.exe','rb').read()).hexdigest())"` 算新值，同步到 `docs/index.html` 的「大小」与「SHA-256」；
3. 推送到远端（本机 `git push` 不通时走 GitHub API）；
4. 在 Releases 里给新版本标签上传 exe（旧版本保留）。

> 临时调试可不重打包：在 `%APPDATA%\票搭子\config.json` 写 `{"FEED_URL":"https://..."}` 即可覆盖内置配置。

## 版本记录

### v0.1.3 → v0.1.4（2027-01-01）

- 账号闭环（第 5 步）打通：申请提交成功后自动跳到「激活并设密码」（邮箱 + 6 位验证码 + 两次密码）→ `POST /api/verify` 建号并自动登录；新增总登录页（邮箱 + 密码 → `POST /api/login`）
- 登录态：会话 token 只留在主进程（不进页面），落盘用 **Windows DPAPI（ProtectedData，CurrentUser）** 加密写到 `%APPDATA%\票搭子\session.dat`（实测 Electron 45 的 `safeStorage` 在本机 Win10 上跨进程重启解不开，已弃用）；拿不到系统加密时只在内存保留并提示
- 启动时用记住的登录态直接进工作台，后台 `GET /api/me` 核验：401 自动清除并提示「登录已过期」；断网/服务不可达按离线处理（仍可进工作台，状态标「离线可用」）
- 退出登录：`POST /api/logout` 作废服务端会话 + 删除 `session.dat`；登录后进入工作台壳（问候、在线状态、四模块占位），票据箱/对账/报表/打印管家在 v0.2 接入
- 前端校验与服务端一致：邮箱格式、6 位数字验证码、密码 ≥8 位且含字母和数字、两次一致；错误码逐条中文提示（验证码不对/过期/作废、邮箱或密码不对、尝试过多锁定、账号停用等）
- `app/preload.js` 新增 `authSession/authVerify/authLogin/authRefresh/authLogout`；`docs/feed.json` 与 `app/renderer/feed.json` 升 0.1.4；`docs/index.html` 下载信息与更新日志同步
- 联调：打包版 + 本地临时服务端（端口 8801、SMTP 关闭、测试密钥）走通 5 轮 34 项断言全过（申请→收码→激活→工作台→退出→错/对密码登录→重启记住→离线兜底→会话作废）

### v0.1.2 → v0.1.3（2027-01-01）

- 注册申请通道接通：`app/config.js` 的 `API_BASE` 指向 `https://ai-01.tailec0fb8.ts.net`；`apply:submit` 超时 6s → 20s
- 启动卡申请提示细化：成功 / 未开通 / 24h 频控 / 邮箱不收信或停用 / 发信失败 / 超时
- `docs/feed.json` 与 `app/renderer/feed.json` 升 0.1.3

## 改名记录

### v0.1.1 → v0.1.2（2026-12-31）

- 项目名（对外统一称谓）：汉塑票据台 / 汉塑票据平台 → **汉塑供应链智能体-票据台**；产品名 **票搭子** 不变
- GitHub 仓库名：`hansu-piaojutai` → **`hsscm-piaojutai`**；Pages 地址随之变为 <https://dayuxueai.github.io/hsscm-piaojutai/>
- `app/config.js` 的 `FEED_URL`、`docs/index.html` 下载链接、`feed.json` 更新地址全部切到新仓库

### v0.1.0 → v0.1.1（2026-12-31）

- 产品名：汉塑票据台 → **票搭子**；标语：**有搭子，不费事。**
- `package.json`：`name` → `piaodazi`，`appId` → `cn.dayuai.piaodazi`，`artifactName` → `PiaoDaZi-Setup-${version}.${ext}`
- 窗口标题 / 进程内 API：`window.hansu` → `window.piaodazi`；localStorage 键 `hansu_v1_*` → `piaodazi_v1_*`（旧版缓存不继承，无用户数据）
- 用户数据目录随产品名变为 `%APPDATA%\票搭子`

## feed.json 怎么改

`docs/feed.json` 是软件打开时拉取的公告：`update` 里 `version` 大于客户端版本就显示更新条，`ads` 按 `start`/`end` 日期上下线。改它、提交、刷新即可换广告或提示更新，**不用重新发版**；只有当客户端本身要升级时才需要重新打包。

## 版本

- `v0.1.4` 2027-01-01　账号闭环：验证码激活并设密码、邮箱+密码登录、本机 DPAPI 加密记住登录态 7 天、离线兜底、退出登录；登录后进工作台壳
- `v0.1.3` 2027-01-01　注册申请通道接通（API_BASE 指向 Funnel），申请结果提示细化，申请超时 20 秒；功能同 v0.1.2
- `v0.1.2` 2026-12-31　项目名统一为「汉塑供应链智能体-票据台」，仓库与 Pages 地址改为 `hsscm-piaojutai`，内置公告地址同步切换；功能同 v0.1.1
- `v0.1.1` 2026-12-31　正式定名「票搭子」+ 标语「有搭子，不费事。」；安装包/窗口/图标角标/官网/协议页同步更名；功能同 v0.1.0
- `v0.1.0` 2026-12-31　首个安装版：启动卡、更新提示、广告位、注册申请通道；登录与主界面 v0.2 接入
