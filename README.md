# 汉塑供应链智能体-票据台 · 票搭子

> 有搭子，不费事。

本地 Windows 软件：发票、流水、报销，一个人也能管明白。给跑外勤的业务员与一人公司。

- `app/`　Electron 桌面应用源码（v0.2.2）
- `docs/`　GitHub Pages 落地页（`index.html`、`feed.json`、隐私政策、用户协议）
- `tools/`　图标生成脚本
- `docs/server/`　注册发码服务端（零依赖 `server.js` + `install.ps1` 一键安装，部署在台式机 `E:\HansuData\`，见该目录 README）
- `app/presets.js` + `app/profile.js`　配置层（通用预设：固定空间名「个人报销 / 一人公司」、票种、用途参考池、默认打印模板、阈值；配置包校验：信用代码校验位、打印防重叠几何、导入导出）。**产品代码不写死任何公司名/税号**；`app/check_generic.js` 为构建期检查（`npm run dist` 会先跑），试点用户配置包放仓库外 `profiles/`（已 `gitignore`）

## 开发与打包

```bash
cd app
npm install
npm start          # 本地运行
npm run dist       # 打包 → dist/PiaoDaZi-Setup-0.2.2.exe
```

（国内网络可设 `ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/` 与
`ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/`。）

打包配置说明：`build.compression = maximum`；`build.electronDist` 指向仓库外的精简运行时 `.build/electron-slim`（由 `app/node_modules/electron/dist` 复制，仅保留 `zh-CN`/`en-US` 语言包并去掉未使用的 `dxcompiler.dll`），这样安装包从 119 MB 压到约 104 MB。缺这个目录时把 `electronDist` 改回 `node_modules/electron/dist` 即可。

## 上线信息（已配置好）

- 项目名：**汉塑供应链智能体-票据台**；产品名：**票搭子**
- 仓库：<https://github.com/dayuxueai/hsscm-piaojutai>
- 落地页：<https://dayuxueai.github.io/hsscm-piaojutai/>
- 公告 feed：<https://dayuxueai.github.io/hsscm-piaojutai/feed.json>
- 下载（Releases）：<https://github.com/dayuxueai/hsscm-piaojutai/releases/latest>
- `app/config.js` 的 `FEED_URL` 已填 Pages 地址，`API_BASE` 已填注册服务公网入口 `https://ai-01.tailec0fb8.ts.net`（台式机 ai-01 上的服务 + Tailscale Funnel，台式机与 Tailscale 需保持在线）；`docs/index.html` 的大小/SHA-256 按当前 v0.2.2 安装包填好（见下）。

每次重新打包安装包的顺序：
1. `cd app && npm run dist` → `dist/PiaoDaZi-Setup-<版本>.exe`；
2. 用 `python -c "import hashlib;print(hashlib.sha256(open(r'dist/PiaoDaZi-Setup-0.2.2.exe','rb').read()).hexdigest())"` 算新值，同步到 `docs/index.html` 的「大小」与「SHA-256」；
3. 推送到远端（本机 `git push` 不通时走 GitHub API）；
4. 在 Releases 里给新版本标签上传 exe（旧版本保留）。

> 临时调试可不重打包：在 `%APPDATA%\票搭子\config.json` 写 `{"FEED_URL":"https://..."}` 即可覆盖内置配置。

## 版本记录

### v0.2.1 → v0.2.2（2027-01-01，同日二次修正）

实机反馈「按原图就超框了、四份对不齐」后的修正（只动打印安全边距，其余同 v0.2.1）：

- **安全线 4.1mm → 8mm（四边对称）**：4.1mm 只比打印驱动报的可打印边界（3.98/3.98/4.02/2.84mm）多 0.08mm，WPS 一取整就判「超出可打印区域」：选「原图/实际大小」被裁边，选「适合」被缩到约 93% 并平移（实测照片量得左右留白 27/10mm、上下 9/18mm）。8mm 比最大边界多近 4mm、比喷墨机常见 5mm 下边距多 3mm，选「原图 / 实际大小 100%」不再报超框、照原尺寸出
- **默认票面宽 122 → 110mm**（110×73.3mm；右下锚定、距右/下 8mm；距左上 25×15 粘贴位 0.67mm 不重叠）；裁切虚线/十字收进 10.5mm（臂端正好落在 8mm 线上）、校准页外框 8.4mm 起（280.2×193.2）
- 容量：8mm 边距 + 25×15 粘贴位下，1.5:1 票最大 111mm 宽；默认模板净距 0.67mm，提醒阈值 `paste_warn_mm` 0.4 → 0.5mm
- 界面/校准页文案同步为「打印方式选原图 / 实际大小 100%、页边距保持默认不用改」
- v0.2.2 安装包 104.3 MB，SHA-256 9b72a65bbdeba1c8a0450b895340acf4d67bf1fa3df48cc1f985185ed74f6d5a

### v0.2.0 → v0.2.1（2027-01-01）

打印管家按真实票据实测定版（只动打印，其余功能同 v0.2.0）：

- **票面宽 122mm 定版**：A4 横向 2×2 四等分，票面（1.5:1）122×81.3mm 右下对齐、距右/下 4.1mm、不缩小；左上 25×15mm 粘贴位留白（不印任何东西）；票面与粘贴位净距 0.47mm（不重叠）
- **边距基准改为打印机默认页边距**：WPS 页边距默认 上 3.98 / 左 3.98 / 右 4.02 / 下 2.84mm → 取最大 4.02 上取整 4.1mm 作四边对称安全线；裁切虚线/十字/票面/校准页外框全部收进 ≥4.1mm，四格沿纸中线 148.5 / 105mm 严格对称（默认页边距不用改，打印方式选「实际大小 / 100%」）
- **按 PDF /CropBox 裁票面**：整页 A4 + 票面框的电子发票（如过路费/通行费）按 CropBox 裁出票面本体再贴，不再缩成一小块
- **只排版、单纯打印**：票面下方不印任何备注/角标（`corner_label.enabled = false`），序号仍在账本与《费用明细表》
- **打印提醒落地**：打印管家卡片常显「打印提醒」（打印方式选「实际大小 / 100%」、页边距保持默认不用改），生成结果、配置向导第 5 步、试印校准页、工作台脚注同步
- 新增 `print.paste_warn_mm`（默认 0.4mm，票面与粘贴位净距提醒阈值）；拼版贴边浮点容差 0.001mm
- 修复 `outputs/` 样例、界面文案（票面 100mm → 122mm）；v0.2.1 安装包 104.3 MB，SHA-256 9e9682a4a4f0cb13fb8ef2b9e711609e1615bec465caf5621659ea7138b81ca5

### v0.1.4 → v0.2.0（2027-01-01）

v0.2 六批功能全部落地并一次打包：

- **配置向导（第 1 批）**：首次启动 5 步向导（导入配置包/新建 → 认门 → 主体建档含税号校验 → 票种与置顶用途 → 打印模板确认 + 试印校准页/示例拼版）；「个人报销 / 一人公司」两空间名固定；配置包可导出/导入
- **票据箱（第 2 批）**：投递 → 四道关（主体路由 / 指纹去重 / 归类 / 闭环核验）→ 三色出口（绿直接入账、黄待认领、红处理清单），原件本地留存
- **打印管家（第 3 批）**：已入账票据按「空间 + 批次」出 A4 横向 2×2 拼版 PDF（票面宽 100mm 右下对齐、左上 25×15mm 粘贴位留白、左下角标序号｜批次｜用途｜金额），支持 PDF/JPG/PNG/BMP
- **账本（第 4 批）**：已入账台账（一行一票，批次内序号与拼版角标/明细表同号），按空间分开看，可导出《费用明细表》xlsx
- **对账（第 5 批）**：一人公司导入银行流水（xlsx/csv）做流水佐证，未收/待付手填只落「待佐证」、流水匹配才转正，已确认/待佐证两列分离；个人报销按票据×行程核对（T00–T06）
- **报表（第 6 批）**：月度汇总 + 费用分类占比（整页只 1 个图），一人公司带流水佐证条与未收/待付，个人报销按报销单批次/行程/票据汇总；可导出月度报表 xlsx
- 新增应用图标（扁平活页环，16/24/32 任务栏小图标单独简化）随安装包生效；v0.2.0 安装包 104.3 MB，SHA-256 8a42b9fc931a3e68cc7463c89bfbd063c8d1db5a5fba372f5224f80131eaefa5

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

- `v0.2.2` 2027-01-01　打印安全线 4.1 → 8mm（原图 100% 不报超框）、默认票面 110mm；裁切/十字收进 10.5mm、校准页 8.4mm
- `v0.2.1` 2027-01-01　打印管家实测定版：票面 122mm、默认页边距 4.1mm 对称安全线、CropBox 裁票面、票面无角标；打印只用「实际大小 / 100%」
- `v0.2.0` 2027-01-01　v0.2 六大功能齐：配置向导、票据箱、打印管家、账本、对账、报表；新图标随包生效
- `v0.1.4` 2027-01-01　账号闭环：验证码激活并设密码、邮箱+密码登录、本机 DPAPI 加密记住登录态 7 天、离线兜底、退出登录；登录后进工作台壳
- `v0.1.3` 2027-01-01　注册申请通道接通（API_BASE 指向 Funnel），申请结果提示细化，申请超时 20 秒；功能同 v0.1.2
- `v0.1.2` 2026-12-31　项目名统一为「汉塑供应链智能体-票据台」，仓库与 Pages 地址改为 `hsscm-piaojutai`，内置公告地址同步切换；功能同 v0.1.1
- `v0.1.1` 2026-12-31　正式定名「票搭子」+ 标语「有搭子，不费事。」；安装包/窗口/图标角标/官网/协议页同步更名；功能同 v0.1.0
- `v0.1.0` 2026-12-31　首个安装版：启动卡、更新提示、广告位、注册申请通道；登录与主界面 v0.2 接入
