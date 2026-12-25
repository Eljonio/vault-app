'use strict';
// хуки vaultctl и vault-recall, снимки vault-commit: сбой виден на старте следующей сессии, снимки не мешают друг другу
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync, execFileSync } = require('child_process');
const { tmpVault, tmpDir } = require('./helpers');

const BIN = path.join(__dirname, '..', 'bin');
const dir = tmpVault(), run = tmpDir('vr-');
// порт свободный: `vaultctl kill` в конце гасит того, кто его слушает
const port = execFileSync(process.execPath, ['-e', "const s = require('net').createServer().listen(0, '127.0.0.1', () => { console.log(s.address().port); s.close(); })"], { encoding: 'utf8' }).trim();
const env = {
  ...process.env, VAULT_DIR: dir, SKILLS_DIR: tmpDir('vs-'), VAULT_RUN_DIR: run, VAULT_LOG: path.join(run, 'server.log'),
  VAULT_PORT: port, XDG_STATE_HOME: tmpDir('vst-'),
};
const bin = (script, args = [], input = '') => spawnSync(path.join(BIN, script), args, { env, input, encoding: 'utf8' });
const ctl = cmd => bin('vaultctl', [cmd], '{"session_id":"t1"}');
const git = (...a) => spawnSync('git', ['-C', dir, ...a], { encoding: 'utf8' });
test.after(() => ctl('kill'));

test('память без git: старт молчит — это выбор, а не сбой', () => {
  assert.equal(ctl('hook-start').stdout, '');
});

test('снимок: сбой — код 1 и строка на следующем старте; починили — снова тишина', () => {
  git('init', '-q');
  assert.equal(ctl('hook-start').stdout, '');
  assert.match(git('log', '--oneline').stdout, /правки вне сессии/);
  const lock = path.join(dir, '.git', 'index.lock');
  fs.writeFileSync(lock, '');
  fs.appendFileSync(path.join(dir, 'project', 'desk_crm.md'), 'правка\n');
  const r = bin('vault-commit', ['x']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^vault-commit: .*index\.lock/);
  ctl('hook-stop');
  const out = JSON.parse(ctl('hook-start').stdout);
  assert.match(out.systemMessage, /снимок памяти в git не записался: .*index\.lock/);
  assert.equal(out.hookSpecificOutput.hookEventName, 'SessionStart');
  assert.match(out.hookSpecificOutput.additionalContext, /index\.lock/);
  // замок старше 10 минут остался от выключения — снимается сам
  const old = new Date(Date.now() - 11 * 60e3);
  fs.utimesSync(lock, old, old);
  assert.equal(ctl('hook-start').stdout, '');
  assert.equal(git('status', '--short').stdout, '');
});

test('снимки одновременно: ни один не падает', async () => {
  const add = name => fs.appendFileSync(path.join(dir, 'project', name + '.md'), 'x\n');
  const codes = await Promise.all([1, 2, 3, 4].map(i => new Promise(done => {
    add('par_' + i);
    spawn(path.join(BIN, 'vault-commit'), ['п' + i], { env, stdio: 'ignore' }).on('exit', done);
  })));
  assert.deepEqual(codes, [0, 0, 0, 0]);
  assert.equal(git('status', '--short').stdout, '');
});

test('битый facts.json: сообщение проходит, причина — на старте следующей сессии; слэш-команда её не стирает', () => {
  const p = path.join(dir, 'facts', 'facts.json');
  fs.writeFileSync(p, '{"facts": {обрыв');
  const say = prompt => bin('vault-recall', ['--hook'], JSON.stringify({ prompt }));
  assert.equal(say('что по мобилке').status, 0);
  say('/clear');
  assert.match(JSON.parse(ctl('hook-start').stdout).systemMessage, /подсказка из памяти не работает/);
  fs.rmSync(p);
  say('что по мобилке');
  assert.equal(ctl('hook-start').stdout, '');
});

test('своя служебная папка у каждого порта: пробная копия не гасит основной сервер', () => {
  const base = tmpDir('vrun-');
  // help: папка создаётся, а сервер на этом порту не трогается
  for (const VAULT_PORT of ['4040', port]) spawnSync(path.join(BIN, 'vaultctl'), ['help'], { env: { ...env, VAULT_RUN_DIR: '', XDG_RUNTIME_DIR: base, VAULT_PORT } });
  assert.deepEqual(fs.readdirSync(base).sort(), ['vault-app', 'vault-app-' + port]);
});
