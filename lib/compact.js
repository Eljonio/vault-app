// compact — сколько осталось до автосжатия чата Claude Code и что об этом сказать.
// Чат сжимается в двух случаях: дошёл до предела или пользователь молчит около часа, а чат больше 200 тыс. токенов.
// Правила — из документации Claude Code: model-config («Set the auto-compact window») и settings-reference (idleCompaction).
'use strict';
const fs = require('fs');

const RESERVE = 33e3;      // запас самого Claude Code: при окне 400 тыс. сжимает на 367, при 1 млн на 967
const AUTO_WINDOW = 400e3; // окно «auto» у моделей, у которых 1 млн по умолчанию
const IDLE_FROM = 200e3;   // с этого размера чат сжимается и в тишине
const AHEAD = 67e3;        // предупредить на 300 из 367 — это минут десять работы
const AHEAD_SHARE = 0.18;  // а на маленьком окне — за ту же долю

const num = v => (Number.isFinite(+v) && +v > 0 ? +v : 0);
const on = v => /^(1|true|yes|on)$/i.test(String(v ?? ''));
// «200000», «200k», «1M»; меньше 100 тыс. поднимается до 100 тыс., непонятное не считается
function size(v) {
  const m = String(v ?? '').trim().match(/^(\d+(?:\.\d+)?)([km]?)$/i);
  const n = m ? m[1] * ({ k: 1e3, m: 1e6 }[m[2].toLowerCase()] || 1) : 0;
  return n > 0 ? Math.max(100e3, n) : 0;
}
// 1 млн по умолчанию: Fable, Sonnet от 5, Haiku от 5.5, Opus от 4.7 и имена, которых Claude Code не знает
function millionByDefault(model) {
  const m = model.match(/(opus|sonnet|haiku)-(\d{1,2})(?:-(\d{1,2}))?(?!\d)/);
  return !m || m[2] * 100 + +(m[3] || 0) >= { opus: 407, sonnet: 500, haiku: 505 }[m[1]];
}

// null — автосжатие выключено, предупреждать не о чем
function limits({ model = '', tokens = 0, settings = {}, env = {} } = {}) {
  if (on(env.DISABLE_COMPACT) || on(env.DISABLE_AUTO_COMPACT) || settings.autoCompactEnabled === false) return null;
  const native = millionByDefault(model);
  // в записи чата у модели нет пометки [1m], она видна только там, где модель выбирали
  const asked = [env.ANTHROPIC_MODEL, settings.model].some(m => /\[1m\]/i.test(m || ''));
  const small = on(env.CLAUDE_CODE_DISABLE_1M_CONTEXT) || (!native && !asked && tokens <= 200e3);
  const context = small ? 200e3 : 1e6;

  const saved = settings.modelSettings?.[model]?.autoCompactWindow; // сюда пишет /autocompact; «auto» отменяет общий ключ
  const own = size(env.CLAUDE_CODE_AUTO_COMPACT_WINDOW) || (saved === 'auto' ? 0 : size(saved) || size(settings.autoCompactWindow));
  const share = num(env.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE), pct = share <= 100 ? share : 0;
  // продолженный чат, где уже больше 400 тыс., живёт до миллиона
  const auto = native && !pct && tokens <= AUTO_WINDOW ? AUTO_WINDOW : context;
  const window = Math.min(own || auto, context);
  const compact = Math.min(window - RESERVE, pct ? window * pct / 100 : Infinity);
  return {
    compact,
    soon: compact - Math.min(AHEAD, compact * AHEAD_SHARE),
    idle: settings.idleCompaction === false ? Infinity : Math.max(100e3, num(env.CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS) || IDLE_FROM),
  };
}

const level = (tokens, lim) => (!lim ? 0 : tokens >= lim.soon ? 2 : tokens >= lim.idle ? 1 : 0);

// размер чата по последнему ответу модели; если новее него граница сжатия — чат только что сжали, 0
function chatSize(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const end = fs.fstatSync(fd).size;
    for (let want = 256 * 1024; ; want *= 4) {
      const from = Math.max(0, end - want);
      const buf = Buffer.alloc(end - from);
      fs.readSync(fd, buf, 0, buf.length, from);
      const lines = buf.toString('utf8').split('\n');
      if (from) lines.shift(); // первая строка обрезана
      for (const l of lines.reverse()) {
        const boundary = l.includes('"subtype":"compact_boundary"');
        if (!boundary && !(l.includes('"type":"assistant"') && l.includes('"usage"'))) continue;
        let o; try { o = JSON.parse(l); } catch { continue; }
        if (o.isSidechain) continue;
        if (o.type === 'system' && boundary) return { tokens: 0, model: '' };
        const u = o.type === 'assistant' && o.message?.usage;
        const tokens = u ? num(u.input_tokens) + num(u.cache_read_input_tokens) + num(u.cache_creation_input_tokens) + num(u.output_tokens) : 0;
        if (tokens) return { tokens, model: o.message.model || '' };
      }
      if (!from || want > 64 * 1024 * 1024) return { tokens: 0, model: '' };
    }
  } finally { fs.closeSync(fd); }
}

// Claude читает это как справку, а не как приказ: команды из хуков он считает подозрительными (docs: hooks, additionalContext)
function message(lvl, tokens, lim) {
  const k = n => Math.round(n / 1000);
  const chat = `${k(tokens)} из ${k(lim.compact)} тыс. токенов`;
  const keep = 'Решения пользователя, обещания и место остановки, которых нет нигде, кроме этого чата, надёжно переживут сжатие только в памяти: их записывают до ответа.';
  if (lvl === 2) return {
    user: `Чат скоро сожмётся: ${chat}. Подробности пропадут, останется пересказ. Важное сохранит слово «запомни».`,
    claude: `Размер чата: ${chat}. На ${k(lim.compact)} тыс. Claude Code его сожмёт, обычно до этого минут десять работы. ${keep} Пользователю в ответе полезна строка о том, что уже записано.`,
  };
  return {
    user: `Чат: ${chat}. С этого размера он может сжаться сам, если молчать около часа. Важное сохранит слово «запомни».`,
    claude: `Размер чата: ${chat}. Выше ${k(lim.idle)} тыс. Claude Code может сжать чат, пока пользователь молчит около часа, и предупредить в тот момент уже нельзя. ${keep} Строку о размере пользователь видит и сам.`,
  };
}

module.exports = { limits, level, chatSize, message };
