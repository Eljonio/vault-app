// hook — общее для хуков Claude Code: вход со stdin и записи о сбоях.
// Сбой хука не должен мешать чату, поэтому хук молчит, а причину кладёт в <папка состояния>/<имя>.err:
// vaultctl покажет её на старте следующей сессии. Получилось в следующий раз — запись исчезает сама.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

// В отличие от служебной папки сервера переживает перезагрузку: ~/.local/state, на Windows %LOCALAPPDATA%.
function stateDir() {
  const base = process.env.XDG_STATE_HOME || (process.platform === 'win32' && process.env.LOCALAPPDATA) || path.join(os.homedir(), '.local', 'state');
  return path.join(base, 'vault-app');
}
const errFile = name => path.join(stateDir(), name + '.err');

function failed(name, what, e) {
  const line = `${new Date().toLocaleString('sv-SE')} ${what}: ${String((e && e.message) || e).split('\n')[0]}`;
  try { fs.mkdirSync(stateDir(), { recursive: true }); fs.writeFileSync(errFile(name), line + '\n', { mode: 0o600 }); } catch {}
  return line;
}
function worked(name) { try { fs.rmSync(errFile(name), { force: true }); } catch {} }

// непочиненные сбои одной строкой, '' — всё работает
function failures() {
  let names; try { names = fs.readdirSync(stateDir()).filter(f => f.endsWith('.err')).sort(); } catch { return ''; }
  const text = names.map(f => { try { return fs.readFileSync(path.join(stateDir(), f), 'utf8'); } catch { return ''; } });
  return text.join(' ').replace(/\s+/g, ' ').trim().slice(0, 600);
}

// то же ответом хука SessionStart: строка пользователю на экран и она же в контекст Claude
function report() {
  const text = failures();
  return text && JSON.stringify({ systemMessage: `⚠ Vault: ${text}`,
    hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: `⚠ Память работает со сбоем, пользователь видит эту же строку: ${text}` } });
}

// всё, что Claude Code передал хуку; запустили руками, без входа, — пустая строка
function readStdin() {
  return new Promise(resolve => {
    if (process.stdin.isTTY) return resolve('');
    let data = '';
    const t = setTimeout(() => resolve(data), 2000);
    const done = () => { clearTimeout(t); resolve(data); };
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', c => { data += c; });
    process.stdin.on('end', done);
    process.stdin.on('error', done);
  });
}

module.exports = { stateDir, failed, worked, report, readStdin };
