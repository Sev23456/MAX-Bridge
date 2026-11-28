-- Схема моста MAX -> Telegram.
-- Скрипт выполняется один раз при первой инициализации тома pg_data.

CREATE SCHEMA IF NOT EXISTS bridge;

-- Журнал сообщений + дедупликация по message_id.
CREATE TABLE IF NOT EXISTS bridge.seen_messages (
    message_id   text PRIMARY KEY,
    profile_id   text,
    chat_id      text,
    chat_name    text,
    sender       text,
    msg_type     text,
    media_url    text,
    payload_b64  text,
    status       text NOT NULL DEFAULT 'pending',
    error        text,
    received_at  timestamptz NOT NULL DEFAULT now(),
    sent_at      timestamptz
);

CREATE INDEX IF NOT EXISTS seen_messages_received_idx
    ON bridge.seen_messages (received_at DESC);

CREATE INDEX IF NOT EXISTS seen_messages_status_idx
    ON bridge.seen_messages (status);

-- Троттлинг алертов: один и тот же ключ не чаще, чем раз в N минут.
CREATE TABLE IF NOT EXISTS bridge.alerts (
    key          text PRIMARY KEY,
    last_sent_at timestamptz NOT NULL
);

-- Кэш названий чатов (на будущее: обогащение групповых чатов).
CREATE TABLE IF NOT EXISTS bridge.chat_cache (
    chat_id    text PRIMARY KEY,
    title      text,
    updated_at timestamptz NOT NULL DEFAULT now()
);
