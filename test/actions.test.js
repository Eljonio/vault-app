'use strict';
// журнал дня: просьба, ход мысли, действия по порядку, ответ; без паролей и служебных вставок
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { tmpDir, tmpVault } = require('./helpers');
const { turns, render, local } = require('../lib/actions.js');

const ts = new Date(2026, 11, 25, 12, 0).toISOString(), day = '2026-12-25';
const L = (type, content, extra = {}) => JSON.stringify({ type, timestamp: ts, message: { role: type, content }, ...extra });
const say = (type, text, at) => L(type, type === 'user' ? text : [{ type: 'text', text }], at && { timestamp: at.toISOString() });
const chat = [
  L('user', 'почини письма'),
  L('assistant', [{ type: 'text', text: 'Сначала журнал: причина, скорее всего, там.' }]),
  L('assistant', [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'cat /etc/passwd', description: 'Посмотреть журнал почты' } }]),
  L('user', [{ type: 'tool_result', tool_use_id: 't1', content: 'секретный вывод' }]),
  L('assistant', [{ type: 'tool_use', id: 't2', name: 'Read', input: { file_path: 'C:\\a\\mail.js', limit: 40 } }]),
  L('assistant', [{ type: 'thinking', thinking: '' }, { type: 'thinking', thinking: 'Читаю код, потому что журнал чистый.' }, { type: 'thinking', thinking: 'The user wants…' }]),
  L('assistant', [{ type: 'text', text: 'Чужой агент' }], { isSidechain: true }),
  JSON.stringify({ type: 'attachment', timestamp: ts, attachment: { type: 'queued_command', prompt: 'и проверь оплату' } }),
  L('user', '<system-reminder>служебное</system-reminder>'),
  L('user', '[AUDIT TICK 12:00 · timer] служебное'),
  L('assistant', [{ type: 'text', text: 'Готово, пароль: Qwerty123!x' }]),
];

test('порядок: просьба → ход мысли → действия → ответ; сообщение по ходу работы начинает новую запись', () => {
  const T = turns(chat, day);
  assert.deepEqual(T.map(t => t.said), ['почини письма', 'и проверь оплату']);
  const a = render(T[0]);
  assert.match(a, /Ход мысли:\*\* Сначала журнал[\s\S]*- Посмотреть журнал почты\n- прочитать mail\.js \(часть: с 1, строк 40\)/);
  assert.match(a, /Читаю код, потому что журнал чистый/);
  assert.match(render(T[1]), /\*\*Ответ:\*\* Готово/);
});

test('в журнал не попадают пароли, команды, их вывод, рассуждения модели и чужие агенты', () => {
  const all = turns(chat, day).map(render).join('\n');
  for (const bad of ['Qwerty123!x', 'passwd', 'секретный вывод', 'Чужой агент', 'служебное', 'The user wants']) assert.ok(!all.includes(bad), bad);
});

test('запись относится к дню просьбы, даже если ответ пришёл после полуночи', () => {
  const night = [say('user', 'почини сборку', new Date(2026, 11, 24, 23, 50)), say('assistant', 'Собралось.', new Date(2026, 11, 25, 0, 10)),
    say('user', 'теперь тесты', new Date(2026, 11, 25, 0, 20)), say('assistant', 'Зелёные.', new Date(2026, 11, 25, 0, 30))];
  assert.match(turns(night, '2026-12-24').map(render).join('\n'), /^### 23:50 · почини сборку\n\n\*\*Ответ:\*\* Собралось\.$/);
  assert.match(turns(night, day).map(render).join('\n'), /^### 00:20 · теперь тесты\n\n\*\*Ответ:\*\* Зелёные\.$/);
  assert.deepEqual(turns(night, '2026-01-01'), []);
});

test('короткая просьба повторяется по-настоящему, копия длинной — та же запись', () => {
  const long = 'сделай, пожалуйста, страницу оплаты домена и проверь её на телефоне';
  const T = turns([say('user', 'дальше'), say('assistant', 'Шаг 1.'), say('user', 'дальше'), say('user', 'дальше'), say('assistant', 'Шаг 2.'),
    say('user', long), say('assistant', 'Делаю.'), say('user', long), say('assistant', 'Готово.')], day);
  assert.deepEqual(T.map(t => [t.said.slice(0, 6), t.steps.map(s => s.text)]), [['дальше', ['Шаг 1.']], ['дальше', ['Шаг 2.']], ['сделай', ['Делаю.', 'Готово.']]]);
});

test('action-log: пишет logs/ГГГГ-ММ/день.md в память; сбой записан и сам исчезает; память с нуля не создаёт', async () => {
  const vault = tmpVault(), home = tmpDir('al-'), state = tmpDir('al-st-');
  const env = { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: path.join(home, 'cfg'), CHATS_DIR: '', XDG_STATE_HOME: state };
  const run = (VAULT_DIR, ...args) => spawnSync(process.execPath, [path.join(__dirname, '..', 'bin', 'action-log'), ...args], { env: { ...env, VAULT_DIR }, encoding: 'utf8' });
  const err = path.join(state, 'vault-app', 'actions.err'), today = local(Date.now()).day;

  assert.match(run(vault).stdout, /записей нет/, 'папки с чатами ещё нет');
  const project = path.join(home, 'cfg', 'projects', '-tmp-demo');
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, '0123456789.jsonl'), [say('user', 'оплати домен', new Date()), say('assistant', 'Оплачен до мая.', new Date())].join('\n'));

  const gone = path.join(home, 'no-vault');
  assert.equal(run(gone).status, 1);
  assert.ok(!fs.existsSync(gone));
  assert.match(fs.readFileSync(err, 'utf8'), /журнал дня не записался: нет папки памяти/);

  const out = path.join(vault, 'logs', today.slice(0, 7), today + '.md');
  assert.equal(run(vault, '--hook').status, 0);
  for (let i = 0; i < 100 && (!fs.existsSync(out) || fs.existsSync(err)); i++) await new Promise(r => setTimeout(r, 50));
  assert.match(fs.readFileSync(out, 'utf8'), /^# Журнал .*\n[\s\S]*## Чат 01234567\n\n### \d\d:\d\d · оплати домен\n\n\*\*Ответ:\*\* Оплачен до мая\./);
  assert.ok(!fs.existsSync(err), 'получилось — запись о сбое исчезла');
  assert.deepEqual(fs.readdirSync(path.dirname(out)), [today + '.md'], 'временных файлов не осталось');
  assert.equal(run(vault, 'вчера').status, 1);
  assert.ok(!fs.existsSync(err), 'опечатка в дате — не сбой журнала');
});

test('action-log: hide.json вырезает лишнее при каждой сборке; испорченный список не даёт записать журнал без вырезок', () => {
  const vault = tmpVault(), home = tmpDir('al-'), state = tmpDir('al-st-'), today = local(Date.now()).day;
  const env = { ...process.env, HOME: home, USERPROFILE: home, CHATS_DIR: path.join(home, 'chats'), XDG_STATE_HOME: state, VAULT_DIR: vault, ACTION_LOG_HIDE: '' };
  const run = () => spawnSync(process.execPath, [path.join(__dirname, '..', 'bin', 'action-log')], { env, encoding: 'utf8' });
  const rules = path.join(state, 'action-log', 'hide.json'), out = path.join(vault, 'logs', today.slice(0, 7), today + '.md');
  fs.mkdirSync(path.join(home, 'chats', 'demo'), { recursive: true });
  fs.mkdirSync(path.dirname(rules), { recursive: true });
  fs.writeFileSync(path.join(home, 'chats', 'demo', '0123456789.jsonl'), [say('user', 'закажи подарок: синий шарф', new Date()), say('assistant', 'Синий шарф заказан.', new Date())].join('\n'));

  fs.writeFileSync(rules, JSON.stringify([['[Сс]иний шарф', '$& скрыто']]));
  assert.equal(run().status, 0);
  const text = fs.readFileSync(out, 'utf8');
  assert.match(text, /закажи подарок: \$& скрыто/);
  assert.doesNotMatch(text, /синий шарф/i);

  fs.writeFileSync(rules, '[["синий');
  assert.equal(run().status, 1);
  assert.equal(fs.readFileSync(out, 'utf8'), text);
});
