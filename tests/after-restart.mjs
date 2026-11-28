// Проверка возобновления после перезапуска n8n: одно новое сообщение должно дойти.
import assert from 'node:assert/strict';

const BRIDGE = process.env.BRIDGE_URL || 'http://127.0.0.1:5678';
const SECRET = process.env.WEBHOOK_SECRET;
const MOCK = process.env.MOCK_URL || 'http://127.0.0.1:8081';
const PATH = process.env.N8N_WEBHOOK_PATH || '/webhook/wappi-max';

if (!SECRET) { console.error('WEBHOOK_SECRET не задан'); process.exit(2); }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const marker = 'AFTER-RESTART-' + Date.now();
const t0 = Date.now();

const payload = {
  messages: [{
    id: 'restart-' + Date.now(),
    profile_id: 'smoke-profile',
    wh_type: 'incoming_message',
    timestamp: new Date().toISOString(),
    time: Date.now(),
    body: marker + ' сообщение после перезапуска',
    type: 'text',
    from: '79990000001',
    to: '79990000002',
    senderName: 'Иван',
    senderLastName: 'Петров',
    chatId: '7001',
    contact_name: 'Иван Петров',
    is_me: false,
    is_deleted: false,
  }],
};

const res = await fetch(BRIDGE + PATH + '?token=' + encodeURIComponent(SECRET), {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(payload),
});
assert.equal(res.status, 200, 'вебхук вернул ' + res.status);

let found = null;
for (let i = 0; i < 40 && !found; i += 1) {
  await sleep(500);
  const calls = (await (await fetch(MOCK + '/__calls')).json()).calls || [];
  found = calls.find((c) => (c.text || '').includes(marker));
}

assert.ok(found, 'сообщение после перезапуска не дошло до Telegram');
const latency = found.ts - t0;
console.log(`после перезапуска доставлено за ${latency} мс`);
assert.ok(latency <= 5000, 'задержка больше 5 c: ' + latency);
console.log('OK: пересылка возобновилась автоматически');
