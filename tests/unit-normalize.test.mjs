// Юнит-тесты чистой логики Normalize (без n8n).
// Запуск: node tests/unit-normalize.test.mjs
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import assert from 'node:assert/strict';

const here = dirname(fileURLToPath(import.meta.url));
const code = readFileSync(join(here, '..', 'workflows', 'code', 'normalize.js'), 'utf8');
const run = new Function('$env', '$input', code);

const ENV = {
  TZ: 'Europe/Moscow',
  WEBHOOK_SECRET: 'secret',
  MAX_ATTACHMENT_MB: '20',
  WAPPI_PROFILE_ID: 'prof-1',
};

function normalize(payload, env = {}, token = 'secret') {
  const input = { all: () => [{ json: { body: { messages: [payload] }, query: { token } } }] };
  return run({ ...ENV, ...env }, input);
}

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log('ok   ' + name);
  } catch (e) {
    console.error('FAIL ' + name);
    console.error(e && e.stack ? e.stack : e);
    process.exitCode = 1;
  }
}

const text = {
  id: '1001', profile_id: 'p1', wh_type: 'incoming_message', timestamp: '2026-11-12T10:00:00+03:00',
  time: 1762930800000, body: 'Привет, это тест', type: 'text', from: '79990000001', to: '79990000002',
  senderName: 'Иван', senderLastName: 'Петров', chatId: '777', contact_name: 'Иван Петров',
  is_me: false, is_deleted: false,
};

test('текст: разметка и поля', () => {
  const [item] = normalize(text);
  assert.equal(item.json.kind, 'text');
  assert.match(item.json.msg_id, /^p1:1001$/);
  const db = JSON.parse(Buffer.from(item.json.b64, 'base64').toString('utf8'));
  assert.equal(db.chat_name, 'Иван Петров');
  assert.equal(db.sender, 'Иван Петров');
  assert.match(db.tg_text, /Привет, это тест/);
  assert.match(db.tg_text, /🕒 12\.11\.2025, 10:00:00/);
  assert.equal(db.limit_bytes, 20 * 1024 * 1024);
});

test('фото: kind=image, ссылка и подпись', () => {
  const [item] = normalize({
    ...text, id: '1002', type: 'image', body: 'https://cdn.example/photo.webp',
    file_link: 'https://cdn.example/photo.webp', mimetype: 'image/webp', caption: 'смотри',
  });
  const db = JSON.parse(Buffer.from(item.json.b64, 'base64').toString('utf8'));
  assert.equal(db.kind, 'image');
  assert.equal(db.media_url, 'https://cdn.example/photo.webp');
  assert.match(db.tg_caption, /смотри/);
  assert.ok(db.tg_caption.length <= 1000);
});

test('голосовое: kind=voice', () => {
  const [item] = normalize({ ...text, id: '1003', type: 'ptt', file_link: 'https://cdn.example/v.ogg', mimetype: 'audio/ogg', body: '' });
  assert.equal(JSON.parse(Buffer.from(item.json.b64, 'base64').toString('utf8')).kind, 'voice');
});

test('файл: kind=file', () => {
  const [item] = normalize({ ...text, id: '1004', type: 'document', file_link: 'https://cdn.example/doc.pdf', file_name: 'акт.pdf' });
  assert.equal(JSON.parse(Buffer.from(item.json.b64, 'base64').toString('utf8')).kind, 'file');
});

test('потеря сессии: status-алерт', () => {
  const [item] = normalize({ wh_type: 'authorization_status', profile_id: 'p1', status: 'offline', reason: 'logout', phone: '79990000001' });
  assert.equal(item.json.kind, 'status');
  assert.match(item.json.tg_text, /потеря сессии/);
});

test('online игнорируется', () => {
  assert.equal(normalize({ wh_type: 'authorization_status', status: 'online' }).length, 0);
});

test('чужой токен игнорируется', () => {
  assert.equal(normalize(text, {}, 'wrong').length, 0);
});

test('чёрный список по названию', () => {
  assert.equal(normalize(text, { MAX_CHAT_BLACKLIST: 'иван петров' }).length, 0);
});

test('белый список: несовпадение отбрасывается', () => {
  assert.equal(normalize(text, { MAX_CHAT_WHITELIST: '888' }).length, 0);
});

test('белый список: совпадение по chat_id проходит', () => {
  assert.equal(normalize(text, { MAX_CHAT_WHITELIST: '777' }).length, 1);
});

test('свои сообщения отбрасываются', () => {
  assert.equal(normalize({ ...text, is_me: true }).length, 0);
});

test('длинный текст обрезается до 4000', () => {
  const [item] = normalize({ ...text, body: 'я'.repeat(9000) });
  const db = JSON.parse(Buffer.from(item.json.b64, 'base64').toString('utf8'));
  assert.ok(db.tg_text.length <= 4000);
});

test('без id генерируется стабильный ключ', () => {
  const a = normalize({ ...text, id: undefined });
  const b = normalize({ ...text, id: undefined });
  assert.equal(a[0].json.msg_id, b[0].json.msg_id);
});

test('кавычка в названии экранируется для SQL', () => {
  const [item] = normalize({ ...text, contact_name: "O'Brien" });
  assert.ok(item.json.chat_name_sql.includes("O''Brien"));
});

test('неизвестный тип без медиа -> текст', () => {
  const [item] = normalize({ ...text, id: '1010', type: 'location', body: 'Location {...}' });
  assert.equal(item.json.kind, 'text');
});

console.log('\n' + passed + ' tests passed');
