#!/usr/bin/env node
// report.js ДАННЫЕ.json [примеров=0] — как часто подсказка навыка появилась бы и был ли этот навык открыт в том же чате.
// Примеры берутся вразброс: по ним видно, к месту ли подсказка. Мимо — поправить слова в facts/skill_words.md
'use strict';
const fs = require('fs');
const { findSkills, buildSkillIndex } = require('../../lib/skills.js');

const { msgs, opened } = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const index = buildSkillIndex();
const known = new Set(index.docs.map(d => d.id));
const missing = [...new Set(index.groups.flatMap(g => g.targets))].filter(t => !known.has(t));
if (missing.length) console.log('в словаре есть навыки, которых нет на диске: ' + missing.join(', '));

const cases = new Map(), hints = []; // случай — навык подошёл в этом чате; открыт ли хоть один из подсказанных
for (const m of msgs) {
  const ids = findSkills(m.m, { index }).map(r => r.doc.id);
  if (!ids.length) continue;
  hints.push(`${ids.join('+')} | ${m.m.replace(/\s+/g, ' ').slice(0, 90)}`);
  const key = m.s + '|' + ids[0];
  cases.set(key, cases.get(key) || ids.some(id => (opened[m.s] || {})[id]));
}
const share = (a, b) => (b ? `${(100 * a / b).toFixed(0)} %` : '—');
const used = [...cases.values()].filter(Boolean).length;
console.log(`сообщений ${msgs.length}, подсказка у ${hints.length} (${share(hints.length, msgs.length)}); навык подходил ${cases.size} раз, открыт ${used} (${share(used, cases.size)})`);

const want = +process.argv[3] || 0, step = Math.max(1, hints.length / (want || 1));
for (let i = 0; i < want && i * step < hints.length; i++) console.log('  ' + hints[Math.floor(i * step)]);
