# Разворачивание и первичная настройка моста MAX -> Telegram.
# Запуск из корня проекта:  powershell -ExecutionPolicy Bypass -File scripts\bootstrap.ps1
param(
    [switch]$SkipWappi
)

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
    throw 'n8n не ответил на /healthz за отведённое время'
}

if (-not (Test-Path '.env')) {
    throw 'Нет файла .env. Скопируйте .env.example в .env и заполните значения.'
}

$cfg = Read-DotEnv (Join-Path (Get-Location) '.env')
foreach ($required in @('POSTGRES_PASSWORD', 'N8N_ENCRYPTION_KEY', 'WEBHOOK_URL', 'WEBHOOK_SECRET', 'TELEGRAM_BOT_TOKEN', 'TELEGRAM_OWNER_CHAT_ID')) {
    if (-not $cfg[$required] -or $cfg[$required] -like 'CHANGE_ME*') {
        throw "В .env не заполнено: $required"
    }
}

Write-Host '1/6 Поднимаю контейнеры...'
docker compose up -d
if ($LASTEXITCODE -ne 0) { throw 'docker compose up завершился с ошибкой' }

Wait-Health

if ($cfg['WEBHOOK_URL'] -like '*example.com*' -and $cfg['CLOUDPUB_TOKEN']) {
    Write-Host '  определяю публичный адрес CloudPub...'
    $pub = $null
    $deadline = (Get-Date).AddSeconds(120)
    while ((Get-Date) -lt $deadline -and -not $pub) {
        $log = (docker logs max-bridge-cloudpub --tail 100 2>&1 | Out-String)
        if ($log -match '(https://[a-z0-9-]+\.cloudpub\.ru)') { $pub = $Matches[1] }
        if (-not $pub) { Start-Sleep -Seconds 2 }
    }
    if ($pub) {
        $envPath = Join-Path (Get-Location) '.env'
        $e = [System.IO.File]::ReadAllText($envPath, [System.Text.Encoding]::UTF8)
        $e = [regex]::Replace($e, '(?m)^WEBHOOK_URL=.*$', "WEBHOOK_URL=$pub")
        $e = [regex]::Replace($e, '(?m)^N8N_HOST=.*$', "N8N_HOST=$($pub -replace 'https://','')")
        $e = [regex]::Replace($e, '(?m)^N8N_PROTOCOL=.*$', 'N8N_PROTOCOL=https')
        [System.IO.File]::WriteAllText($envPath, $e, (New-Object System.Text.UTF8Encoding($false)))
        $cfg = Read-DotEnv $envPath
        docker compose up -d --force-recreate n8n | Out-Null
        Wait-Health
        Write-Host "  адрес: $pub"
    } else {
        Write-Host '  ! CloudPub не отдал адрес — проверьте CLOUDPUB_TOKEN и логи контейнера'
    }
}

Write-Host '2/6 Проверяю владельца n8n...'
if (-not $cfg['N8N_OWNER_PASSWORD']) {
    $bytes = New-Object byte[] 8
    [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    $hex = ($bytes | ForEach-Object { $_.ToString('x2') }) -join ''
    $ownerPw = "Mb-$hex-A1"
    $ownerEmail = if ($cfg['N8N_OWNER_EMAIL']) { $cfg['N8N_OWNER_EMAIL'] } else { 'owner@example.com' }
    $body = @{ email = $ownerEmail; firstName = 'MAX'; lastName = 'Bridge'; password = $ownerPw } | ConvertTo-Json
    try {
        Invoke-RestMethod -Method Post -Uri 'http://127.0.0.1:5678/rest/owner/setup' -ContentType 'application/json' -Body $body -TimeoutSec 20 | Out-Null
        [System.IO.File]::AppendAllText((Join-Path (Get-Location) '.env'), "`n# Владелец n8n`nN8N_OWNER_EMAIL=$ownerEmail`nN8N_OWNER_PASSWORD=$ownerPw`n", (New-Object System.Text.UTF8Encoding($false)))
        Write-Host "  владелец создан: $ownerEmail"
    } catch {
        Write-Host '  владелец уже создан — пропускаю'
    }
} else {
    Write-Host '  владелец уже настроен в .env'
}

Write-Host '3/6 Готовлю учётные данные Postgres для n8n...'
New-Item -ItemType Directory -Force -Path 'secrets' | Out-Null
$cred = [ordered]@{
    id   = 'maxbridge-pg'
    name = 'MAX Bridge Postgres'
    type = 'postgres'
    data = [ordered]@{
        host     = 'postgres'
        port     = 5432
        database = $cfg['POSTGRES_DB']
        user     = $cfg['POSTGRES_USER']
        password = $cfg['POSTGRES_PASSWORD']
    }
}
$json = ConvertTo-Json -InputObject @($cred) -Depth 5
[System.IO.File]::WriteAllText((Join-Path (Get-Location) 'secrets\postgres-cred.json'), $json, (New-Object System.Text.UTF8Encoding($false)))

docker compose exec -T n8n n8n import:credentials --input=/secrets/postgres-cred.json
if ($LASTEXITCODE -ne 0) { Write-Host '  ! не удалось импортировать креды (возможно, уже есть)' }

Write-Host '4/6 Импортирую воркфлоу...'
docker compose exec -T n8n n8n import:workflow --separate --input=/workflows
if ($LASTEXITCODE -ne 0) { throw 'не удалось импортировать воркфлоу' }

Write-Host '5/6 Публикую воркфлоу...'
foreach ($file in Get-ChildItem 'workflows\json\*.json') {
    $id = (Get-Content -Raw -LiteralPath $file.FullName | ConvertFrom-Json).id
    if (-not $id) { continue }
    docker compose exec -T n8n n8n publish:workflow --id=$id 2>&1 | Out-Null
    if ($LASTEXITCODE -eq 0) { Write-Host "  published: $id" } else { Write-Host "  ! не удалось опубликовать $id" }
}

docker compose restart n8n | Out-Null
Wait-Health

Write-Host '6/6 Настраиваю вебхук Wappi...'
$base = $cfg['WEBHOOK_URL'].TrimEnd('/')
$hook = "$base/webhook/wappi-max?token=$($cfg['WEBHOOK_SECRET'])"

Write-Host '  жду регистрации вебхука...'
$deadline = (Get-Date).AddSeconds(90)
while ((Get-Date) -lt $deadline) {
    try {
        $r = Invoke-WebRequest -UseBasicParsing -Method Post -Uri $hook -ContentType 'application/json' -Body '{"messages":[]}' -TimeoutSec 5
        if ($r.StatusCode -eq 200) { Write-Host '  вебхук активен'; break }
    } catch { }
    Start-Sleep -Seconds 2
}

if ($SkipWappi -or -not $cfg['WAPPI_TOKEN'] -or -not $cfg['WAPPI_PROFILE_ID']) {
    Write-Host '  WAPPI_TOKEN / WAPPI_PROFILE_ID не заданы — настройте вручную:'
    Write-Host "  URL: $hook"
} else {
    $headers = @{ Authorization = $cfg['WAPPI_TOKEN'] }
    $profile = [uri]::EscapeDataString($cfg['WAPPI_PROFILE_ID'])
    $enc = [uri]::EscapeDataString($hook)
    $wappiBase = $cfg['WAPPI_BASE_URL'].TrimEnd('/')
    $setUrl = "$wappiBase/maxapi/webhook/url/set?profile_id=$profile&url=$enc"
    $res = Invoke-RestMethod -Method Post -Uri $setUrl -Headers $headers -TimeoutSec 30
    Write-Host ('  url: ' + $res.detail)

    $types = '["incoming_message","authorization_status","delivery_status"]'
    $setTypes = "$wappiBase/maxapi/webhook/types/set?profile_id=$profile"
    $res2 = Invoke-RestMethod -Method Post -Uri $setTypes -Headers $headers -Body $types -ContentType 'application/json' -TimeoutSec 30
    Write-Host ('  types: ' + $res2.detail)
}

Write-Host ''
Write-Host 'Готово.'
Write-Host "  n8n:      $base"
Write-Host "  вебхук:   $hook"
Write-Host '  Error Workflow «MAX Bridge: ошибки» привязан автоматически.'
