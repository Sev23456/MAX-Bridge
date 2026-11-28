// Мок Bot API Telegram для приёмочных тестов.
// Принимает любые POST /bot<token>/<method>, пишет вызовы в память,
// отдаёт /media/* для проверки вложений.
const http = require('node:http');
const { URL } = require('node:url');

const PORT = Number(process.env.PORT || 8080);
const MAX_BODY = 64 * 1024 * 1024;
let calls = [];
let seq = 0;

function record(req, body) {
  seq += 1;
  const url = new URL(req.url, 'http://localhost');
  const parts = url.pathname.split('/').filter(Boolean); // bot<token>, method
  const method = parts[1] || 'unknown';
  const token = (parts[0] || '').replace(/^bot/, '');
  calls.push({
    seq,
    method,
    token: token.slice(0, 6) + '…',
    contentType: req.headers['content-type'] || '',
    length: body.length,
    ts: Date.now(),
    text: body.toString('utf8').slice(0, 4000),
  });
}

function mediaSize(pathname) {
  if (pathname.includes('big')) return 60 * 1024 * 1024;
  return 128 * 1024;
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');

  if (req.method === 'GET' && url.pathname === '/__health') {
    return res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' }).end(JSON.stringify({ ok: true, calls: calls.length }));
  }

  if (url.pathname === '/__calls') {
    if (req.method === 'DELETE') {
      calls = [];
      return res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' }).end(JSON.stringify({ ok: true }));
    }
    return res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' }).end(JSON.stringify({ ok: true, calls }));
  }

  if (url.pathname.startsWith('/media/')) {
    const size = mediaSize(url.pathname);
    const ext = (url.pathname.split('.').pop() || '').toLowerCase();
    const types = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', ogg: 'audio/ogg', mp3: 'audio/mpeg', pdf: 'application/pdf', txt: 'text/plain', bin: 'application/octet-stream' };
    const headers = {
      'content-type': types[ext] || 'application/octet-stream',
      'content-length': String(size),
      'accept-ranges': 'none',
    };
    if (req.method === 'HEAD') return res.writeHead(200, headers).end();
    res.writeHead(200, headers);
    // Отдаём нули порциями, не выделяя весь буфер.
    const chunk = Buffer.alloc(64 * 1024);
    let left = size;
    const tick = () => {
      while (left > 0) {
        const n = Math.min(chunk.length, left);
        left -= n;
        if (!res.write(chunk.subarray(0, n))) return res.once('drain', tick);
      }
      res.end();
    };
    return tick();
  }

  if (req.method !== 'POST') {
    return res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' }).end(JSON.stringify({ ok: false, description: 'not found' }));
  }

  const chunks = [];
  let size = 0;
  req.on('data', (c) => {
    size += c.length;
    if (size > MAX_BODY) { req.destroy(); return; }
    chunks.push(c);
  });
  req.on('end', () => {
    const body = Buffer.concat(chunks);
    record(req, body);
    if (url.pathname.startsWith('/botFAIL')) {
      return res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' }).end(JSON.stringify({ ok: false, description: 'simulated failure' }));
    }
    const result = {
      message_id: seq,
      date: Math.floor(Date.now() / 1000),
      chat: { id: String(process.env.TELEGRAM_OWNER_CHAT_ID || '0'), type: 'private' },
    };
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' }).end(JSON.stringify({ ok: true, result }));
  });
});

server.listen(PORT, () => console.log('mock telegram on :' + PORT));
