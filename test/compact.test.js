'use strict';
// compact-guard: предупреждение до автосжатия чата — вовремя, по одному разу и заново после сжатия
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { tmpDir } = require('./helpers');
const { limits, level } = require('../lib/compact.js');

const BIN = path.join(__dirname, '..', 'bin', 'compact-guard');
const home = tmpDir('cg-');
fs.mkdirSync(path.join(home, '.claude'));
// тесты могут идти внутри Claude Code: его переменные (окно, модель, папка настроек) сюда не пускаем
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE|ANTHROPIC|DISABLE_)/.test(k)));
Object.assign(env, { HOME: home, USERPROFILE: home, XDG_STATE_HOME: path.join(home, 'state') });
const chat = path.join(home, 'chat.jsonl');
const answer = (n, extra = {}, model = 'claude-opus-5-6') => JSON.stringify({ type: 'assistant', ...extra, message: { model, usage: { input_tokens: 2, cache_read_input_tokens: n - 12, cache_creation_input_tokens: 0, output_tokens: 10 } } }) + '\n';
const boundary = JSON.stringify({ type: 'system', subtype: 'compact_boundary' }) + '\n';
const add = s => fs.appendFileSync(chat, s);
const run = (input, more = {}) => spawnSync(process.execPath, [BIN], { env: { ...env, ...more }, encoding: 'utf8', input });
const hook = (extra = {}, more) => {
  const r = run(JSON.stringify({ session_id: 's1', transcript_path: chat, hook_event_name: 'PostToolBatch', ...extra }), more);
  assert.equal(r.status, 0);
  return r.stdout ? JSON.parse(r.stdout) : null;
};

test('круг: 200 тыс. — раз, 300 — раз, после сжатия всё заново', () => {
  assert.equal(hook(), null); // первая реплика: записи чата ещё нет
  add(answer(199e3)); assert.equal(hook(), null);
  add(answer(203e3));
  const first = hook();
  assert.match(first.systemMessage, /203 из 367 тыс\..*молчать около часа/);
  assert.equal(first.hookSpecificOutput.hookEventName, 'PostToolBatch');
  assert.equal(hook(), null);
  add(answer(304e3));
  const second = hook({ hook_event_name: 'UserPromptSubmit' });
  assert.match(second.systemMessage, /скоро сожмётся: 304 из 367/);
  assert.match(second.hookSpecificOutput.additionalContext, /записывают до ответа/);
  assert.equal(second.hookSpecificOutput.hookEventName, 'UserPromptSubmit');
  assert.equal(hook(), null);
  add(boundary); assert.equal(hook(), null); // граница новее последнего ответа: старые 304 тыс. не считаются
  add(answer(210e3)); assert.match(hook().systemMessage, /210 из 367/);
});

test('чужие строки не путают: ответ субагента, слова про сжатие в тексте, строка длиннее мегабайта', () => {
  fs.writeFileSync(chat, answer(305e3));
  add(answer(20e3, { isSidechain: true }));
  add(JSON.stringify({ type: 'user', message: { content: boundary + 'x'.repeat(1.5e6) } }) + '\n');
  assert.match(hook({ session_id: 's2' }).systemMessage, /305 из 367/);
  assert.equal(hook({ session_id: 's3', agent_id: 'a1' }), null);
});

test('окно и настройки берутся из переменных и settings.json', () => {
  fs.writeFileSync(chat, answer(150e3));
  assert.equal(hook({ session_id: 's4' }), null);
  assert.match(hook({ session_id: 's4' }, { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '200k' }).systemMessage, /скоро сожмётся: 150 из 167/);
  const cfg = tmpDir('cg-cfg-');
  fs.writeFileSync(path.join(cfg, 'settings.json'), JSON.stringify({ autoCompactWindow: 200000 }));
  assert.match(hook({ session_id: 's5' }, { CLAUDE_CONFIG_DIR: cfg }).systemMessage, /150 из 167/);
  fs.writeFileSync(chat, answer(150e3, {}, 'claude-haiku-4-5-20251001'));
  assert.match(hook({ session_id: 's6' }).systemMessage, /150 из 167/, 'у прежних моделей окно 200 тыс.');
});

test('пороги: чьё окно главнее, старые модели, продолженный чат, выключенное сжатие', () => {
  const at = o => limits({ model: 'claude-opus-5-6', ...o })?.compact;
  assert.equal(at({}), 367e3);
  // /autocompact сохраняет окно у модели; «auto» там отменяет общий ключ; переменная важнее всего
  const forModel = v => ({ autoCompactWindow: 500000, modelSettings: { 'claude-opus-5-6': { autoCompactWindow: v } } });
  assert.equal(at({ settings: forModel(600000) }), 567e3);
  assert.equal(at({ settings: forModel('auto') }), 367e3);
  assert.equal(at({ settings: { autoCompactWindow: 500000 } }), 467e3);
  assert.equal(at({ settings: forModel(600000), env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '1M' } }), 967e3);
  assert.equal(at({ env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '200' } }), 67e3, 'меньше 100 тыс. — это 100 тыс.');
  assert.equal(at({ env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: 'много' } }), 367e3);
  assert.equal(at({ env: { CLAUDE_CODE_DISABLE_1M_CONTEXT: '1' }, settings: { autoCompactWindow: 500000 } }), 167e3);
  assert.equal(at({ env: { CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: '50' } }), 500e3);
  assert.equal(at({ tokens: 450e3 }), 967e3, 'продолжили чат, где уже больше 400 тыс.');

  for (const [model, compact] of [['claude-opus-4-7', 367e3], ['claude-opus-4-6', 167e3], ['claude-sonnet-4-5-20250929', 167e3], ['claude-sonnet-5', 367e3], ['claude-haiku-5-5', 367e3], ['claude-fable-5', 367e3]])
    assert.equal(at({ model }), compact, model);
  assert.equal(at({ model: 'claude-opus-4-6', settings: { model: 'opus[1m]' } }), 967e3);
  assert.equal(at({ model: 'claude-opus-4-6', tokens: 230e3 }), 967e3, 'больше 200 тыс. бывает только с [1m]');

  assert.equal(at({ settings: { autoCompactEnabled: false } }), undefined);
  assert.equal(at({ env: { DISABLE_AUTO_COMPACT: '1' } }), undefined);
  assert.equal(level(360e3, null), 0);
  assert.equal(level(250e3, limits({})), 1);
  assert.equal(level(250e3, limits({ settings: { idleCompaction: false } })), 0);
  assert.equal(level(130e3, limits({ env: { CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS: '5000' } })), 1);
});

test('сбой: чат не страдает, причина записана, починилось — запись исчезла', () => {
  const err = path.join(home, 'state', 'vault-app', 'compact.err');
  const r = run('{обрыв');
  assert.equal(r.status, 0); assert.equal(r.stdout, '');
  assert.match(fs.readFileSync(err, 'utf8'), /предупреждение о сжатии чата не работает/);
  hook(); assert.ok(!fs.existsSync(err));
});
