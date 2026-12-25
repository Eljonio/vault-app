'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const facts = require('../lib/facts');
const { tmpVault, tmpDir, seed, FAKE } = require('./helpers');
const R = require('../lib/recall');

const dir = tmpVault();
seed(facts, dir);
const ix = R.buildIndex(dir);
const top = (q, n = 3) => R.recall(q, { dir, index: ix }).items.slice(0, n).map(r => r.doc.id);

test('стемминг и похожесть', () => {
  assert.equal(R.stem('мобилке'), R.stem('мобилка'));
  assert.equal(R.stem('агентам'), 'агент');
  assert.ok(R.sim(R.stem('агентам'), R.stem('агентами')) >= 0.6);
  assert.equal(R.sim(R.stem('раскрой'), R.stem('раскладка')), 0, 'общие 4 буквы — ещё не родство');
  assert.equal(R.sim('мет', 'метр'), 0, 'короткие — только целиком');
  assert.equal(R.norm('Ёлка, $50!'), 'елка 50');
});

test('словарь: варианты, многословные, цели', () => {
  const g = R.parseSynonyms('# x\n- acme, acme corp, тётя алиса → desk_acme\nне список\n- jira, джира');
  assert.equal(g.length, 2);
  assert.deepEqual(g[0].targets, ['desk_acme']);
  assert.ok(g[0].seqs.some(s => s.length === 2 && s[0] === 'acme'));
});

// разговорные фразы (синтетические примеры) → что должно оказаться наверху
const CASES = [
  ['ну шо по агентам', 'agents_reports'],
  ['джира ключ', 'jira_key'],
  ['app review мы же подавали', 'app_review'],
  ['че по мобилке', 'desk_mobile'],
  ['acme corp', 'desk_acme'],
  ['тётя Алиса что там', 'desk_acme'],
  ['црм загрузил?', 'crm_prod_version'],
  ['$50', 'ad_prepay'],
  ['аудитор', 'project_claude_panel'],
  ['мастерская станок', 'workshop_machine'],
  ['новостные каналы', 'news_channels'],
];
for (const [q, want] of CASES) {
  test(`recall «${q}» → ${want}`, () => {
    const got = top(q);
    assert.ok(got.includes(want), `${q}: ${got.join(', ')}`);
  });
}

test('стол, на который ссылается найденный факт, подтягивается', () => {
  assert.ok(top('джира ключ', 5).includes('desk_tracker'));
});

test('мусор и стоп-слова → пусто; вывод ≤ 1 КБ', () => {
  assert.equal(R.recall('ну шо там как', { dir, index: ix }).items.length, 0);
  assert.equal(R.format(R.recall('ну шо там', { dir, index: ix })), '');
  for (const [q] of CASES) {
    const out = R.format(R.recall(q, { dir, index: ix }));
    assert.ok(Buffer.byteLength(out) <= 1000, `${q}: ${Buffer.byteLength(out)} байт`);
  }
  const out = R.format(R.recall('че по мобилке', { dir, index: ix }));
  assert.match(out, /^память \(vault-recall\)/);
  assert.match(out, /⛔ hosting_debt «Долг хостинга» — не оплачен/);
});

test('bin/vault-recall --hook: JSON на stdin, слэш-команды и ошибки молча', () => {
  const bin = path.join(__dirname, '..', 'bin', 'vault-recall');
  const env = { ...process.env, VAULT_DIR: dir };
  let r = spawnSync(bin, ['--hook'], { input: JSON.stringify({ prompt: 'acme corp', session_id: 'x' }), env, encoding: 'utf8' });
  assert.equal(r.status, 0);
  assert.match(r.stdout, /desk_acme/);
  r = spawnSync(bin, ['--hook'], { input: JSON.stringify({ prompt: '/clear' }), env, encoding: 'utf8' });
  assert.equal(r.stdout, '');
  r = spawnSync(bin, ['--hook'], { input: 'не json, но про мобилку', env, encoding: 'utf8' });
  assert.equal(r.status, 0);
  r = spawnSync(bin, ['--hook'], { input: '{"prompt":"мобилка"}', env: { ...process.env, VAULT_DIR: '/nonexistent/x' }, encoding: 'utf8' });
  assert.equal(r.status, 0, 'нет vault — молчим, не роняем хук');
});

test('стоп-слова: местоимения и глаголы-команды не дают очков', () => {
  for (const w of ['этого', 'моего', 'удали', 'посмотри', 'сделай']) assert.ok(R.STOP.has(w), w);
  const r = R.recall('удали этого с моего терминала', { dir, index: ix });
  assert.deepEqual(r.units, ['терминала']);
});

test('хаб: заметка-стол получает 0.3 от лучшего факта, а не сумму всех', () => {
  const r = R.recall('че по мобилке', { dir, index: ix });
  const desk = r.items.find(x => x.doc.id === 'desk_mobile');
  assert.ok(desk, 'desk_mobile найден');
  // тот же vault без фактов → очки стола за свои слова и словарь
  const bare = tmpVault();
  const own = R.recall('че по мобилке', { dir: bare, index: R.buildIndex(bare) }).items.find(x => x.doc.id === 'desk_mobile').score;
  const linked = R.recall('че по мобилке', { dir, index: ix, max: 50 }).items.filter(x => x.doc.kind === 'fact' && (x.doc.fact.notes || []).includes('desk_mobile')).map(x => x.score).sort((a, b) => b - a);
  assert.ok(linked.length >= 2, 'к desk_mobile привязано ≥2 найденных факта');
  const bonus = desk.score - own;
  const sum = linked.reduce((a, x) => a + x, 0);
  assert.ok(bonus <= 0.3 * linked[0] + 0.05 * (sum - linked[0]) + 1e-6, `бонус ${bonus} по формуле`);
  assert.ok(bonus < 0.3 * sum, `бонус ${bonus} меньше старой суммы ${0.3 * sum}`);
});

// ---------- меньше шума: одно случайное слово тему не доказывает ----------
test('начало слова — ещё не то же слово: «спор» не спорттовары, «продавать» не выкат', () => {
  const d = tmpVault();
  fs.writeFileSync(path.join(d, 'facts', 'synonyms.md'), '- acme, спорттовары → desk_acme\n- выкат, прод, выкатил → crm_prod_version\n');
  seed(facts, d);
  const i = R.buildIndex(d);
  const units = q => R.recall(q, { dir: d, index: i }).units;
  assert.ok(!units('спор окончен').includes('acme'));
  assert.ok(!units('кому это продавать').includes('выкат'));
  assert.ok(units('у спорттоваров что').includes('acme'), 'падеж того же слова узнаём');
});

test('«?» в словаре: многозначное слово одно тему не доказывает, вместе с другим — помогает', () => {
  const g = R.parseSynonyms('- бот?, бота?, мозг бота → desk_acme')[0];
  assert.equal(g.canon, 'бот');
  assert.deepEqual(g.weak, [true, false], '«бот» и «бота» — одна основа');
  const d = tmpVault();
  fs.writeFileSync(path.join(d, 'facts', 'synonyms.md'), '- бот?, мозг бота → desk_acme\n');
  const found = q => R.recall(q, { dir: d, index: R.buildIndex(d) }).items.map(r => r.doc.id);
  assert.deepEqual(found('что там бот'), []);
  assert.deepEqual(found('что там с мозгом бота'), ['desk_acme']);
  assert.deepEqual(found('что там бот магазина'), ['desk_acme'], '«магазин» из описания и «бот?» вместе');
});

test('обёртка вставки, адреса, пути и хеши не считаются словами', () => {
  const u = R.recall('<pasted_content id="f2ba">смотри https://www.example.com/watch?v=abc123def и ~/projects/vault-app/server.js, C:\\Users\\alice\\build\\report.txt 5f45246aa</pasted_content>', { dir, index: ix }).units;
  for (const bad of ['pasted', 'content', 'f2ba', 'watch', 'https', 'projects', 'users', 'alice', '5f45246aa']) assert.ok(!u.includes(bad), bad);
  for (const good of ['example', 'server', 'report']) assert.ok(u.includes(good), good);
});

test('слово, которое звучит в каждой фразе, тему не доказывает; без файла частот все слова равны', () => {
  const lib = JSON.stringify(path.join(__dirname, '..', 'lib', 'recall.js'));
  const run = freq => JSON.parse(spawnSync(process.execPath, ['-e', `const R = require(${lib});
    console.log(JSON.stringify({ r: ['магазин', 'сервер', 'спринты'].map(w => R.rarity(R.stem(w))), ids: R.recall('магазин').items.map(x => x.doc.id) }))`],
  { env: { ...process.env, VAULT_DIR: dir, VAULT_CHAT_FREQ: freq }, encoding: 'utf8' }).stdout);
  const file = path.join(tmpDir('vf-'), 'freq.json');
  fs.writeFileSync(file, JSON.stringify({ n: 1000, df: { магазин: 40, сервер: 5 } }));
  const own = run(file);
  assert.equal(own.r[0], 0, '4 % сообщений — слово ни о чём');
  assert.ok(own.r[1] > 0 && own.r[1] < 1);
  assert.equal(own.r[2], 1);
  assert.deepEqual(own.ids, []);
  const none = run(file + '.нет');
  assert.deepEqual(none.r, [1, 1, 1]);
  assert.ok(none.ids.includes('acme_bot_rollout'), none.ids.join());
  fs.writeFileSync(file, '{"n": обрыв');
  assert.deepEqual(run(file), none, 'битый файл — как будто его нет');
});

test('scripts/chat-freq.js: считает слова человека; латиница, команды и сообщения пульта не попадают', () => {
  const d = tmpDir('vf-'), src = path.join(d, 'history.jsonl'), out = path.join(d, 'freq.json');
  const say = (display, k) => Array.from({ length: k }, (_, i) => JSON.stringify({ display: display.replace('#', i), timestamp: 1e12 + i }));
  fs.writeFileSync(src, [...say('сервер # не работает, claude, пароль Romashka77', 9), ...say('оплата домена #', 3), ...say('/clear #', 9),
    ...say('[ТИК АУДИТА 10:0# · план] заметка', 9), ...say('[AUDIT TICK 10:0# · plan] заметка', 9)].join('\n') + '\n{обрыв');
  const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'chat-freq.js')], { env: { ...process.env, CLAUDE_HISTORY: src, VAULT_CHAT_FREQ: out }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const { n, df } = JSON.parse(fs.readFileSync(out, 'utf8'));
  assert.equal(n, 12);
  assert.equal(df[R.stem('сервер')], 9);
  assert.equal(df.claude, 9);
  assert.deepEqual(Object.keys(df).filter(k => /romashka|домен|заметк|clear/.test(k)), []);
});

test('заметка находится по словам из текста; меняется одна — перечитывается одна; паролей в кэше нет', () => {
  const d = tmpVault();
  seed(facts, d);
  const p = path.join(d, 'project', 'desk_workshop.md');
  const has = () => R.recall('что там с полировкой и лаком', { dir: d, index: R.buildIndex(d) }).items.some(r => r.doc.id === 'desk_workshop');
  assert.equal(has(), false);
  fs.appendFileSync(p, `\nПолировка и лак. Полировку делаем дважды, лаку сохнуть сутки, после полировки снова лак.\nпароль: Ромашка77 Ромашка77 Ромашка77\n${FAKE.github} ${FAKE.github} ${FAKE.github}\n`);
  fs.utimesSync(p, new Date(), new Date(Date.now() + 5000));
  assert.equal(has(), true);
  const cache = fs.readdirSync(process.env.XDG_RUNTIME_DIR).filter(f => f.startsWith('vault-recall-')).map(f => fs.readFileSync(path.join(process.env.XDG_RUNTIME_DIR, f), 'utf8')).join('');
  assert.ok(/полировк/.test(cache), 'слова из текста лежат в кэше');
  assert.ok(!/ромашк|ghp_/i.test(cache));
});

test('соседи по ссылкам: к столу приходят его заметки, служебные и несуществующие — нет; всё в пределах 1 КБ', () => {
  const d = tmpVault();
  seed(facts, d);
  fs.writeFileSync(path.join(d, 'project', 'project_open_tasks.md'), '---\nname: project_open_tasks\ndescription: "Открытые задачи"\n---\n');
  fs.appendFileSync(path.join(d, 'project', 'desk_acme.md'), '\n[[desk_tracker]] [[desk_crm]] [[desk_crm]] [[project_open_tasks]] [[net_takoy]] [[desk_acme]]\n');
  const res = R.recall('что там у acme corp', { dir: d });
  assert.deepEqual(res.near, ['desk_crm', 'desk_tracker']);
  assert.match(R.format(res), /🔗 рядом: desk_crm · desk_tracker/);
  // длинные имена соседей не выталкивают строку за предел и не съедают сами находки
  const long = Array.from({ length: 10 }, (_, i) => 'project_' + 'очень_длинное_имя_'.repeat(3) + i);
  const out = R.format({ ...res, near: long });
  assert.ok(Buffer.byteLength(out) <= 1000, Buffer.byteLength(out) + ' байт');
  assert.match(out, /🔗 рядом: project_/);
  for (const r of res.items) assert.ok(out.includes(r.doc.id), r.doc.id);
});
