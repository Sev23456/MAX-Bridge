// Проверка лимита размера: файл 60 МБ при лимите 20 МБ не пересылается,
// вместо него приходит текст с пометкой.
const BRIDGE = process.env.BRIDGE_URL || 'http://127.0.0.1:5678';
const SECRET = process.env.WEBHOOK_SECRET;
const MOCK = process.env.MOCK_URL || 'http://127.0.0.1:8081';
const MEDIA = process.env.MEDIA_BASE || 'http://mock-telegram:8080/media';
if (!SECRET) { console.error('WEBHOOK_SECRET не задан'); process.exit(2); }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const mark = 'OVERSIZE-' + Date.now();
const payload = {
  messages: [{
    id: 'oversize-' + Date.now(),
    profile_id: 'smoke-profile',
    wh_type: 'incoming_message',
    timestamp: new Date().toISOString(),
    time: Date.now(),
    type: 'document',
    body: `${MEDIA}/big.bin`,
    file_link: `${MEDIA}/big.bin`,
    file_name: mark + '-big.bin',
    mimetype: 'application/octet-stream',
    caption: mark,
    senderName: 'Иван',
    senderLastName: 'Петров',
    chatId: '7001',
    contact_name: 'Иван Петров',
    is_me: false,
    is_deleted: false,
  }],
};

const res = await fetch(BRIDGE + '/webhook/wappi-max?token=' + encodeURIComponent(SECRET), {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(payload),
});
if (!res.ok) throw new Error('webhook HTTP ' + res.status);

let calls = [];
for (let i = 0; i < 30; i += 1) {
  await sleep(500);
  calls = (await (await fetch(MOCK + '/__calls')).json()).calls || [];
  if (calls.some((c) => (c.text || '').includes(mark))) break;
}

const notice = calls.find((c) => (c.text || '').includes(mark) && (c.text || '').includes('превышает лимит'));
const sentDoc = calls.find((c) => c.method === 'sendDocument' && (c.text || '').includes(mark));

if (sentDoc) { console.error('FAIL: файл ушёл в Telegram, хотя должен быть отброшен'); process.exit(1); }
if (!notice) { console.error('FAIL: уведомление о превышении лимита не пришло'); process.exit(1); }
console.log('OK: файл 60 МБ не переслан, пришло уведомление о лимите');
