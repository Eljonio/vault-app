#!/usr/bin/env node
// notes_report.js ДАННЫЕ.json [сколько пропущенных показать=0] — какую долю нужных заметок (тех, что Claude открыл сам)
// подсказка принесла бы по последним репликам. Последние 10 дней считаются отдельно: словарь синонимов правят по более
// ранним, а на последних видно, помогло ли. NO_NEAR=1 — без строки «рядом», чтобы увидеть, что даёт она.
'use strict';
const fs = require('fs');
const { recall, buildIndex } = require('../../lib/recall.js');
const facts = require('../../lib/facts.js');

const chats = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
if (!chats.length) { console.log('заметки памяти в этих чатах не открывали'); process.exit(0); }
const index = buildIndex(facts.vaultDir());
const last = chats.flat().map(e => e[1]).sort().at(-1);
const cut = new Date(Date.parse(last) - 10 * 864e5).toISOString();

const memo = new Map();
function hinted(q) { // что показала бы подсказка на эту реплику
  if (memo.has(q)) return memo.get(q);
  const r = recall(q, { index }), ids = new Set(process.env.NO_NEAR ? [] : r.near);
  for (const { doc } of r.items) { ids.add(doc.id); if (doc.kind === 'fact' && (doc.fact.notes || [])[0]) ids.add(doc.fact.notes[0]); }
  memo.set(q, ids);
  return ids;
}

const stat = { 'раньше': [0, 0, 0], 'последние 10 дней': [0, 0, 0] }, missed = new Map();
for (const events of chats) {
  const said = [];
  for (const [kind, at, value] of events) {
    if (kind === 'u') { said.push(value); continue; }
    if (!said.length) continue;
    const recent = said.slice(-3).some(q => hinted(q).has(value)), ever = recent || said.some(q => hinted(q).has(value));
    const s = stat[at < cut ? 'раньше' : 'последние 10 дней'];
    s[0]++; s[1] += recent; s[2] += ever;
    if (!ever && at < cut) missed.set(value, { n: (missed.get(value)?.n || 0) + 1, q: said.at(-1).replace(/\s+/g, ' ').slice(0, 70) });
  }
}
const share = (a, b) => `${a} (${(100 * a / b).toFixed(0)} %)`;
for (const [name, [n, recent, ever]] of Object.entries(stat))
  console.log(`${name}: ${n ? `открыто заметок ${n}, по трём последним репликам подсказка принесла ${share(recent, n)}, по всему чату ${share(ever, n)}` : 'данных нет'}`);
for (const [note, { n, q }] of [...missed].sort((a, b) => b[1].n - a[1].n).slice(0, +process.argv[3] || 0)) console.log(`  ${n}×  ${note} | ${q}`);
