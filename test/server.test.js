'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const facts = require('../lib/facts');
const { tmpVault, tmpDir, seed, FAKE } = require('./helpers');

const PORT = 4300 + Math.floor(Math.random() * 500);
const BASE = `http://127.0.0.1:${PORT}`;
let srv, dir;

test.before(async () => {
  dir = tmpVault();
  seed(facts, dir);
  // поиск по формам слов и синонимам
  fs.mkdirSync(path.join(dir, 'project'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'project', 'project_delivery_test.md'), '---\nname: project_delivery_test\ndescription: логистика\n---\n\nПлан доставки: 3 водителя в день.\n');
  fs.mkdirSync(path.join(dir, 'facts'), { recursive: true });
  fs.appendFileSync(path.join(dir, 'facts', 'synonyms.md'), '\n- курьер, курьеры, водитель → project_delivery_test\n');
  const skills = tmpDir('vs-');
  srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, VAULT_DIR: dir, SKILLS_DIR: skills, VAULT_PORT: String(PORT), VAULT_AUTOEXIT: '' }, stdio: 'ignore' });
  for (let i = 0; i < 50; i++) { try { await fetch(BASE + '/api/tree'); return; } catch { await new Promise(r => setTimeout(r, 100)); } }
  throw new Error('server did not start');
});
test.after(() => srv && srv.kill());

const j = async (p, o) => { const r = await fetch(BASE + p, o); return { status: r.status, body: await r.json() }; };
const post = (p, b) => j(p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });

// запрос с произвольными заголовками (fetch не даёт подменить Host и Origin)
const raw = (method, p, headers = {}, body = '') => new Promise((resolve, reject) => {
  const req = require('http').request({ host: '127.0.0.1', port: PORT, path: p, method, headers }, res => {
    let data = '';
    res.on('data', c => { data += c; });
    res.on('end', () => resolve({ status: res.statusCode, body: data }));
  });
  req.on('error', reject);
  req.end(body);
});

test('защита: чужая страница не пишет и не читает через браузер пользователя', async () => {
  const note = 'vault/project/project_vault_app.md';
  const before = (await j('/api/note?id=' + encodeURIComponent(note))).body.raw;
  const payload = JSON.stringify({ id: note, content: 'затёрто чужой страницей' });
  const json = { 'Content-Type': 'application/json' };

  // форма с чужого сайта: «простой» запрос без preflight — text/plain
  assert.equal((await raw('POST', '/api/save', { 'Content-Type': 'text/plain' }, payload)).status, 415);
  // чужой Origin, даже с правильным типом тела
  assert.equal((await raw('POST', '/api/save', { ...json, Origin: 'https://evil.example' }, payload)).status, 403);
  // соседнее локальное приложение на другом порту
  assert.equal((await raw('POST', '/api/save', { ...json, Origin: 'http://127.0.0.1:1' }, payload)).status, 403);
  // <img src> с чужого сайта на GET с побочным действием
  assert.equal((await raw('GET', '/api/open-external?id=' + encodeURIComponent(note), { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  // DNS rebinding: чужое имя указывает на 127.0.0.1
  assert.equal((await raw('GET', '/api/tree', { Host: 'evil.example:' + PORT })).status, 403);
  assert.equal((await raw('GET', '/', { Host: 'evil.example' })).status, 403);
  // вложения: картинку или скрипт из памяти чужая страница не подключит
  assert.equal((await raw('GET', '/file/' + note, { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  assert.equal((await raw('GET', '/file/' + note, { 'Sec-Fetch-Site': 'same-origin' })).status, 200);

  assert.equal((await j('/api/note?id=' + encodeURIComponent(note))).body.raw, before, 'заметка не изменилась');

  // своя страница и CLI работают
  const own = { ...json, Origin: BASE, 'Sec-Fetch-Site': 'same-origin' };
  assert.equal((await raw('POST', '/api/save', own, JSON.stringify({ id: note, content: before }))).status, 200);
  assert.equal((await raw('GET', '/api/tree', { Host: 'localhost:' + PORT })).status, 200);
});

test('GET /api/tree: сводка фактов и ссылки {{fact:}} в заметках', async () => {
  const { body } = await j('/api/tree');
  assert.equal(body.facts.count, 11);
  const n = body.notes.find(x => x.base === 'project_vault_app');
  assert.deepEqual(n.factRefs, ['app_review']);
});

test('GET /api/facts и /api/fact: список без истории, карточка с историей и где упоминается', async () => {
  const { body } = await j('/api/facts');
  assert.equal(body.facts.length, 11);
  assert.equal(body.facts[0].state, 'risk', 'сортировка по состоянию');
  assert.ok(!('history' in body.facts[0]));
  const one = await j('/api/fact?id=app_review');
  assert.equal(one.body.history.length, 1);
  assert.deepEqual(one.body.refs.map(r => r.base), ['project_vault_app']);
  assert.equal((await j('/api/fact?id=nope')).status, 404);
});

test('POST /api/fact: правка из веба пишет историю с «by», секрет → 400, ok и архив', async () => {
  let r = await post('/api/fact', { id: 'app_review', status: 'одобрено', state: 'done', src: 'кабинет' });
  assert.equal(r.status, 200);
  assert.equal(r.body.state, 'done');
  assert.match(r.body.history.at(-1).by, /\(веб :\d+\)$/);
  r = await post('/api/fact', { id: 'app_review', value: FAKE.meta });
  assert.equal(r.status, 400);
  r = await post('/api/fact', { id: 'app_review', ok: true });
  assert.equal(r.body.history.at(-1).ok, true);
  r = await post('/api/fact', { id: 'ad_prepay', archive: true, why: 'потрачено' });
  assert.ok(r.body.archived);
  assert.equal((await j('/api/facts')).body.facts.length, 10);
});

test('GET /api/search: формы слов, синонимы и частичные совпадения', async () => {
  let { body } = await j('/api/search?q=' + encodeURIComponent('доставка курьеры'));
  assert.equal(body[0].base, 'project_delivery_test', '«доставка» находит «доставки», «курьеры» — «водитель» из словаря');
  assert.ok(!body[0].partial);
  ({ body } = await j('/api/search?q=' + encodeURIComponent('доставка марсоход')));
  const hit = body.find(r => r.base === 'project_delivery_test');
  assert.ok(hit && hit.partial, 'нет одного слова из двух — показать как частичное');
  assert.deepEqual(hit.missing, ['марсоход']);
});

test('поиск: журнал дня — после заметок, даже если совпал полнее', async () => {
  const log = path.join(dir, 'logs', '2026-12', '2026-12-24.md');
  fs.mkdirSync(path.dirname(log), { recursive: true });
  fs.writeFileSync(log, '# Журнал\n\n### 10:00 · доставка, водитель и марсоход\n');
  await j('/api/rebuild');
  const bases = (await j('/api/search?q=' + encodeURIComponent('доставка марсоход'))).body.map(r => r.base);
  assert.equal(bases[0], 'project_delivery_test');
  assert.equal(bases.at(-1), '2026-12-24');
});

test('поиск: вместо строк из FACTS.md — сами факты с id', async () => {
  const hit = (await j('/api/search?q=' + encodeURIComponent('долг хостинга'))).body.find(r => r.base === 'FACTS');
  assert.match(hit.snippets[0].text, /^⛔ hosting_debt — не оплачен$/);
  const lines = fs.readFileSync(path.join(dir, 'facts', 'FACTS.md'), 'utf8').split('\n');
  assert.equal(lines[hit.snippets[0].line - 1], '### hosting_debt');
});

test('поиск читает изменённый файл сразу, удалённый из него пропадает', async () => {
  const find = async q => (await j('/api/search?q=' + encodeURIComponent(q))).body.map(r => r.base);
  const p = path.join(dir, 'project', 'project_cache_test.md');
  await post('/api/create', { root: 'vault', folder: 'project', name: 'project_cache_test' });
  assert.deepEqual(await find('баклажаны'), []);
  fs.appendFileSync(p, 'баклажаны\n');
  assert.deepEqual(await find('баклажаны'), ['project_cache_test']);
  fs.rmSync(p);
  assert.deepEqual(await find('баклажаны'), []);
});

test('через веб пишутся только заметки: .git, скрипты и служебные папки закрыты; скрипты в заметках не выполняются', async () => {
  fs.mkdirSync(path.join(dir, '.git'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.git', 'config'), '[core]\n');
  for (const id of ['vault/.git/config', 'vault/.git/x.md', 'vault/facts/facts.json', 'vault/../x.md', 'vault/project'])
    assert.equal((await post('/api/save', { id, content: 'x' })).status, 500, id);
  assert.equal((await post('/api/delete', { id: 'vault/.git/config' })).status, 500);
  assert.equal(fs.readFileSync(path.join(dir, '.git', 'config'), 'utf8'), '[core]\n');
  const note = 'vault/project/project_delivery_test.md';
  assert.equal((await post('/api/save', { id: note, content: '# ok\n' })).status, 200);
  assert.match((await fetch(BASE + '/')).headers.get('content-security-policy'), /script-src 'self';/);
  assert.equal((await fetch(BASE + '/file/' + note)).headers.get('content-security-policy'), 'sandbox');
});

test('CLI: vault find помечает частичное; issues и lint не ругают закрытое и журналы дня, показывают невлезшее и старое', () => {
  const env = { ...process.env, VAULT_DIR: dir, VAULT_PORT: String(PORT) };
  const vault = (...a) => spawnSync(process.execPath, [path.join(__dirname, '..', 'bin', 'vault'), ...a], { env, encoding: 'utf8' }).stdout;
  const put = (rel, text) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); };
  const long = 'слово '.repeat(400);
  put('project/project_delivery_test.md', 'План доставки\n');
  put('project/project_undated.md', `---\nname: project_undated\ndescription: x\n---\n${long}`);
  put('project/project_dated.md', `---\nname: project_dated\ndescription: x\n---\n${long} решили 12.12`);
  put('closed/project_old.md', `без шапки [[net_takoy]] ${long}`);
  put('logs/2026-12/2026-12-25.md', `# Журнал\n${long.repeat(12)}`);
  put('MEMORY.md', Array(203).fill('- строка').join('\n') + '\n');
  facts.set('vacation', { title: 'Отпуск', state: 'wait', status: 'ждём ответа', checked: '2026-01-10' }, { dir });

  assert.match(vault('find', 'доставка', 'марсоход'), /project_delivery_test.*\[частично — нет: марсоход\]/);
  const issues = vault('issues');
  assert.match(issues, /MEMORY\.md не влезает в загрузку: Claude не видит строки 201–203 \(3 шт\.\)/);
  assert.match(issues, /vacation +\d+ дн {2}ждём ответа/);
  assert.doesNotMatch(issues, /project_old|2026-12-25/);
  const lint = vault('lint');
  assert.match(lint, /Без единой даты в тексте: 1 заметок/);
  assert.match(lint, /project_undated/);
  assert.doesNotMatch(lint, /project_old|2026-12-25|MEMORY/);
});
