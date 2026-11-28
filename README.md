# MAX → Telegram Bridge

Self-hosted мост между мессенджером MAX и Telegram: принимает входящие сообщения через
Wappi MAX API и пересылает их в указанный чат Telegram. Работает на n8n в Docker,
не требует отдельного сервера приложений.

```
MAX → Wappi MAX API → webhook (HTTPS) → n8n → Telegram Bot API
```

## Возможности

- приём входящих сообщений по вебхуку Wappi;
- пересылка текста, фото, документов и голосовых сообщений;
- единый формат сообщения: чат, отправитель, время, текст/подпись;
- настраиваемый лимит размера вложения;
- дедупликация по идентификатору сообщения;
- белый и чёрный списки чатов;
- повторные попытки отправки при сбоях;
- уведомления о потере сессии и ошибках;
- healthcheck профиля по расписанию;
- публичный HTTPS-адрес через CloudPub, Caddy или Cloudflare Tunnel.

## Архитектура

```
MAX (аккаунт)
      │  сессия
      ▼
Wappi MAX API  ── webhook ──►  n8n (Docker)
                                 │  нормализация
                                 │  фильтры чатов
                                 │  дедупликация (Postgres)
                                 │  проверка размера
                                 ▼
                          Telegram Bot API → чат получателя
```

## Структура проекта

```
.
├─ docker-compose.yml        n8n, Postgres, CloudPub, мок Telegram
├─ .env.example              шаблон конфигурации
├─ Caddyfile                 HTTPS для VPS
├─ init/01-bridge.sql        схема БД
├─ workflows/
│  ├─ build.mjs              генератор JSON-воркфлоу
│  ├─ code/normalize.js      нормализация входящего вебхука
│  ├─ validate.mjs           проверка сгенерированных JSON
│  └─ json/                  готовые воркфлоу для импорта
├─ mock-telegram/            локальный мок Bot API
├─ tests/                    unit-, smoke- и live-тесты
└─ scripts/
   ├─ bootstrap.ps1          установка и обновление
   └─ run-smoke.ps1          приёмочный прогон на моке
```

## Требования

- Docker Desktop (Windows/macOS) или Docker Engine (Linux);
- аккаунт [Wappi](https://wappi.pro) с профилем MAX, API-токен и `profile_id`;
- Telegram-бот и `chat_id` получателя;
- публичный HTTPS-адрес: CloudPub (по умолчанию), домен + Caddy или Cloudflare Tunnel.

## Быстрый старт

### 1. Клонировать проект

```bash
git clone <repository-url>
cd MAX-Bridge
```

### 2. Создать `.env`

```powershell
Copy-Item .env.example .env
```

Заполнить:

```ini
POSTGRES_PASSWORD=<пароль>
N8N_ENCRYPTION_KEY=<64 hex-символа>
WEBHOOK_SECRET=<случайная строка>

WAPPI_TOKEN=<токен Wappi>
WAPPI_PROFILE_ID=<profile_id>

TELEGRAM_BOT_TOKEN=<токен бота>
TELEGRAM_OWNER_CHAT_ID=<chat_id>

CLOUDPUB_TOKEN=<токен CloudPub>
```

`WEBHOOK_URL` можно оставить заглушкой — при установке подставится адрес CloudPub.

Секреты можно сгенерировать так:

```powershell
function New-Hex([int]$n) {
  $b = New-Object byte[] $n
  [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b)
  -join ($b | ForEach-Object { $_.ToString('x2') })
}
New-Hex 24   # POSTGRES_PASSWORD
New-Hex 32   # N8N_ENCRYPTION_KEY
New-Hex 24   # WEBHOOK_SECRET
```

### 3. Запустить контейнеры

```powershell
docker compose up -d
```

Первый запуск скачивает образы. Проверка:

```powershell
docker compose ps
```

### 4. Выполнить установку

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\bootstrap.ps1
```

Скрипт:

1. поднимает контейнеры и ждёт готовности n8n;
2. определяет публичный адрес CloudPub и записывает его в `.env`;
3. создаёт владельца n8n и сохраняет логин/пароль в `.env`;
4. импортирует креды Postgres и воркфлоу;
5. публикует воркфлоу;
6. прописывает вебхук в Wappi.

### 5. Проверить

1. Открыть `WEBHOOK_URL` и войти владельцем из `.env`.
2. Убедиться, что основной воркфлоу опубликован.
3. Отправить сообщение в MAX — оно должно прийти в Telegram.

## Настройка

Параметры задаются в `.env`. После изменения пересоздайте n8n:

```powershell
docker compose up -d --force-recreate n8n
```

| Переменная | Назначение |
|---|---|
| `WAPPI_TOKEN`, `WAPPI_PROFILE_ID` | доступ к MAX API |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_OWNER_CHAT_ID` | бот и получатель |
| `WEBHOOK_SECRET` | секрет в URL вебхука |
| `CLOUDPUB_TOKEN` | токен CloudPub |
| `N8N_OWNER_EMAIL`, `N8N_OWNER_PASSWORD` | владелец n8n |
| `MAX_ATTACHMENT_MB` | лимит вложения, МБ (1–50) |
| `MAX_CHAT_WHITELIST` | пересылать только эти чаты |
| `MAX_CHAT_BLACKLIST` | не пересылать эти чаты |
| `WEBHOOK_URL`, `N8N_HOST`, `N8N_PROTOCOL` | публичный адрес n8n |
| `TZ` | часовой пояс в сообщениях |

Списки принимают `chat_id` или точное название чата через запятую:

```ini
MAX_CHAT_WHITELIST=<chat_id>,<название чата>
MAX_CHAT_BLACKLIST=<chat_id>
```

После смены `WEBHOOK_SECRET` или `WAPPI_TOKEN` повторно запустите `bootstrap.ps1` —
он обновит вебхук в Wappi.

### Публичный адрес

По умолчанию используется CloudPub:

```yaml
cloudpub:
  image: cloudpub/cloudpub:latest
  command: publish http n8n:5678
  environment: [TOKEN=${CLOUDPUB_TOKEN}]
```

Адрес выводится в логах:

```powershell
docker logs max-bridge-cloudpub --tail 5
```

Альтернативы:

```powershell
# домен + Caddy на VPS
docker compose --profile https up -d

# Cloudflare Tunnel
docker compose --profile tunnel up -d
```

Порт n8n наружу не публикуется — доступ только через туннель или reverse proxy.

## Как работает

1. **Wappi Webhook** принимает `POST /webhook/wappi-max?token=…` и сразу отвечает 200.
2. **Normalize** проверяет токен, разбирает сообщение, применяет фильтры и собирает текст.
3. **Claim** вставляет `message_id` в `bridge.seen_messages`; повторный вебхук отбрасывается.
4. **Is text?** — текст отправляется `sendMessage`, остальное проверяется через `HEAD`.
5. **Too big?** — если файл больше лимита, отправляется текст с пометкой.
6. **Is photo? / Is voice?** — `sendPhoto`, `sendVoice` или `sendDocument`.
   Медиа передаётся ссылкой: Telegram скачивает файл самостоятельно.
7. **Result → Finalize** записывает статус `sent`/`failed` в БД.
8. **Delivery failed?** — после исчерпания попыток отправляется уведомление.

Дополнительные сценарии:

- **healthcheck** — раз в 5 минут проверяет статус профиля Wappi;
- **error workflow** — уведомляет о необработанных ошибках;
- **maintenance** — каждые 10 минут удаляет успешные исполнения старше 10 минут и записи журнала старше 30 дней.

## Изменение воркфлоу

Источник — файлы, а не JSON в редакторе n8n:

- `workflows/code/normalize.js` — разбор и форматирование сообщений;
- `workflows/build.mjs` — структура воркфлоу и SQL.

```powershell
node workflows/build.mjs
node workflows/validate.mjs
node tests/unit-normalize.test.mjs
powershell -ExecutionPolicy Bypass -File scripts\bootstrap.ps1
```

Изменения, сделанные в редакторе n8n, будут перезаписаны при следующем импорте.

## Эксплуатация

```powershell
# статус
docker compose ps

# логи
docker compose logs -f n8n

# журнал сообщений
docker compose exec postgres psql -U n8n -d n8n -c "select received_at, chat_name, msg_type, status from bridge.seen_messages order by received_at desc limit 20;"

# сводка
docker compose exec postgres psql -U n8n -d n8n -c "select status, count(*) from bridge.seen_messages group by 1;"

# перезапуск
docker compose restart n8n

# полный перезапуск
docker compose down
docker compose up -d
```

Бэкап: том `pg_data`, `.env` и каталог `cloudpub-config`.

```powershell
docker compose exec -T postgres pg_dump -U n8n -d n8n > backup.sql
```

Обновление токена Wappi: изменить `.env`, пересоздать n8n, запустить `bootstrap.ps1`.

## Диагностика

| Симптом | Что проверить |
|---|---|
| Вебхук отвечает 404 | воркфлоу опубликован, n8n готов |
| Сообщения не приходят | статус профиля Wappi, установленный вебхук |
| Нет сообщений после перезагрузки | автозапуск Docker и сеть |
| Уведомление о потере сессии | авторизовать профиль Wappi заново |
| Ошибка оплаты профиля | срок действия тарифа Wappi |
| Голосовое приходит файлом | формат файла (нужен OGG/Opus) |
| Алерты не приходят | токен бота и `chat_id` |
| `api.telegram.org` недоступен, остальной интернет работает | блокировка у провайдера: в compose задан `extra_hosts` с рабочим IP Telegram; при смене IP обновить |
| Нет доступа к n8n | логин и пароль из `.env` |

Проверка бота:

```
https://api.telegram.org/bot<TOKEN>/getMe
```

Проверка вебхука:

```powershell
Invoke-WebRequest -Method Post -Uri "https://<host>/webhook/wappi-max?token=<secret>" `
  -ContentType 'application/json' -Body '{"messages":[]}'
```

## Тестирование

```powershell
# юнит-тесты нормализации
node tests/unit-normalize.test.mjs

# проверка структуры воркфлоу
node workflows/validate.mjs

# приёмочный прогон на мок-боте
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\run-smoke.ps1
```

`run-smoke.ps1` поднимает мок Telegram, отправляет 20 сообщений с медиа, проверяет
дедупликацию, задержку и перезапуск. Реальный Telegram не используется.

Для проверки на живом контуре задайте `BRIDGE_URL` и `WEBHOOK_SECRET` и запустите
`node tests/live-smoke.mjs`.

## Безопасность

- `.env`, `secrets/`, `cloudpub-config/` и `tools/` исключены из репозитория;
- токены передаются только через переменные окружения;
- вебхук защищён секретом в URL;
- n8n закрыт авторизацией владельца и не публикует порты наружу;
- сети разделены: `edge` (n8n, туннель) и `internal` (n8n, Postgres),
  база недоступна из edge-контейнеров;
- контейнеры работают с `no-new-privileges`, лимитами памяти/CPU и `pids_limit`;
- образы Postgres и CloudPub закреплены по digest;
- содержимое сообщений в журнале обнуляется после успешной отправки;
- отдельный maintenance-воркфлоу каждые 10 минут удаляет успешные исполнения старше 10 минут
  и старые записи журнала;
- файл `.env` доступен только владельцу, `SYSTEM` и администраторам.

## Ограничения

- используется пользовательская сессия MAX через Wappi — действуют правила сервиса;
- отображение отправителя и названия чата зависит от полей, которые присылает Wappi;
- один вебхук обрабатывает одно сообщение;
- при аварии между записью в БД и отправкой сообщение не переотправляется (at-most-once);
- ссылки на медиа имеют ограниченный срок жизни;
- лимиты Telegram: фото до 10 МБ, документы и голосовые до 50 МБ.
