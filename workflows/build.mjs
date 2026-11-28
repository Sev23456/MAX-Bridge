// Сборка JSON-воркфлоу n8n из кода и описаний узлов.
// Запуск: node workflows/build.mjs
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const outDir = join(here, 'json');
mkdirSync(outDir, { recursive: true });

const normalizeCode = readFileSync(join(here, 'code', 'normalize.js'), 'utf8');

const PG_CRED = { postgres: { id: 'maxbridge-pg', name: 'MAX Bridge Postgres' } };
const TG_BASE = "($env.TELEGRAM_API_BASE || 'https://api.telegram.org')";
const TG_URL = (method) => `={{ ${TG_BASE} + '/bot' + $env.TELEGRAM_BOT_TOKEN + '/${method}' }}`;

let seq = 0;
function node(name, type, typeVersion, position, parameters, extra = {}) {
  seq += 1;
  return {
    parameters,
    id: 'n' + seq,
    name,
    type,
    typeVersion,
    position,
    ...extra,
  };
}

function ifNode(name, position, leftValue, rightValue, operation = 'equals', extra = {}) {
  return node(name, 'n8n-nodes-base.if', 2.2, position, {
    conditions: {
      options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
      conditions: [{
        id: 'c1',
        leftValue,
        rightValue,
        operator: { type: 'string', operation },
      }],
      combinator: 'and',
    },
    options: {},
  }, extra);
}

function ifBool(name, position, expression, extra = {}) {
  return node(name, 'n8n-nodes-base.if', 2.2, position, {
    conditions: {
      options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
      conditions: [{
        id: 'c1',
        leftValue: expression,
        rightValue: '',
        operator: { type: 'boolean', operation: 'true', singleValue: true },
      }],
      combinator: 'and',
    },
    options: {},
  }, extra);
}

function pgNode(name, position, query, extra = {}) {
  return node(name, 'n8n-nodes-base.postgres', 2.5, position, {
    operation: 'executeQuery',
    query,
    options: {},
  }, { credentials: PG_CRED, ...extra });
}

function httpNode(name, position, parameters, extra = {}) {
  return node(name, 'n8n-nodes-base.httpRequest', 4.2, position, parameters, extra);
}

function codeNode(name, position, jsCode, extra = {}) {
  return node(name, 'n8n-nodes-base.code', 2, position, {
    mode: 'runOnceForAllItems',
    language: 'javaScript',
    jsCode,
  }, extra);
}

// textExpression — выражение БЕЗ обрамляющих {{ }}, например "$json.tg_text".
function tgSendJson(name, position, textExpression, extra = {}) {
  return httpNode(name, position, {
    method: 'POST',
    url: TG_URL('sendMessage'),
    sendBody: true,
    specifyBody: 'json',
    jsonBody: '={{ JSON.stringify({ chat_id: $env.TELEGRAM_OWNER_CHAT_ID, text: (' + textExpression + '), parse_mode: "HTML", disable_web_page_preview: true }) }}',
    options: { timeout: 15000 },
  }, {
    retryOnFail: true,
    maxTries: 5,
    waitBetweenTries: 1500,
    onError: 'continueRegularOutput',
    ...extra,
  });
}

// Медиа отправляем ссылкой: Telegram сам скачивает файл по URL.
function tgSendMedia(name, position, method, field, extra = {}) {
  const body = '={{ JSON.stringify({ chat_id: $env.TELEGRAM_OWNER_CHAT_ID, ' + field +
    ": $('Restore').first().json.media_url, caption: $('Restore').first().json.tg_caption, parse_mode: \"HTML\" }) }}";
  return httpNode(name, position, {
    method: 'POST',
    url: TG_URL(method),
    sendBody: true,
    specifyBody: 'json',
    jsonBody: body,
    options: { timeout: 30000 },
  }, {
    retryOnFail: true,
    maxTries: 5,
    waitBetweenTries: 1500,
    onError: 'continueRegularOutput',
    ...extra,
  });
}

let connections = {};
function connect(from, to, outputIndex = 0) {
  if (!connections[from]) connections[from] = { main: [] };
  while (connections[from].main.length <= outputIndex) connections[from].main.push([]);
  connections[from].main[outputIndex].push({ node: to, type: 'main', index: 0 });
}

function workflow(name, id, nodes, extraSettings = {}) {
  return {
    name,
    nodes,
    connections,
    active: false,
    settings: { executionOrder: 'v1', saveManualExecutions: true, saveDataSuccessExecution: 'none', saveDataErrorExecution: 'all', ...extraSettings },
    id,
    versionId: '1',
  };
}

// ===========================================================================
// 1. MAIN: Wappi (MAX) -> Telegram
// ===========================================================================
connections = {};

const webhook = node('Wappi Webhook', 'n8n-nodes-base.webhook', 2, [0, 0], {
  httpMethod: 'POST',
  path: 'wappi-max',
  responseMode: 'onReceived',
  options: {},
}, { webhookId: 'wappi-max' });

const normalize = codeNode('Normalize', [220, 0], normalizeCode);

const isStatus = ifNode('Status event?', [440, 0], '={{ $json.kind }}', 'status');

const tgSessionAlert = tgSendJson('TG: session alert', [660, -120], '$json.tg_text', {
  maxTries: 3,
});

const claim = pgNode('Claim (dedupe)', [660, 120], `WITH ins AS (
  INSERT INTO bridge.seen_messages
    (message_id, profile_id, chat_id, chat_name, sender, msg_type, media_url, payload_b64)
  VALUES (
    '{{ $json.msg_id_sql }}', '{{ $json.profile_sql }}', '{{ $json.chat_sql }}',
    '{{ $json.chat_name_sql }}', '{{ $json.sender_sql }}', '{{ $json.kind }}',
    '{{ $json.media_sql }}', '{{ $json.b64 }}'
  )
  ON CONFLICT (message_id) DO NOTHING
  RETURNING payload_b64
)
SELECT count(*)::int AS inserted, coalesce(max(payload_b64), '') AS payload_b64
FROM ins;`);

const isNew = ifBool('New message?', [880, 120], '={{ Number($json.inserted) === 1 }}');

const skipped = node('Skipped (duplicate)', 'n8n-nodes-base.noOp', 1, [1100, 220], {});

const restore = codeNode('Restore', [1100, 20], `return $input.all()
  .filter((i) => Number(i.json.inserted) === 1)
  .map((i) => {
    const raw = Buffer.from(i.json.payload_b64 || '', 'base64').toString('utf8');
    return { json: JSON.parse(raw) };
  });`);

const isText = ifNode('Is text?', [1320, 20], '={{ $json.kind }}', 'text');

const tgText = tgSendJson('TG: text', [1540, -60], '$json.tg_text');

const headMedia = httpNode('HEAD media', [1540, 120], {
  method: 'HEAD',
  url: "={{ $('Restore').first().json.media_url }}",
  options: {
    timeout: 20000,
    response: { response: { fullResponse: true, neverError: true } },
  },
}, { onError: 'continueRegularOutput' });

const tooBig = ifBool('Too big?', [1760, 120],
  "={{ Number((($json.headers && ($json.headers['content-length'] || $json.headers['Content-Length'])) || 0)) > Number($('Restore').first().json.limit_bytes) }}");

const tgSizeNotice = tgSendJson('TG: size notice', [1980, 20],
  "$('Restore').first().json.tg_caption + '\\n⚠️ Вложение ' + (Math.round(Number(($json.headers && ($json.headers['content-length'] || $json.headers['Content-Length'])) || 0) / 1048576 * 10) / 10) + ' МБ превышает лимит ' + ($('Restore').first().json.limit_bytes / 1048576) + ' МБ. Файл не переслан.'");

const isPhoto = ifNode('Is photo?', [2200, 220], "={{ $('Restore').first().json.kind }}", 'image');
const tgPhoto = tgSendMedia('TG: photo', [2420, 160], 'sendPhoto', 'photo');

const isVoice = ifNode('Is voice?', [2420, 300], "={{ $('Restore').first().json.kind }}", 'voice');
const tgVoice = tgSendMedia('TG: voice', [2640, 240], 'sendVoice', 'voice');
const tgFile = tgSendMedia('TG: file', [2640, 360], 'sendDocument', 'document');

const result = codeNode('Result', [2860, 220], `const p = $('Restore').first().json;
const res = $input.first().json || {};
const ok = res.ok === true || (res.result && res.result.message_id !== undefined);
const errRaw = ok ? '' : JSON.stringify(res.error || res).slice(0, 500);
return [{ json: {
  ok,
  msg_id: p.msg_id,
  msg_id_sql: String(p.msg_id).replace(/'/g, "''"),
  status_sql: ok ? 'sent' : 'failed',
  error_text: errRaw,
  error_sql: errRaw.replace(/'/g, "''"),
  chat_name: p.chat_name,
} }];`);

const finalize = pgNode('Finalize (db)', [3080, 220], `UPDATE bridge.seen_messages
SET status = '{{ $json.status_sql }}',
    sent_at = CASE WHEN '{{ $json.status_sql }}' = 'sent' THEN now() ELSE sent_at END,
    error = '{{ $json.error_sql }}',
    payload_b64 = CASE WHEN '{{ $json.status_sql }}' = 'sent' THEN NULL ELSE payload_b64 END
WHERE message_id = '{{ $json.msg_id_sql }}'
RETURNING message_id, status;`);

const deliveryFailed = ifNode('Delivery failed?', [3300, 220], '={{ $json.status }}', 'failed');

const tgFailure = tgSendJson('TG: failure alert', [3520, 220],
  "'❗️ Не доставлено в Telegram\\nЧат: ' + $('Result').first().json.chat_name + '\\nID: ' + $('Result').first().json.msg_id + '\\nОшибка: ' + ($('Result').first().json.error_text || '—')");

connect('Wappi Webhook', 'Normalize');
connect('Normalize', 'Status event?');
connect('Status event?', 'TG: session alert', 0);
connect('Status event?', 'Claim (dedupe)', 1);
connect('Claim (dedupe)', 'New message?');
connect('New message?', 'Restore', 0);
connect('New message?', 'Skipped (duplicate)', 1);
connect('Restore', 'Is text?');
connect('Is text?', 'TG: text', 0);
connect('Is text?', 'HEAD media', 1);
connect('HEAD media', 'Too big?');
connect('Too big?', 'TG: size notice', 0);
connect('Too big?', 'Is photo?', 1);
connect('Is photo?', 'TG: photo', 0);
connect('Is photo?', 'Is voice?', 1);
connect('Is voice?', 'TG: voice', 0);
connect('Is voice?', 'TG: file', 1);
connect('TG: text', 'Result');
connect('TG: size notice', 'Result');
connect('TG: photo', 'Result');
connect('TG: voice', 'Result');
connect('TG: file', 'Result');
connect('Result', 'Finalize (db)');
connect('Finalize (db)', 'Delivery failed?');
connect('Delivery failed?', 'TG: failure alert', 0);

const main = workflow('MAX → Telegram (Wappi)', 'max-to-telegram', [
  webhook, normalize, isStatus, tgSessionAlert, claim, isNew, skipped, restore,
  isText, tgText, headMedia, tooBig, tgSizeNotice, isPhoto, tgPhoto,
  isVoice, tgVoice, tgFile, result, finalize, deliveryFailed, tgFailure,
], { errorWorkflow: 'max-errors' });

// ===========================================================================
// 2. HEALTHCHECK: статус профиля Wappi
// ===========================================================================
connections = {};

const schedule = node('Every 5 minutes', 'n8n-nodes-base.scheduleTrigger', 1.2, [0, 0], {
  rule: { interval: [{ field: 'minutes', minutesInterval: 5 }] },
});

const wappiStatus = httpNode('Wappi status', [220, 0], {
  method: 'GET',
  url: "={{ ($env.WAPPI_BASE_URL || 'https://wappi.pro') + '/maxapi/sync/get/status' }}",
  sendQuery: true,
  queryParameters: {
    parameters: [{ name: 'profile_id', value: '={{ $env.WAPPI_PROFILE_ID }}' }],
  },
  sendHeaders: true,
  headerParameters: {
    parameters: [{ name: 'Authorization', value: '={{ $env.WAPPI_TOKEN }}' }],
  },
  options: { timeout: 20000 },
}, { retryOnFail: true, maxTries: 3, waitBetweenTries: 5000, onError: 'continueRegularOutput' });

const authorized = ifBool('Authorized?', [440, 0], '={{ $json.authorized === true }}');

const authOk = node('OK', 'n8n-nodes-base.noOp', 1, [660, -100], {});

const throttle = pgNode('Alert throttle', [660, 100], `WITH upsert AS (
  INSERT INTO bridge.alerts (key, last_sent_at)
  VALUES ('session_lost', now())
  ON CONFLICT (key) DO UPDATE
    SET last_sent_at = now()
    WHERE bridge.alerts.last_sent_at < now() - interval '30 minutes'
  RETURNING 1
)
SELECT count(*)::int AS send FROM upsert;`);

const shouldAlert = ifBool('Send alert?', [880, 100], '={{ Number($json.send) === 1 }}');

const healthAlert = tgSendJson('TG: health alert', [1100, 100],
  "'⚠️ MAX-профиль не авторизован\\nstatus: ' + ($('Wappi status').first().json.status || '—') + '\\napp_status: ' + ($('Wappi status').first().json.app_status || '—') + '\\nprofile: ' + ($env.WAPPI_PROFILE_ID || '—')",
  { maxTries: 3 });

connect('Every 5 minutes', 'Wappi status');
connect('Wappi status', 'Authorized?');
connect('Authorized?', 'OK', 0);
connect('Authorized?', 'Alert throttle', 1);
connect('Alert throttle', 'Send alert?');
connect('Send alert?', 'TG: health alert', 0);

const health = workflow('MAX Bridge: healthcheck', 'max-healthcheck', [
  schedule, wappiStatus, authorized, authOk, throttle, shouldAlert, healthAlert,
], { errorWorkflow: 'max-errors' });

// ===========================================================================
// 3. ERROR TRIGGER
// ===========================================================================
connections = {};

const errorTrigger = node('Error Trigger', 'n8n-nodes-base.errorTrigger', 1, [0, 0], {});

const errorAlert = httpNode('TG: error alert', [220, 0], {
  method: 'POST',
  url: TG_URL('sendMessage'),
  sendBody: true,
  specifyBody: 'json',
  jsonBody: "={{ JSON.stringify({ chat_id: $env.TELEGRAM_OWNER_CHAT_ID, text: '❗️ Ошибка в MAX-мосте\\nСценарий: ' + (($json.workflow && $json.workflow.name) || '—') + '\\nУзел: ' + (($json.execution && $json.execution.lastNodeExecuted) || '—') + '\\nОшибка: ' + String((($json.execution && $json.execution.error && $json.execution.error.message) || 'неизвестно')).slice(0, 500) }) }}",
  options: { timeout: 15000 },
}, { retryOnFail: true, maxTries: 3, waitBetweenTries: 3000, onError: 'continueRegularOutput' });

connect('Error Trigger', 'TG: error alert');

const errors = workflow('MAX Bridge: ошибки', 'max-errors', [errorTrigger, errorAlert]);


// ===========================================================================
// 4. MAINTENANCE: очистка старых данных
// ===========================================================================
connections = {};

const maintSchedule = node('Every hour', 'n8n-nodes-base.scheduleTrigger', 1.2, [0, 0], {
  rule: { interval: [{ field: 'minutes', minutesInterval: 10 }] },
});

const cleanup = pgNode('Cleanup', [220, 0], `WITH del_exec AS (
  DELETE FROM execution_entity e
  WHERE e.status = 'success'
    AND e."stoppedAt" < now() - interval '10 minutes'
    AND NOT EXISTS (SELECT 1 FROM test_case_execution t WHERE t."executionId" = e.id)
    AND NOT EXISTS (SELECT 1 FROM chat_hub_messages c WHERE c."executionId" = e.id)
  RETURNING e.id
),
del_msgs AS (
  DELETE FROM bridge.seen_messages
  WHERE received_at < now() - interval '30 days'
  RETURNING 1
),
del_alerts AS (
  DELETE FROM bridge.alerts
  WHERE last_sent_at < now() - interval '90 days'
  RETURNING 1
)
SELECT (SELECT count(*) FROM del_exec) AS executions_deleted,
       (SELECT count(*) FROM del_msgs) AS messages_deleted,
       (SELECT count(*) FROM del_alerts) AS alerts_deleted;`);

connect('Every hour', 'Cleanup');

const maintenance = workflow('MAX Bridge: maintenance', 'max-maintenance', [
  maintSchedule, cleanup,
], { errorWorkflow: 'max-errors' });

// ===========================================================================
writeFileSync(join(outDir, '01-max-to-telegram.json'), JSON.stringify(main, null, 2));
writeFileSync(join(outDir, '02-healthcheck.json'), JSON.stringify(health, null, 2));
writeFileSync(join(outDir, '03-errors.json'), JSON.stringify(errors, null, 2));
writeFileSync(join(outDir, '04-maintenance.json'), JSON.stringify(maintenance, null, 2));

console.log('written:', outDir);
console.log('main nodes:', main.nodes.length);
