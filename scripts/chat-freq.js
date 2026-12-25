// Частота слов в своих сообщениях Claude Code → lib/chat-freq.json. Подсказка (lib/recall.js) по ней понимает, какие
// слова о теме ничего не говорят: «работает», «браузер» звучат постоянно, «абонемент» — нет. Без файла всё тоже
// работает, просто все слова равны.
//   node scripts/chat-freq.js [--before 2026-11-24]     раз в пару месяцев; только локальные файлы, без сети
// В файл идут только русские и казахские основы, сказанные ≥ MIN раз, плюс десяток английских из списка EN:
// латиница в сообщениях — это часто логины и пароли, им тут не место.
// Файл личный: он в .gitignore, другим его не отдавать. Другое место для него — VAULT_CHAT_FREQ.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const R = require('../lib/recall');

const MIN = 7;
const EN = new Set('http https www com and code claude project file test server git api url id pdf admin'.split(' '));
const i = process.argv.indexOf('--before');
const before = i > 0 ? Date.parse(process.argv[i + 1]) : Infinity;
const src = process.env.CLAUDE_HISTORY || path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'history.jsonl');
const df = new Map(), seen = new Set();
let n = 0;
for (const line of fs.readFileSync(src, 'utf8').split('\n')) {
  let d; try { d = JSON.parse(line); } catch { continue; }
  let t = String(d.display || '');
  if (!(d.timestamp < before) || !t.trim() || /^[/!]/.test(t)) continue;
  if (/^\[(ТИК АУДИТА|AUDIT TICK) |<task-notification>/.test(t)) continue; // это пишет пульт или субагент, а не человек
  t = t.replace(/\[(Pasted text|Image) #\d+[^\]]*\]/g, ' ').slice(0, 600);
  if (!/[а-яё]/i.test(t) && t.length > 60) continue;                       // вставленный код и логи
  const key = t.slice(0, 200);
  if (t.length > 30 && seen.has(key)) continue;
  seen.add(key); n++;
  for (const s of new Set(R.stems(t))) if (/^[а-яәғқңөұүһі]{2,}$/.test(s) || EN.has(s)) df.set(s, (df.get(s) || 0) + 1);
}
const top = [...df].filter(([, c]) => c >= MIN).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
const out = R.FREQ_FILE();
fs.writeFileSync(out, JSON.stringify({ n, df: Object.fromEntries(top) }) + '\n', { mode: 0o600 });
console.log(`сообщений ${n}, слов ${top.length} → ${out}`);
