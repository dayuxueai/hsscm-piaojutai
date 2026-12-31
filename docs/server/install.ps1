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

# 1. node check
$cmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $cmd) {
  Write-Host 'ERROR: node.exe not found. Install Node.js LTS first, then reopen PowerShell.'
  exit 1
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
    Register-ScheduledTask -TaskName 'PiaoDaZiAuth' -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
    Start-ScheduledTask -TaskName 'PiaoDaZiAuth'
    $taskOk = $true
    Write-Host '  scheduled task created and started'
  } catch {
    Write-Host ('  WARNING: scheduled task failed: ' + $_.Exception.Message)
    Write-Host '  Run PowerShell as Administrator and run this installer again.'
  }
  & netsh.exe advfirewall firewall add rule name="PiaoDaZiAuth 8787" dir=in action=allow protocol=TCP localport=8787 profile=private | Out-Null
  Write-Host '  firewall rule added (private profile, TCP 8787)'

  # 6. health check
  Start-Sleep -Seconds 3
  $ok = $false
  for ($i = 1; $i -le 5; $i++) {
    try {
      $h = Invoke-WebRequest -UseBasicParsing -Uri ('http://127.0.0.1:' + $Port + '/health') -TimeoutSec 5
      Write-Host ('HEALTH OK: ' + $h.Content)
      $ok = $true
      break
    } catch {
      Start-Sleep -Seconds 2
    }
  }
  if (-not $ok) {
    Write-Host 'HEALTH CHECK FAILED. Last lines of logs\server.log:'
    $logFile = Join-Path $Root 'logs\server.log'
    if (Test-Path $logFile) { Get-Content $logFile -Tail 12 | ForEach-Object { Write-Host ('  ' + $_) } }
    exit 1
  }
}

Write-Host ''
Write-Host 'DONE.'
Write-Host ('  server  : ' + (Join-Path $Root 'app\server.js'))
Write-Host ('  data    : ' + (Join-Path $Root 'data\auth.db'))
Write-Host ('  secrets : ' + $envFile)
Write-Host '  check   : http://127.0.0.1:8787/health'
