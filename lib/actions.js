// actions — журнал дня: просьба пользователя → ход мысли → что Claude делал по порядку → ответ.
// Собирается из записей Claude Code: они живут 30 дней, журнал остаётся в памяти. Команды и их вывод не берём, там бывают доступы.
'use strict';
const fs = require('fs');
const path = require('path');
const { redact } = require('./redact.js');
const { isoLocal } = require('./facts.js');

const flat = (s, n) => { const t = redact(s).replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1).trimEnd() + '…' : t; };
const base = p => String(p || '').split(/[\\/]/).pop();
const local = ts => { const [day, time] = isoLocal(new Date(ts)).split(' '); return { day, time }; };

// служебные вставки (самого Claude Code и пульта сессий на двух языках) — не слова пользователя
const SERVICE = /^(<(?!pasted_content)|\[Request interrupted|\[(ТИК АУДИТА|AUDIT TICK|Летопись пульта|Panel fact log|Пульт Claude|Claude Panel)|This session is being continued|Base directory for this skill|Caveat:|Tool loaded)/;
function userText(o) {
  if (o.attachment?.type === 'queued_command') return typeof o.attachment.prompt === 'string' ? o.attachment.prompt : '';
  if (o.type !== 'user' || o.isMeta || o.isCompactSummary) return '';
  const c = o.message?.content;
  if (typeof c === 'string') return c;
  return Array.isArray(c) ? c.filter(b => b.type === 'text').map(b => b.text).join(' ') : '';
}

function action(b) {
  const i = b.input || {};
  switch (b.name) {
    case 'Read': return `прочитать ${base(i.file_path)}${i.limit || i.offset ? ` (часть: с ${i.offset || 1}, строк ${i.limit || 'до конца'})` : ''}`;
    case 'Write': return `записать ${base(i.file_path)}`;
    case 'Edit': return `изменить ${base(i.file_path)}`;
    case 'WebSearch': return `искать в сети: ${i.query}`;
    case 'WebFetch': return `открыть ${i.url}`;
    case 'Agent': return `запустить агента: ${i.description}`;
    case 'SendMessage': return `написать агенту: ${i.summary || ''}`;
    case 'Skill': return `открыть навык ${i.skill}`;
    case 'ToolSearch': case 'ScheduleWakeup': return '';
    default: return i.description || b.name;
  }
}

// строки одного чата → записи по просьбам. День записи — день просьбы: ответ, пришедший после полуночи, остаётся при ней.
function turns(lines, day) {
  const out = [], seen = new Set();
  let cur = null;
  for (const l of lines) {
    if (!/"type":"(user|assistant|attachment)"/.test(l) || l.includes('"type":"tool_result"')) continue;
    let o; try { o = JSON.parse(l); } catch { continue; }
    if (o.isSidechain || !o.timestamp) continue;
    const said = userText(o).replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();
    if (said && !SERVICE.test(said)) {
      const at = local(o.timestamp), key = said.slice(0, 200);
      if (at.day !== day) { cur = null; continue; }
      // длинное сообщение второй раз — копия той же записи; короткие «да» и «дальше» повторяются по-настоящему
      if (key.length > 40 ? seen.has(key) : cur && cur.key === key && !cur.steps.length) continue;
      seen.add(key);
      out.push(cur = { time: at.time, said: flat(said, 400), key, steps: [] });
    }
    if (o.type !== 'assistant' || !cur) continue;
    for (const b of Array.isArray(o.message?.content) ? o.message.content : []) {
      if (seen.has(b.id || b.text || b.thinking)) continue;
      // Пояснения между действиями Claude Code хранит и в поле thinking, вперемешку с рассуждениями модели. Рассуждения
      // идут по-английски, поэтому берём оттуда только русское; в чате на другом языке в журнале будет один обычный текст.
      if (b.type === 'thinking' && /^[^A-Za-z]*[А-Яа-яЁё]/.test(b.thinking || '')) { seen.add(b.thinking); cur.steps.push({ text: b.thinking }); }
      if (b.type === 'text' && b.text.trim()) { seen.add(b.text); cur.steps.push({ text: b.text }); }
      if (b.type === 'tool_use') { seen.add(b.id); const a = action(b); if (a) cur.steps.push({ act: flat(a, 160) }); }
    }
  }
  return out;
}

function render(t) {
  const last = t.steps.length && t.steps.at(-1).text ? t.steps.at(-1) : null;
  const L = [`### ${t.time} · ${t.said}`];
  for (const s of t.steps) if (s !== last) L.push(s.act ? `- ${s.act}` : `\n**Ход мысли:** ${flat(s.text, 700)}\n`);
  if (last) L.push(`\n**Ответ:** ${flat(last.text, 500)}`);
  return L.join('\n').replace(/\n{3,}/g, '\n\n');
}

function dayLog(day, files) {
  const parts = [];
  for (const f of files) {
    const T = turns(fs.readFileSync(f, 'utf8').split('\n'), day);
    if (T.length) parts.push({ at: T[0].time, text: `## Чат ${path.basename(f).slice(0, 8)}\n\n` + T.map(render).join('\n\n') });
  }
  parts.sort((a, b) => a.at.localeCompare(b.at));
  return parts.length ? `# Журнал ${day}\n\nПишет программа \`action-log\` после каждого ответа, руками не править.\n\n` + parts.map(p => p.text).join('\n\n') + '\n' : '';
}

module.exports = { dayLog, turns, render, local };
