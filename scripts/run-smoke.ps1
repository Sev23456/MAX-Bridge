# Приёмочный прогон на мок-боте Telegram (без реальных токенов).
# Проверяет: 20 сообщений с медиа, дедупликацию, задержку, возобновление после перезапуска.
# Запуск: pwsh -File scripts/run-smoke.ps1
$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..')

function Read-DotEnv([string]$path) {
    $map = @{}
    foreach ($line in Get-Content -LiteralPath $path -Encoding UTF8) {
        $t = $line.Trim()
        if (-not $t -or $t.StartsWith('#')) { continue }
        $i = $t.IndexOf('=')
        if ($i -lt 1) { continue }
        $map[$t.Substring(0, $i).Trim()] = $t.Substring($i + 1).Trim()
    }
    return $map
}

function Wait-Health([int]$timeoutSec = 180) {
    $deadline = (Get-Date).AddSeconds($timeoutSec)
    while ((Get-Date) -lt $deadline) {
        try {
            $r = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:5678/healthz' -TimeoutSec 3
            if ($r.StatusCode -eq 200) { return }
        } catch { }
        Start-Sleep -Seconds 3
    }
    throw 'n8n не ответил на /healthz'
}

function Find-Node {
    $cmd = Get-Command node -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    foreach ($p in @('C:\Program Files\nodejs\node.exe', (Join-Path $env:LOCALAPPDATA 'Programs\nodejs\node.exe'))) {
        if (Test-Path $p) { return $p }
    }
    throw 'Node.js не найден'
}

if (-not (Test-Path '.env')) { throw 'Нет .env (скопируйте .env.example и заполните).' }
$cfg = Read-DotEnv (Join-Path (Get-Location) '.env')

# Подменяем Bot API на мок и включаем профиль test.
$env:COMPOSE_PROFILES = 'test'
$env:TELEGRAM_API_BASE = 'http://mock-telegram:8080'

Write-Host 'Сборка и запуск (профиль test)...'
docker compose --profile test up -d --build
if ($LASTEXITCODE -ne 0) { throw 'docker compose up failed' }

& (Join-Path $PSScriptRoot 'bootstrap.ps1') -SkipWappi
if ($LASTEXITCODE -ne 0) { throw 'bootstrap failed' }

$hookUrl = 'http://127.0.0.1:5678/webhook/wappi-max?token=' + $cfg['WEBHOOK_SECRET']
for ($i = 0; $i -lt 45; $i++) {
    try {
        $r = Invoke-WebRequest -UseBasicParsing -Method Post -Uri $hookUrl -ContentType 'application/json' -Body '{"messages":[]}' -TimeoutSec 5
        if ($r.StatusCode -eq 200) { break }
    } catch { }
    Start-Sleep -Seconds 2
}

Write-Host 'Очистка мока...'
try { Invoke-RestMethod -Method Delete -Uri 'http://127.0.0.1:8081/__calls' | Out-Null } catch { }

$node = Find-Node
$env:BRIDGE_URL = 'http://127.0.0.1:5678'
$env:WEBHOOK_SECRET = $cfg['WEBHOOK_SECRET']
$env:MOCK_URL = 'http://127.0.0.1:8081'
$env:MEDIA_BASE = 'http://mock-telegram:8080/media'

Write-Host ''
Write-Host '=== Этап 1: 20 сообщений, медиа, дубли, задержка ==='
& $node 'tests/smoke.mjs'
$smoke = $LASTEXITCODE

if ($smoke -eq 0) {
    Write-Host ''
    Write-Host '=== Этап 2: перезапуск n8n ==='
    docker compose restart n8n | Out-Null
    Wait-Health
    for ($i = 0; $i -lt 45; $i++) {
        try {
            $r = Invoke-WebRequest -UseBasicParsing -Method Post -Uri $hookUrl -ContentType 'application/json' -Body '{"messages":[]}' -TimeoutSec 5
            if ($r.StatusCode -eq 200) { break }
        } catch { }
        Start-Sleep -Seconds 2
    }
    Write-Host 'n8n поднялся, отправляю новое сообщение...'
    & $node 'tests/after-restart.mjs'
    $restart = $LASTEXITCODE
} else {
    $restart = 1
}

Write-Host ''
Write-Host 'Чтобы вернуться к реальному Telegram:'
Write-Host '  Remove-Item Env:COMPOSE_PROFILES, Env:TELEGRAM_API_BASE'
Write-Host '  docker compose up -d --force-recreate n8n'
if ($smoke -eq 0 -and $restart -eq 0) {
    Write-Host 'ИТОГ: ПРИЁМКА ПРОЙДЕНА'
    exit 0
}
Write-Host 'ИТОГ: ПРИЁМКА НЕ ПРОЙДЕНА'
exit 1
