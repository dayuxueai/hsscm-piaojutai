# 票搭子 · 注册发码服务端（部署说明）

零依赖单文件：`server.js`（Node 内置模块，SQLite 用 `node:sqlite`），跑在台式机 `ai-01` 的 `E:\HansuData\`。

## 一键安装（台式机 PowerShell）

```powershell
[Net.ServicePointManager]::SecurityProtocol='Tls12'; irm https://dayuxueai.github.io/hsscm-piaojutai/server/install.ps1 | iex
```

脚本会做：建目录 → 下载 `server.js` 与 `feed.json` → 写 `secrets\.env`（会问你粘贴 QQ 邮箱 16 位 SMTP 授权码）→ 注册计划任务 `PiaoDaZiAuth`（开机自启、SYSTEM、不依赖登录）→ 加私有网络防火墙规则 → 起服务并自检 `/health`。

## 目录

```
E:\HansuData\
├─ app\server.js        服务端
├─ data\auth.db         SQLite 主库（WAL）
├─ data\feed.json       /api/feed 兜底
├─ backups\             auth-YYYYMMDD.db 每日自动备份（VACUUM INTO，保留 30 天）
├─ logs\                server.log / smtp.log / audit.log
└─ secrets\.env         SMTP 授权码、HMAC/TOKEN 密钥（不进仓库、不分享）
```

## 接口

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/health` | 存活检查 |
| POST | `/api/apply` | 提交申请（限流：同邮箱 24h 1 次；同 IP 24h 3 次、1h 6 次）→ 自动过筛即发 6 位码 |
| POST | `/api/verify` | 邮箱 + 6 位码 + 密码 → 建号并返回 token（7 天） |
| POST | `/api/login` | 邮箱 + 密码 → token（同 IP 60 秒 5 次失败锁） |
| POST | `/api/logout` | 作废 token |
| GET | `/api/me` | 当前账号信息 |
| GET | `/api/feed` | 兜底公告 |
| POST | `/api/events` | 匿名打点（可选） |
| GET/POST | `/approve?t=...` | 审批/处置页（一次性 token，24h）：通过并下发验证码 / 停用并拉黑 / 忽略 |

## .env 键

`HOST` `PORT` `PUBLIC_BASE_URL` `SMTP_HOST` `SMTP_PORT` `SMTP_USER` `SMTP_PASS` `ADMIN_EMAIL` `MAIL_FROM_NAME` `REVIEW_MODE`（auto / manual）`AGREEMENT_VERSION` `HMAC_SECRET` `TOKEN_SECRET` `TRUST_PROXY`（默认 1，经隧道取 X-Forwarded-For / CF-Connecting-IP）

## 与方案的差异（落地取舍）

- 密码哈希用 Node 内置 **scrypt**（N=16384,r=8,p=1，64 字节）替代 Argon2id：Argon2id 需原生依赖，为坚持「零依赖、不装 npm 包」改用内置 scrypt，强度同级。
- 敏感词/联系方式走「标红不拦」：写进管理员副本邮件并标 `screen_result=review`，自动模式仍发码；想先审后发把 `.env` 的 `REVIEW_MODE=manual` 改掉重启任务。
- 审批页里的「停用并拉黑」写 `bans` 并置 `users.status=disabled`，同时作废未用验证码、清会话。

## 运维

- 改 `.env` 或换 `server.js`：重新跑一键安装命令（保留现有 `.env`），或 `schtasks /End /TN PiaoDaZiAuth` 后 `schtasks /Run /TN PiaoDaZiAuth`。
- 看日志：`Get-Content E:\HansuData\logs\server.log -Tail 30`。
- 公网入口（Tailscale Funnel / Cloudflare Tunnel）接好后，把 `PUBLIC_BASE_URL` 填成公网地址并重启任务；客户端 `app/config.js` 的 `API_BASE` 填同一个地址重打包。
