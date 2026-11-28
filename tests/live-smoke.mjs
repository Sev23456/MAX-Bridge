// Живой приёмочный прогон: 20 сообщений через публичный вебхук Wappi.
// Проверка результата — по журналу bridge.seen_messages (psql).
// Запуск: node tests/live-smoke.mjs        — 20 сообщений + 5 дублей
//         node tests/live-smoke.mjs --one  — одно сообщение после рестарта
import { readFileSync, writeFileSync } from 'node:fs';

const BASE = process.env.BRIDGE_URL || 'http://127.0.0.1:5678';
const SECRET = process.env.WEBHOOK_SECRET;
const STATE = new URL('./.live-run.json', import.meta.url);

if (!SECRET) { console.error('WEBHOOK_SECRET не задан'); process.exit(2); }

const MEDIA = {
  image: 'https://upload.wikimedia.org/wikipedia/commons/3/3a/Cat03.jpg',
  doc: 'https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf',
  voice: 'https://upload.wikimedia.org/wikipedia/commons/c/c8/Example.ogg',
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const mode = process.argv.includes('--one');

async function send(entry, index) {
  const chats = [
    { id: '7001', name: 'Иван Петров' },
    { id: '7002', name: 'Мария Соколова' },
    { id: '-7003', name: 'Команда продаж' },
  ];
  const chat = chats[index % chats.length];
  const msg = {
    id: entry.id,
    profile_id: 'live-test',
    wh_type: 'incoming_message',
    timestamp: new Date().toISOString(),
    time: Date.now(),
    type: entry.type,
    body: entry.body,
    file_link: entry.file_link,
    file_name: entry.file_name,
    mimetype: entry.mime,
    caption: entry.caption || null,
    senderName: chat.name.split(' ')[0],
    senderLastName: chat.name.split(' ')[1] || '',
    chatId: chat.id,
    contact_name: chat.name,
    from_where: 'phone',
    is_me: false,
    is_deleted: false,
  };
  const res = await fetch(BASE + '/webhook/wappi-max?token=' + encodeURIComponent(SECRET), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ messages: [msg] }),
  });
  if (!res.ok) throw new Error(`webhook HTTP ${res.status} для ${entry.id}`);
}

if (mode) {
  const state = JSON.parse(readFileSync(STATE, 'utf8'));
  const entry = {
    id: `live-${state.run}-restart-${Date.now()}`,
    type: 'text',
    body: `TEST-${state.run}-after-restart сообщение после перезапуска`,
  };
  await send(entry, 0);
  console.log('after-restart sent', entry.id);
  process.exit(0);
}

const run = Date.now().toString(36).toUpperCase();
const entries = [];
for (let i = 1; i <= 10; i += 1) {
  entries.push({ id: `live-${run}-t-${i}`, type: 'text', body: `TEST-${run}-${i} тестовое сообщение ${i}` });
}
for (let i = 11; i <= 14; i += 1) {
  entries.push({ id: `live-${run}-m-${i}`, type: 'image', body: MEDIA.image, file_link: MEDIA.image, file_name: `TEST-${run}-${i}.jpg`, mime: 'image/jpeg', caption: `TEST-${run}-${i} фото` });
}
for (let i = 15; i <= 17; i += 1) {
  entries.push({ id: `live-${run}-m-${i}`, type: 'document', body: MEDIA.doc, file_link: MEDIA.doc, file_name: `TEST-${run}-${i}.pdf`, mime: 'application/pdf', caption: `TEST-${run}-${i} файл` });
}
for (let i = 18; i <= 20; i += 1) {
  entries.push({ id: `live-${run}-m-${i}`, type: 'ptt', body: MEDIA.voice, file_link: MEDIA.voice, file_name: `TEST-${run}-${i}.ogg`, mime: 'audio/ogg', caption: `TEST-${run}-${i} голосовое` });
}

writeFileSync(STATE, JSON.stringify({ run, ids: entries.map((e) => e.id) }, null, 2));

console.log('RUN=' + run);
for (let i = 0; i < entries.length; i += 1) {
  await send(entries[i], i);
  await sleep(120);
}

console.log('Дубли (5)...');
for (const idx of [0, 4, 10, 14, 17]) await send(entries[idx], idx);

console.log('Отправлено: ' + entries.length + ' + 5 дублей');
