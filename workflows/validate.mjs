// Проверка сгенерированных воркфлоу: структура, связи, выражения, ссылки $().
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const dir = join(here, 'json');
let errors = 0;
const err = (f, msg) => { errors += 1; console.error(`[${f}] ${msg}`); };

const walkStrings = (value, cb) => {
  if (typeof value === 'string') cb(value);
  else if (Array.isArray(value)) value.forEach((v) => walkStrings(v, cb));
  else if (value && typeof value === 'object') Object.values(value).forEach((v) => walkStrings(v, cb));
};

for (const file of readdirSync(dir).filter((f) => f.endsWith('.json'))) {
  const wf = JSON.parse(readFileSync(join(dir, file), 'utf8'));
  const names = new Set(wf.nodes.map((n) => n.name));
  const ids = new Set(wf.nodes.map((n) => n.id));

  if (!wf.name || !wf.id) err(file, 'нет name/id');
  if (wf.nodes.length === 0) err(file, 'нет узлов');
  if (ids.size !== wf.nodes.length) err(file, 'дубли id узлов');

  for (const n of wf.nodes) {
    if (!n.type || !n.typeVersion || !n.position) err(file, `узел ${n.name}: нет type/typeVersion/position`);
    if (!n.parameters || typeof n.parameters !== 'object') err(file, `узел ${n.name}: нет parameters`);

    walkStrings(n.parameters, (s) => {
      if (s.startsWith('=')) {
        if (!s.startsWith('={{') || !s.trimEnd().endsWith('}}')) {
          err(file, `узел ${n.name}: выражение не обёрнуто в {{ }}: ${s.slice(0, 80)}`);
        }
        const opens = (s.match(/\{\{/g) || []).length;
        if (opens !== 1) err(file, `узел ${n.name}: вложенные {{ }}: ${s.slice(0, 80)}`);
      }
      for (const m of s.matchAll(/\$\(\s*['"]([^'"]+)['"]\s*\)/g)) {
        if (!names.has(m[1])) err(file, `узел ${n.name}: ссылка на несуществующий узел «${m[1]}»`);
      }
    });
  }

  for (const [from, outs] of Object.entries(wf.connections)) {
    if (!names.has(from)) err(file, `связь из несуществующего узла ${from}`);
    outs.main.forEach((arr, i) => {
      for (const c of arr) {
        if (!names.has(c.node)) err(file, `связь ${from}[${i}] -> несуществующий ${c.node}`);
      }
    });
  }

  const unreachable = wf.nodes.filter((n) => n.type !== 'n8n-nodes-base.webhook' &&
    n.type !== 'n8n-nodes-base.scheduleTrigger' && n.type !== 'n8n-nodes-base.errorTrigger' &&
    !Object.values(wf.connections).some((o) => o.main.some((arr) => arr.some((c) => c.node === n.name))));
  if (unreachable.length) err(file, 'недостижимые узлы: ' + unreachable.map((n) => n.name).join(', '));

  console.log(`ok  ${file}: ${wf.nodes.length} узлов, ${Object.keys(wf.connections).length} источников связей`);
}

if (errors) { console.error(`\n${errors} ошибок`); process.exit(1); }
console.log('\nструктура в порядке');
