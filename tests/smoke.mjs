// Приёмочный тест моста: 20 сообщений (текст + медиа), дубли, задержка.
// Запуск: node tests/smoke.mjs
// Переменные: BRIDGE_URL, WEBHOOK_SECRET, MEDIA_BASE, MOCK_URL, N8N_WEBHOOK_PATH.
const BRIDGE = process.env.BRIDGE_URL || 'http://127.0.0.1:5678';
const SECRET = process.env.WEBHOOK_SECRET;
const MEDIA = process.env.MEDIA_BASE || 'http://mock-telegram:8080/media';
const MOCK = process.env.MOCK_URL || 'http://127.0.0.1:8081';
const PATH = process.env.N8N_WEBHOOK_PATH || '/webhook/wappi-max';

if (!SECRET) {
  console.error('WEBHOOK_SECRET не задан');
  process.exit(2);
}

const RUN = Date.now().toString(36).toUpperCase();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const chats = [
  { chatId: '7001', name: 'Иван Петров' },
  { chatId: '7002', name: 'Мария Соколова' },
  { chatId: '-7003', name: 'Команда продаж' },
];

const messages = [];

for (let i = 1; i <= 10; i += 1) {
  messages.push({
    id: `smoke-${RUN}-t-${i}`,
    mark: `SMOKE-${RUN}-${i}`,
    kind: 'text',
    type: 'text',
    body: `SMOKE-${RUN}-${i} тестовое сообщение номер ${i}`,
  });
}

const imageTypes = { type: 'image', mime: 'image/jpeg', ext: 'jpg' };
const docTypes = { type: 'document', mime: 'application/pdf', ext: 'pdf' };
const voiceTypes = { type: 'ptt', mime: 'audio/ogg', ext: 'ogg' };

function media(i, conf) {
  const mark = `SMOKE-${RUN}-${i}`;
  return {
    id: `smoke-${RUN}-m-${i}`,
    mark,
    kind: conf.type === 'image' ? 'image' : (conf.type === 'ptt' ? 'voice' : 'doc'),
    type: conf.type,
    body: `${MEDIA}/file-${i}.${conf.ext}`,
    file_link: `${MEDIA}/file-${i}.${conf.ext}`,
    file_name: `${mark}-file.${conf.ext}`,
    mimetype: conf.mime,
    caption: conf.type === 'image' ? `${mark} подпись к фото` : '',
    length_seconds: conf.type === 'ptt' ? 3 : undefined,
  };
}

for (let i = 11; i <= 14; i += 1) messages.push(media(i, imageTypes));
for (let i = 15; i <= 17; i += 1) messages.push(media(i, docTypes));
for (let i = 18; i <= 20; i += 1) messages.push(media(i, voiceTypes));

const sentAt = new Map();

async function send(entry, index) {
  const chat = chats[index % chats.length];
  const payload = {
    messages: [{
      id: entry.id,
      profile_id: 'smoke-profile',
      wh_type: 'incoming_message',
      timestamp: new Date().toISOString(),
      time: Date.now(),
      from: '79990000001',
      to: '79990000002',
      senderName: chat.name.split(' ')[0],
      senderLastName: chat.name.split(' ')[1] || '',
      chatId: chat.chatId,
      contact_name: chat.name,
      caption: null,
      from_where: 'phone',
      is_forwarded: false,
      isReply: false,
      is_edited: false,
      is_me: false,
      is_deleted: false,
      is_bot: false,
      media_info: { width: 100, height: 100, size: 0, duration: 0, is_round: false },
      ...entry,
    }],
  };
  sentAt.set(entry.mark, Date.now());
  const res = await fetch(BRIDGE + PATH + '?token=' + encodeURIComponent(SECRET), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(`webhook HTTP ${res.status} для ${entry.mark}`);
}

async function fetchCalls() {
  const res = await fetch(MOCK + '/__calls');
  if (!res.ok) throw new Error('mock /__calls HTTP ' + res.status);
  const data = await res.json();
  return data.calls || [];
}

const markerRe = (mark) => new RegExp(mark.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![0-9])');
const countMarker = (calls, mark) => {
  const re = markerRe(mark);
  return calls.filter((c) => re.test(c.text || '')).length;
};

async function waitFor(marks, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let calls = [];
  while (Date.now() < deadline) {
    calls = await fetchCalls();
    if (marks.every((m) => countMarker(calls, m) >= 1)) return calls;
    await sleep(500);
  }
  return calls;
}

console.log('1) Отправка 20 сообщений...');
for (let i = 0; i < messages.length; i += 1) {
  await send(messages[i], i);
  await sleep(100);
}

const marks = messages.map((m) => m.mark);
let calls = await waitFor(marks, 60000);
const missing = marks.filter((m) => countMarker(calls, m) < 1);
const duplicated = marks.filter((m) => countMarker(calls, m) > 1);
const latencies = marks
  .map((m) => {
    const re = markerRe(m);
    const call = calls.find((c) => re.test(c.text || ''));
    return call ? call.ts - sentAt.get(m) : null;
  })
  .filter((v) => v !== null);

console.log(`   доставлено: ${marks.length - missing.length}/20`);
console.log(`   дублей: ${duplicated.length}`);
if (latencies.length) {
  console.log(`   задержка: min ${Math.min(...latencies)} мс, max ${Math.max(...latencies)} мс, avg ${Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length)} мс`);
}

console.log('2) Повторная отправка 5 сообщений (проверка дедупликации)...');
const dupIndexes = [0, 4, 10, 14, 17];
for (const idx of dupIndexes) await send(messages[idx], idx);
await sleep(5000);
calls = await fetchCalls();
const dupCounts = dupIndexes.map((idx) => countMarker(calls, messages[idx].mark));

console.log('   повторы в Telegram: ' + dupCounts.join(', '));

console.log('3) Проверка типов вложений в моке...');
const methods = calls.map((c) => c.method);
const hasPhoto = methods.filter((m) => m === 'sendPhoto').length;
const hasDoc = methods.filter((m) => m === 'sendDocument').length;
const hasVoice = methods.filter((m) => m === 'sendVoice').length;
console.log(`   sendPhoto=${hasPhoto}, sendDocument=${hasDoc}, sendVoice=${hasVoice}`);

let failed = 0;
const check = (cond, msg) => { if (!cond) { failed += 1; console.error('   FAIL: ' + msg); } };

check(missing.length === 0, 'не доставлены: ' + missing.join(', '));
check(duplicated.length === 0, 'дубли при первом проходе: ' + duplicated.join(', '));
check(dupCounts.every((c) => c === 1), 'дубли после повторов: ' + dupCounts.join(', '));
check(hasPhoto === 4, 'ожидалось 4 sendPhoto, получено ' + hasPhoto);
check(hasDoc === 3, 'ожидалось 3 sendDocument, получено ' + hasDoc);
check(hasVoice === 3, 'ожидалось 3 sendVoice, получено ' + hasVoice);
check(latencies.length === 20 && Math.max(...latencies) <= 5000, 'задержка > 5 c или неполные замеры');

console.log(failed === 0 ? '\nПРИЁМКА ПРОЙДЕНА' : `\nПРИЁМКА НЕ ПРОЙДЕНА: ${failed} проверок`);
process.exit(failed === 0 ? 0 : 1);
