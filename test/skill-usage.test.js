'use strict';
// замеры scripts/skill-usage на придуманных чатах: числа сходятся, служебное не считается, секреты не выходят
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { tmpVault, tmpDir } = require('./helpers');

const DIR = path.join(__dirname, '..', 'scripts', 'skill-usage');
const PY = ['python3', 'python'].find(p => spawnSync(p, ['--version']).status === 0);
const opts = { skip: !PY && 'нет Python' };

const vault = tmpVault(), work = tmpDir('su-'), skills = path.join(work, 'skills'), chats = path.join(work, 'chats', '-demo');
for (const id of ['video-reach', 'office-network']) { fs.mkdirSync(path.join(skills, id), { recursive: true }); fs.writeFileSync(path.join(skills, id, 'SKILL.md'), `---\nname: ${id}\ndescription: x\n---\n`); }
fs.writeFileSync(path.join(vault, 'facts', 'skill_words.md'), '- просмотров → video-reach\n- принтер → office-network\n- перевод → gone-skill\n');
fs.mkdirSync(chats, { recursive: true });
let clock = Date.now() - 3600e3;
const row = o => JSON.stringify({ timestamp: new Date(clock += 60e3).toISOString(), ...o });
const user = (content, extra) => row({ type: 'user', message: { role: 'user', content }, ...extra });
const claude = (...content) => row({ type: 'assistant', message: { role: 'assistant', content } });
const tool = (name, input, id = 't' + clock) => ({ type: 'tool_use', id, name, input });
fs.writeFileSync(path.join(chats, 'aaaaaaaa-1.jsonl'), [
  user('почему мало просмотров'),
  claude(tool('Read', { file_path: path.join(skills, 'video-reach', 'SKILL.md') })),
  user('что по мобилке'),
  claude(tool('Read', { file_path: path.join(vault, 'project', 'desk_mobile.md') }, 'r1')),
  user([{ type: 'tool_result', tool_use_id: 'r1', content: 'вывод'.repeat(400) }]),
  claude(tool('Bash', { command: 'head -40 docs/plan.md' })),
  claude(tool('Write', { file_path: 'docs/own.md', content: 'x' }), tool('Bash', { command: 'cat docs/own.md' })),
  claude({ type: 'text', text: 'Прочитал план целиком. Готово.' }),
].join('\n'));
fs.writeFileSync(path.join(chats, 'bbbbbbbb-2.jsonl'), [
  user('[AUDIT TICK 12:00 · timer] принтер'), user('<task-notification>принтер</task-notification>', { origin: { kind: 'task-notification' } }), user('принтер', { isSidechain: true }),
  user('принтер опять не печатает', { origin: { kind: 'human' } }),
  claude({ type: 'text', text: 'Проверьте кабель.\nВход: пароль Qwerty12!' }),
  row({ type: 'attachment', attachment: { type: 'queued_command', prompt: '!!! я же говорил: кабель новый' } }),
].join('\n'));

const env = { ...process.env, VAULT_DIR: vault, SKILLS_DIR: skills, CHATS_DIR: path.dirname(chats), PYTHONDONTWRITEBYTECODE: '1' };
const run = (cmd, script, ...args) => {
  const r = spawnSync(cmd, [path.join(DIR, script), ...args], { env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
};
const py = (...a) => run(PY, ...a), node = (...a) => run(process.execPath, ...a);
const file = name => path.join(work, name);

test('навыки: сколько раз подсказка была бы к месту и открыт ли навык', opts, () => {
  assert.match(py('extract.py', file('m.json')), /^сообщений 3, чатов 2/, 'тик пульта, уведомление, субагент и !команда — не слова человека');
  const out = node('report.js', file('m.json'), '5');
  assert.match(out, /нет на диске: gone-skill/);
  assert.match(out, /сообщений 3, подсказка у 2 \(67 %\); навык подходил 2 раз, открыт 1 \(50 %\)/);
  assert.match(out, /office-network \| принтер опять не печатает/);
});

test('заметки: принесла бы подсказка то, что Claude открыл сам', opts, () => {
  assert.match(py('notes_extract.py', file('n.json')), /чатов 1, открытых заметок 1/);
  assert.match(node('notes_report.js', file('n.json')), /последние 10 дней: открыто заметок 1, .* принесла 1 \(100 %\)/);
  fs.writeFileSync(file('empty.json'), '[]');
  assert.match(node('notes_report.js', file('empty.json')), /не открывали/);
});

test('чтение документов и чем забит чат', opts, () => {
  const out = py('reading.py', '7', file('said.json'));
  assert.match(out, /память: документов 1, целиком 1 \(100 %\)/);
  assert.match(out, /остальное: документов 1, целиком 0 \(0 %\), кусками 1/, 'свой файл не в счёт');
  assert.match(out, /head 40 — 1/);
  const [claim] = JSON.parse(fs.readFileSync(file('said.json'), 'utf8'));
  assert.equal(claim.said, 'Прочитал план целиком.');
  assert.ok(claim.before.includes('head -40 docs/plan.md'));
  assert.match(py('chatload.py'), /команды: их вывод \(1 раз\)/);
});

test('разметка: данные без секретов и служебного, согласие двух разметчиков', opts, () => {
  const day = d => new Date(Date.now() + d * 864e5).toLocaleDateString('sv-SE') + 'T00:00';
  const data = py('for_raters.py', day(-1), day(1));
  const rows = data.trim().split('\n').map(l => JSON.parse(l));
  assert.deepEqual(rows.map(r => r['человек']), ['почему мало просмотров', 'что по мобилке', 'принтер опять не печатает', '!!! я же говорил: кабель новый']);
  assert.deepEqual(rows.map(r => r['написал_пока_шла_работа']), [false, false, false, true]);
  assert.equal(rows[3]['помощник_перед_этим'], 'Проверьте кабель. Вход: пароль [скрыто]');

  fs.writeFileSync(file('d.jsonl'), data);
  const mark = (name, kinds) => fs.writeFileSync(file(name), kinds.map((k, i) => JSON.stringify({ n: i + 1, 'тип': k ? 'возврат' : 'вопрос', 'вид': k })).join('\n'));
  mark('a.jsonl', ['', '', 'сбой', 'не то']);
  mark('b.jsonl', ['', '', '', 'не то']);
  const out = py('agree.py', file('d.jsonl'), file('a.jsonl'), file('b.jsonl'), '--spor');
  assert.match(out, /сообщений 4; возвратов 2 и 1; видят оба 1, только один 1; совпало 75 %, каппа 0\.50/);
  assert.match(out, /3 \[сбой \/ вопрос\][^]*человек: принтер опять не печатает/);
  mark('b.jsonl', ['']);
  assert.match(spawnSync(PY, [path.join(DIR, 'agree.py'), file('d.jsonl'), file('a.jsonl'), file('b.jsonl')], { env, encoding: 'utf8' }).stderr, /размечено не всё, нет номеров: \[2, 3, 4\]/);
});

test('run.sh: оба замера подряд', { skip: opts.skip || process.platform === 'win32' }, () => {
  const r = spawnSync('sh', [path.join(DIR, 'run.sh'), '3'], { env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Навыки:[^]*открыт 1 \(50 %\)[^]*Заметки:[^]*последние 10 дней/);
});
