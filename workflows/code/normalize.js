// Нормализация одного вызова вебхука Wappi (MAX) в один item n8n.
// Возвращает [] — событие игнорируется (дубль вебхука, фильтр, чужой токен).
// Возвращает 1 item — сообщение или событие потери сессии.

const cfg = (name, def) => {
  const v = (typeof $env !== 'undefined' && $env) ? $env[name] : undefined;
  return (v === undefined || v === null || v === '') ? def : String(v);
};

const tz = cfg('TZ', 'Europe/Moscow');
const secret = cfg('WEBHOOK_SECRET', '');
const limitMb = Math.max(1, Math.min(50, Number(cfg('MAX_ATTACHMENT_MB', '20')) || 20));
const limitBytes = limitMb * 1024 * 1024;

const toList = (v) => String(v || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
const white = toList(cfg('MAX_CHAT_WHITELIST', ''));
const black = toList(cfg('MAX_CHAT_BLACKLIST', ''));

const clip = (v, n) => {
  const s = (v === undefined || v === null) ? '' : String(v).replace(/\u0000/g, '');
  return s.length > n ? s.slice(0, n) : s;
};

const sqlStr = (v, n) => clip(v, n).replace(/'/g, "''");

const safeKey = (v, n) => String(v === undefined || v === null ? '' : v)
  .replace(/[^0-9A-Za-z_.:-]/g, '')
  .slice(0, n);

const esc = (v) => String(v === undefined || v === null ? '' : v)
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;');

const hash = (s) => {
  let h = 5381;
  for (let i = 0; i < s.length; i += 1) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return h.toString(36);
};

const fmtTime = (m) => {
  let d = m.time ? new Date(Number(m.time)) : (m.timestamp ? new Date(m.timestamp) : new Date());
  if (isNaN(d.getTime())) d = new Date();
  try {
    return new Intl.DateTimeFormat('ru-RU', {
      timeZone: tz,
      day: '2-digit', month: '2-digit', year: 'numeric',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    }).format(d);
  } catch (e) {
    return d.toISOString();
  }
};

const isUrl = (v) => /^https?:\/\//i.test(String(v || ''));

const MEDIA_TYPES = {
  image: 'image', sticker: 'image',
  ptt: 'voice', voice: 'voice', audio: 'voice',
  video: 'file', document: 'file', file: 'file', gif: 'file',
};

const result = [];

for (const item of $input.all()) {
  const root = (item && item.json) ? item.json : {};

  const query = root.query || {};
  if (secret && String(query.token || '') !== secret) continue;

  const payload = (root.body !== undefined && root.body !== null) ? root.body : root;
  const raw = (payload && payload.messages !== undefined) ? payload.messages : payload;
  const batch = Array.isArray(raw) ? raw : [raw];
  const m = batch.find((x) => x && typeof x === 'object' && !Array.isArray(x));
  if (!m) continue;

  const whType = String(m.wh_type || 'incoming_message');
  const profileId = safeKey(m.profile_id || cfg('WAPPI_PROFILE_ID', ''), 64) || 'default';

  // ---- Потеря сессии / статус приложения ----
  if (whType === 'authorization_status' || whType === 'application_status') {
    const status = String(m.status || 'unknown');
    if (status === 'online') continue;
    result.push({
      json: {
        kind: 'status',
        profile_id: profileId,
        status,
        tg_text: [
          '⚠️ <b>MAX: потеря сессии</b>',
          'Профиль: <code>' + esc(profileId) + '</code>',
          'Телефон: <code>' + esc(clip(m.phone, 32) || '—') + '</code>',
          'Статус: <b>' + esc(status) + '</b>',
          'Причина: ' + esc(clip(m.reason, 300) || '—'),
          'Время: ' + esc(fmtTime(m)),
        ].join('\n'),
      },
    });
    break;
  }

  if (whType !== 'incoming_message') continue;
  if (m.is_me === true || m.is_deleted === true) continue;

  // ---- Идентификаторы ----
  const chatId = safeKey(m.chatId || m.chat_id || m.to || m.from, 64);
  let chatName = clip(
    m.chat_title || m.chat_name || m.contact_name ||
    [m.senderName, m.senderLastName].filter(Boolean).join(' ') ||
    m.contact_phone || m.phone || m.from,
    200,
  );
  if (!chatName) chatName = chatId ? ('Чат ' + chatId) : 'Неизвестный чат';

  const sender = clip(
    [m.senderName, m.senderLastName].filter(Boolean).join(' ') ||
    m.contact_name || m.contact_phone || m.phone || m.from || 'Неизвестный',
    200,
  );

  // ---- Белый / чёрный списки ----
  const keys = [String(chatId).toLowerCase(), String(chatName).toLowerCase()];
  if (black.length && keys.some((k) => black.indexOf(k) !== -1)) continue;
  if (white.length && !keys.some((k) => white.indexOf(k) !== -1)) continue;

  const body = clip(m.body, 4000);
  const caption = clip(m.caption, 700);
  const mediaUrl = isUrl(m.file_link) ? String(m.file_link) : (isUrl(body) ? body : '');
  const fileName = clip(m.file_name, 200);
  const mime = clip(m.mimetype, 120);
  const type = String(m.type || 'text').toLowerCase();
  const hasMedia = !!mediaUrl && !!MEDIA_TYPES[type];

  const kind = hasMedia ? MEDIA_TYPES[type] : 'text';
  const icon = kind === 'image' ? '🖼' : (kind === 'voice' ? '🎤' : (kind === 'file' ? '📎' : '💬'));
  const timeStr = fmtTime(m);

  const header = '🗨 <b>' + esc(chatName) + '</b>\n' +
    '👤 ' + esc(sender) + (m.is_bot ? ' 🤖' : '') + '\n' +
    '🕒 ' + esc(timeStr);

  let tgText = '';
  let tgCaption = '';
  if (kind === 'text') {
    tgText = header + '\n💬 ' + esc(body || '—');
    if (tgText.length > 4000) tgText = tgText.slice(0, 3980) + '\n… (обрезано)';
  } else {
    const label = fileName || (type + (mime ? ' · ' + mime : ''));
    tgCaption = header +
      (caption ? '\n' + icon + ' ' + esc(caption) : '') +
      '\n📎 ' + esc(label) +
      (kind === 'voice' && Number(m.length_seconds) ? ' · ' + Number(m.length_seconds) + ' c' : '');
    if (tgCaption.length > 1000) tgCaption = tgCaption.slice(0, 980) + '\n… (обрезано)';
  }

  const rawId = m.id || m.message_id || m.stanza_id || '';
  const msgId = profileId + ':' + (rawId ? safeKey(rawId, 80) : ('h' + hash(JSON.stringify(m))));

  const payloadForDb = {
    msg_id: msgId,
    profile_id: profileId,
    chat_id: chatId,
    chat_name: chatName,
    sender,
    kind,
    type,
    media_url: clip(mediaUrl, 2000),
    file_name: fileName,
    mime,
    tg_text: tgText,
    tg_caption: tgCaption,
    limit_bytes: limitBytes,
  };

  result.push({
    json: {
      msg_id: msgId,
      profile_id: profileId,
      chat_id: chatId,
      kind,
      msg_id_sql: sqlStr(msgId, 160),
      profile_sql: sqlStr(profileId, 64),
      chat_sql: sqlStr(chatId, 64),
      chat_name_sql: sqlStr(chatName, 200),
      sender_sql: sqlStr(sender, 200),
      media_sql: sqlStr(mediaUrl, 2000),
      b64: Buffer.from(JSON.stringify(payloadForDb), 'utf8').toString('base64'),
    },
  });
  break;
}

return result;
