// skills — какой навык из ~/.claude/skills подходит к реплике. Решает словарь facts/skill_words.md («слова → навык»):
// угадывание по одним описаниям навыков слишком часто мимо, а словарь предсказуем — не подсказал, допиши слово.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { recall, indexDocs, readHead, parseSynonyms, stems } = require('./recall.js');
const facts = require('./facts.js');

const skillsDir = () => process.env.SKILLS_DIR || path.join(os.homedir(), '.claude', 'skills');

// description из шапки SKILL.md: в одну строку или блоком YAML («>-», «|») с отступом
function description(head) {
  const m = head.match(/^description:[ \t]*(.*)((?:\r?\n[ \t]+.*)*)/m);
  return m ? `${m[1].replace(/^[>|][+-]?$/, '')} ${m[2]}`.replace(/\s+/g, ' ').trim().replace(/^["']|["']$/g, '') : '';
}

function load(dir) {
  const out = [];
  let ids; try { ids = fs.readdirSync(dir); } catch { return out; }
  for (const id of ids) {
    let head; try { head = readHead(path.join(dir, id, 'SKILL.md'), 4096); } catch { continue; }
    const desc = description(head);
    const said = (desc.match(/«[^»]+»|"[^"]+"|“[^”]+”/g) || []).join(' ');
    // имя и живые фразы в кавычках весят больше остального описания
    out.push({ kind: 'note', id, desc, fstems: [[stems(id.replace(/[-_]/g, ' ')), 3], [stems(said), 2], [stems(desc), 1]] });
  }
  return out;
}

// формат словаря как у синонимов; нет словаря — нет подсказок, навыки даже не читаем
function buildSkillIndex(dir = skillsDir(), vaultDir = facts.vaultDir()) {
  let groups = [];
  try { groups = parseSynonyms(fs.readFileSync(facts.paths(vaultDir).skillWords, 'utf8')).filter(g => g.targets.length); } catch {}
  return indexDocs(groups.length ? load(dir) : [], groups);
}

function findSkills(query, opts = {}) {
  const text = String(query || '').replace(/https?:\S+/g, ' ');
  if (/^\[(ТИК АУДИТА|AUDIT TICK) /.test(text)) return []; // служебная реплика пульта сессий
  const index = opts.index || buildSkillIndex(opts.dir, opts.vaultDir);
  // берём только навык, к которому ведёт прозвучавшее слово; у многозначного («сеть?») в why стоит «?», одно оно не ведёт
  const leads = (word, id) => index.groups.some(g => g.canon === word && g.targets.includes(id));
  return recall(text, { index, min: 5, minProof: 1, max: 2 }).items.filter(r => r.why.some(w => leads(w, r.doc.id)));
}

const cut = s => (s.length > 110 ? s.slice(0, 110).replace(/\s+\S*$/, '') + '…' : s);
const skillLines = items => (items.length
  ? [...items.map(r => `🛠 подходит навык ${r.doc.id}: ${cut(r.doc.desc)}`),
    'навык помогает, если открыть его до начала работы; слово могло совпасть и случайно'].join('\n')
  : '');

module.exports = { findSkills, skillLines, buildSkillIndex };
