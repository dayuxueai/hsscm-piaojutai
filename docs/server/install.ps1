# PiaoDaZi auth server one-click installer for Windows (ASCII only, safe for PowerShell 5.1)
# Run in PowerShell:
#   [Net.ServicePointManager]::SecurityProtocol='Tls12'; irm https://dayuxueai.github.io/hsscm-piaojutai/server/install.ps1 | iex
# Optional env overrides:
#   HS_ROOT     install root (default E:\HansuData)
#   HS_NOTASK=1 skip scheduled task / firewall (for testing)
#   HS_SMTP_PASS  QQ Mail SMTP auth code (if not set, script asks)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$Root = if ($env:HS_ROOT) { $env:HS_ROOT } else { 'E:\HansuData' }
$Base = 'https://dayuxueai.github.io/hsscm-piaojutai/server'
$NoTask = ($env:HS_NOTASK -eq '1')
$Port = 8787

Write-Host ''
Write-Host '== PiaoDaZi auth server installer =='
Write-Host ('Install root : ' + $Root)

function Get-LocalHealth {
  param([int]$P)
  $tcp = New-Object System.Net.Sockets.TcpClient
  try {
    $iar = $tcp.BeginConnect('127.0.0.1', $P, $null, $null)
    if (-not $iar.AsyncWaitHandle.WaitOne(1500)) { return $null }
    $tcp.EndConnect($iar)
    $ns = $tcp.GetStream()
    $ns.ReadTimeout = 2000
    $req = [Text.Encoding]::ASCII.GetBytes("GET /health HTTP/1.1`r`nHost: 127.0.0.1`r`nConnection: close`r`n`r`n")
    $ns.Write($req, 0, $req.Length)
    $sr = New-Object IO.StreamReader($ns, [Text.Encoding]::UTF8)
    $txt = $sr.ReadToEnd()
    if ($txt -match '(?s)^HTTP/1\.1 200.*?\r\n\r\n(.*)$') { return $Matches[1].Trim() }
    return ''
  } catch {
    return $null
  } finally {
    try { $tcp.Close() } catch {}
  }
}

# 1. node check
$cmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $cmd) {
  Write-Host 'ERROR: node.exe not found. Install Node.js LTS first, then reopen PowerShell.'
  return
}
$nodeExe = $cmd.Source
$nodeVer = (& $nodeExe -v)
Write-Host ('node         : ' + $nodeVer)

# 2. dirs
foreach ($d in @($Root, (Join-Path $Root 'app'), (Join-Path $Root 'data'), (Join-Path $Root 'data\cache'), (Join-Path $Root 'logs'), (Join-Path $Root 'secrets'), (Join-Path $Root 'backups'))) {
  if (-not (Test-Path $d)) { New-Item -ItemType Directory -Path $d -Force | Out-Null }
}

[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

function Get-RemoteFile {
  param([string]$Url, [string]$OutFile)
  for ($i = 1; $i -le 3; $i++) {
    try {
      Invoke-WebRequest -UseBasicParsing -Uri $Url -OutFile $OutFile -TimeoutSec 60
      return
    } catch {
      Write-Host ('  retry ' + $i + ' : ' + $_.Exception.Message)
      Start-Sleep -Seconds 2
    }
  }
  throw ('download failed: ' + $Url)
}

# 3. download server.js and feed.json
Write-Host '-> downloading server.js ...'
Get-RemoteFile -Url ($Base + '/server.js') -OutFile (Join-Path $Root 'app\server.js')

Write-Host '-> downloading feed.json ...'
try {
  Get-RemoteFile -Url 'https://dayuxueai.github.io/hsscm-piaojutai/feed.json' -OutFile (Join-Path $Root 'data\feed.json')
} catch {
  Write-Host ('  (feed.json skipped: ' + $_.Exception.Message + ')')
}

# 4. write secrets/.env once
$envFile = Join-Path $Root 'secrets\.env'
if (-not (Test-Path $envFile)) {
  $smtpPass = $env:HS_SMTP_PASS
  if (-not $smtpPass) {
    Write-Host ''
    Write-Host 'QQ Mail SMTP auth code (16 chars) is needed to send verification mails.'
    Write-Host 'Paste the code here and press Enter. (Leave empty to skip: mails stay disabled.)'
    $smtpPass = Read-Host 'SMTP auth code'
  }
  if ($smtpPass) { $smtpPass = $smtpPass.Trim() }

  $mailName = ([string][char]0x7968) + ([char]0x642D) + ([char]0x5B50)  # PiaoDaZi in Chinese
  $hex1 = [Guid]::NewGuid().ToString('N') + [Guid]::NewGuid().ToString('N')
  $hex2 = [Guid]::NewGuid().ToString('N') + [Guid]::NewGuid().ToString('N')
  $lines = @(
    '# PiaoDaZi auth server config. Keep private. Do not commit or share.',
    'HOST=0.0.0.0',
    'PORT=8787',
    'PUBLIC_BASE_URL=',
    'SMTP_HOST=smtp.qq.com',
    'SMTP_PORT=465',
    'SMTP_USER=690772031@qq.com',
    ('SMTP_PASS=' + $smtpPass),
    'ADMIN_EMAIL=690772031@qq.com',
    ('MAIL_FROM_NAME=' + $mailName),
    'REVIEW_MODE=auto',
    'AGREEMENT_VERSION=2026-12-31',
    ('HMAC_SECRET=' + $hex1),
    ('TOKEN_SECRET=' + $hex2),
    'TRUST_PROXY=1'
  )
  [IO.File]::WriteAllText($envFile, (($lines -join "`n") + "`n"), (New-Object System.Text.UTF8Encoding($false)))
  Write-Host ('-> wrote ' + $envFile)
  if (-not $smtpPass) {
    Write-Host 'WARNING: SMTP code is empty. Mails are disabled until SMTP_PASS is filled in secrets\.env.'
  }
} else {
  Write-Host ('-> keep existing ' + $envFile)
}

# 4b. normalise PORT in secrets/.env to 8787 (a stale PORT line must not hijack the service)
$envText = [IO.File]::ReadAllText($envFile)
$hadPort = $false
$envOut = @()
foreach ($ln in ($envText -split "`r?`n")) {
  if ($ln -match '^\s*PORT\s*=') {
    if ($ln.Trim() -ne 'PORT=8787') { Write-Host ('  fixing PORT line in .env (was: ' + $ln.Trim() + ')') }
    if (-not $hadPort) { $envOut += 'PORT=8787'; $hadPort = $true }
  } elseif ($ln -ne '') {
    $envOut += $ln
  }
}
if (-not $hadPort) { $envOut += 'PORT=8787' }
[IO.File]::WriteAllText($envFile, (($envOut -join "`n") + "`n"), (New-Object System.Text.UTF8Encoding($false)))
Write-Host ('-> .env PORT=8787 locked (env:PORT=' + $(if ($env:PORT) { $env:PORT } else { 'unset' }) + ', secrets/.env takes precedence)')

# 5. register scheduled task (start at boot, no login required) + firewall (private only)
if ($NoTask) {
  Write-Host '-> HS_NOTASK=1 : skip scheduled task and firewall'
} else {
  $serverJs = Join-Path $Root 'app\server.js'
  Write-Host '-> registering scheduled task PiaoDaZiAuth (ONSTART, SYSTEM) ...'
  $taskOk = $false
  try {
    $action = New-ScheduledTaskAction -Execute $nodeExe -Argument ('"' + $serverJs + '"') -WorkingDirectory (Split-Path $serverJs -Parent)
    $trigger = New-ScheduledTaskTrigger -AtStartup
    $principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
    $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero)
    try { Stop-ScheduledTask -TaskName 'PiaoDaZiAuth' -ErrorAction SilentlyContinue } catch {}
    Start-Sleep -Milliseconds 700
    Register-ScheduledTask -TaskName 'PiaoDaZiAuth' -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
    Start-ScheduledTask -TaskName 'PiaoDaZiAuth'
    $taskOk = $true
    Write-Host '  scheduled task created and started'
  } catch {
    Write-Host ('  WARNING: scheduled task failed: ' + $_.Exception.Message)
    Write-Host '  Run PowerShell as Administrator and run this installer again.'
  }
  & netsh.exe advfirewall firewall delete rule name="PiaoDaZiAuth 8787" | Out-Null
  & netsh.exe advfirewall firewall add rule name="PiaoDaZiAuth 8787" dir=in action=allow protocol=TCP localport=8787 profile=any | Out-Null
  Write-Host '  firewall rule added (TCP 8787, all profiles)'

  # 6. health check (raw socket, proxy-free)
  Start-Sleep -Seconds 3
  $ok = $false
  $health = $null
  for ($i = 1; $i -le 6; $i++) {
    $health = Get-LocalHealth -P $Port
    if ($health) {
      Write-Host ('HEALTH OK: ' + $health)
      $ok = $true
      break
    }
    Start-Sleep -Seconds 1
  }
  if (-not $ok) {
    Write-Host ''
    Write-Host 'HEALTH CHECK FAILED. Diagnostics (please take a photo of everything below):'
    $t = Get-ScheduledTask -TaskName 'PiaoDaZiAuth' -ErrorAction SilentlyContinue
    if ($t) {
      $ti = Get-ScheduledTaskInfo -TaskName 'PiaoDaZiAuth' -ErrorAction SilentlyContinue
      Write-Host ('  task state  : ' + $t.State + ' | last result : ' + $ti.LastTaskResult + ' (0x' + ('{0:X8}' -f $ti.LastTaskResult) + ')')
      Write-Host ('  task action : ' + $t.Actions[0].Execute + ' ' + $t.Actions[0].Arguments)
    } else {
      Write-Host '  task state  : NOT FOUND'
    }
    Write-Host ('  system env PORT : ' + $(if ($env:PORT) { $env:PORT } else { '(not set)' }))
    $portHit = Select-String -Path $envFile -Pattern '^\s*PORT\s*=' -ErrorAction SilentlyContinue | Select-Object -First 1
    Write-Host ('  .env PORT line  : ' + $(if ($portHit) { $portHit.Line } else { '(missing)' }))
    foreach ($pp in @(8080, 8787)) {
      $c = Get-NetTCPConnection -LocalPort $pp -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
      if ($c) {
        $pr = Get-Process -Id $c.OwningProcess -ErrorAction SilentlyContinue
        Write-Host ('  port ' + $pp + '     : LISTENING by pid ' + $c.OwningProcess + ' ' + $(if ($pr) { $pr.ProcessName } else { '?' }))
      } else {
        Write-Host ('  port ' + $pp + '     : free')
      }
    }
    $ls = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
    if ($ls) { Write-Host '  port 8787   : LISTENING' } else { Write-Host '  port 8787   : NOT listening' }
    $logFile = Join-Path $Root 'logs\server.log'
    Write-Host '  --- server.log (tail 15) ---'
    if (Test-Path $logFile) { Get-Content $logFile -Tail 15 | ForEach-Object { Write-Host ('  ' + $_) } } else { Write-Host '  (no server.log)' }
    Write-Host '  --- foreground node test (4s) ---'
    $fgOut = Join-Path $env:TEMP 'pd_fg_out.log'
    $fgErr = Join-Path $env:TEMP 'pd_fg_err.log'
    Remove-Item $fgOut, $fgErr -ErrorAction SilentlyContinue
    try {
      $fg = Start-Process -FilePath $nodeExe -ArgumentList ('"' + $serverJs + '"') -WorkingDirectory (Split-Path $serverJs -Parent) -RedirectStandardOutput $fgOut -RedirectStandardError $fgErr -PassThru -WindowStyle Hidden
      Start-Sleep -Seconds 4
      if ($fg.HasExited) { Write-Host ('  node exited quickly, code=' + $fg.ExitCode) } else { Write-Host '  node stays alive in foreground (killing test copy)'; Stop-Process -Id $fg.Id -Force -ErrorAction SilentlyContinue }
    } catch {
      Write-Host ('  foreground test error: ' + $_.Exception.Message)
    }
    foreach ($f in @($fgOut, $fgErr)) {
      if (Test-Path $f) { Get-Content $f -ErrorAction SilentlyContinue | Select-Object -First 20 | ForEach-Object { Write-Host ('  | ' + $_) } }
    }
    Write-Host ''
    Write-Host 'Window will stay open. Take a photo of this screen, then press Enter to close.'
    [void](Read-Host)
    return
  }

  # 7. public entry: Tailscale Funnel on local port 8787 (free, fixed URL)
  if ($env:HS_NOFUNNEL -ne '1') {
    $tsCandidates = @('C:\Program Files\Tailscale\tailscale.exe', 'C:\Program Files (x86)\Tailscale\tailscale.exe')
    $ts = $null
    foreach ($c in $tsCandidates) { if (Test-Path $c) { $ts = $c; break } }
    if ($ts) {
      Write-Host ''
      Write-Host '-> enabling Tailscale Funnel for port 8787 ...'
      $funnelOut = & $ts funnel --bg 8787 2>&1
      $funnelOut | ForEach-Object { Write-Host ('  ' + $_) }
      if ($LASTEXITCODE -ne 0) {
        Write-Host '  WARNING: funnel command failed. Run this line manually later:'
        Write-Host ('  & "' + $ts + '" funnel --bg 8787')
      }
    } else {
      Write-Host '  WARNING: tailscale.exe not found. Enable Funnel manually on the machine that runs Tailscale.'
    }
  }
}

Write-Host ''
Write-Host 'DONE.'
Write-Host ('  server  : ' + (Join-Path $Root 'app\server.js'))
Write-Host ('  data    : ' + (Join-Path $Root 'data\auth.db'))
Write-Host ('  secrets : ' + $envFile)
Write-Host '  check   : http://127.0.0.1:8787/health'
