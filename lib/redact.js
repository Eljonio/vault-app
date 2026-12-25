// redact — вычистка учётных данных из текста, который уходит наружу (vault-recall → хук → контекст каждой сессии,
// MEMORY.next.md). Сами заметки не трогаем: секреты в заметках правит только их владелец.
'use strict';

const HIDE = '[скрыто]';
// готовые форматы ключей и токенов (то же, что отвергает `vault fact set`)
const TOKEN_RES = [
  /EAA[A-Za-z0-9]{24,}/g,
  /sk-(?:ant-)?[A-Za-z0-9_-]{20,}/g,
  /gh[pousr]_[A-Za-z0-9]{20,}/g,
  /xox[abpr]-[A-Za-z0-9-]{10,}/g,
  /AKIA[0-9A-Z]{16}/g,
  /\b\d{8,10}:[A-Za-z0-9_-]{30,}\b/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
];
// «каша» ≥ 32 символов: верхний + нижний регистр + цифры (git-хэши — только hex в нижнем, не ловятся)
const MUSH_RE = /[A-Za-z0-9_+/=.-]{32,}/g;
const isMush = w => /[A-Z]/.test(w) && /[a-z]/.test(w) && /\d/.test(w) && !w.includes('://');

// адрес и команда, где пароль стоит без слова «пароль»: scheme://user:pass@host, user:pass@1.2.3.4, echo 'x' | sudo -S, sshpass -p x
const PLACE_RES = [
  [/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s:/@]+:[^\s@/]+@/gi, `$1${HIDE}@`],
  [/(^|[\s"'\x60=])[\w.+-]+:[^\s:/@]+@(?=\d{1,3}(?:\.\d{1,3}){3}\b)/gm, `$1${HIDE}@`],
  [/(\becho\s+)(["']?)[^\s"'|]+\2(?=\s*\|\s*sudo\s+-S)/g, `$1${HIDE}`],
  [/(\bsshpass\s+-p\s*)\S+/g, `$1${HIDE}`],
];
// переменная окружения: DB_PASSWORD=x, export WA_TOKEN='x' ($ССЫЛКА на другую переменную — не секрет)
const ENV_RE = /\b((?:[A-Z0-9]+_)*(?:PASSWORD|PASSWD|PASS|SECRET|TOKEN|KEY|PIN)(?:_[A-Z0-9]+)*\s*=\s*["'\x60]?)([^\s"'\x60$<]{3,})/g;

// сильные слова: после них значение скрываем всегда (кроме обычного русского слова: «пароль от кабинета», «логин и …»)
const PASS = 'пароль|пароля|паролем|пароли|password|passwd|pwd|pin-код|пин-код|pin|пин';
const LOGIN = 'логин|логина|логином|login|username';
const STRONG = `${PASS}|pass|${LOGIN}`;
// слабые: «код», «ключ», «токен» — скрываем, только если значение похоже на секрет (есть цифры/латиница) или стоит «:»/«=»
const WEAK = 'код|кода|code|ключ|key|токен|token|secret|секрет';
// значение: телефон целиком («+1 555 010 00 00») или одно «слово» до пробела/запятой
const VAL = String.raw`(\+?\d[\d\s()-]{5,}\d|[^\s,;()«»"'<>\]\[|][^\s,;()«»"'<>\]\[]*)`;
// между словом и значением бывает разметка: «**Пароль:** x», «`x`», {"password": "x"}, ячейка таблицы «| Пароль | x |»
const MD = String.raw`(?:[^\S\n]|[*_|"'«»\x60]){0,60}`;
const SEP = String.raw`(${MD}(?:[:=]\s*|—|–|-)?${MD})`; // на следующую строку — только после «:»
const END = String.raw`(?![\p{L}\d_])`; // слово целиком: user_alice, passport, ключевой — не наши
const STRONG_RE = new RegExp(String.raw`(^|[^\p{L}\d_])(${STRONG})${END}${SEP}(?!/?\s*(?:${STRONG})${END})${VAL}`, 'giu');
// «логин/пароль: x / y»
const PAIR_RE = new RegExp(String.raw`(^|[^\p{L}\d_])((?:${LOGIN})\s*(?:/|,|и|and|&|\+)\s*(?:${PASS})${END}${SEP})([^\s,;|]+)(?:([\s,/|;]+)([^\s,;|]+))?`, 'giu');
// «пароль от кабинета: x», «пароль Wi-Fi — x»: между словом и значением до пяти слов
const FAR_RE = new RegExp(String.raw`(^|[^\p{L}\d_])((?:${PASS})${END}(?:[\s*_\x60«»"'(]+[\p{L}\d.@/+-]+[»"')*_\x60]*){1,5}${MD}(?:[:=]|—|–)${MD})([^\s,;()«»"'<>\]\[]+)`, 'giu');
const HEAD_RE = new RegExp(String.raw`^(?:${PASS}|${LOGIN})${END}`, 'iu');
const WEAK_RE = new RegExp(String.raw`(^|(?<!claude)[^\p{L}\d_])(${WEAK})${END}${SEP}${VAL}`, 'giu');
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const PASSWORD_WORD = /пароль|пароля|паролем|password|passwd|\bpwd\b/i;

const tail = v => /[*_|\x60]+$/.exec(v)?.[0] ?? '';                    // закрывающая разметка: «x**», «x`» — не часть значения
const isUrl = v => /^(?:https?:\/\/[^@]*$|[~.]?\/)/.test(v);              // адрес страницы или путь к файлу
const empty = v => !/[\p{L}\d]/u.test(v);                               // одна разметка или знаки: «`passwd`;»
const plainWord = v => /^[а-яё]+$/u.test(v) && v.length <= 14;   // обычное слово текста, не значение
const envName = v => /^[A-Z][A-Z0-9_]{2,}[`'"]?$/.test(v);              // имя переменной (META_WA_TOKEN) — не секрет
const looksValue = v => /\d/.test(v) || /[A-Za-z]/.test(v) && /[^A-Za-z]/.test(v) || /[!@#$%^&*?]/.test(v);

// таблица: пароль стоит ниже заголовка, рядом с ним слова «пароль» нет — прячем столбцы «Пароль», «Логин», «PIN» целиком
function tables(text) {
  let cols = null;
  return String(text ?? '').split('\n').map(line => {
    if (!/^\s*\|.*\|/.test(line)) { cols = null; return line; }
    const cells = line.split('|');
    if (!cols) { cols = cells.map((c, i) => (HEAD_RE.test(c.replace(/[*_\x60\s]+/g, ' ').trim()) ? i : 0)).filter(Boolean); return line; }
    if (!cols.length || /^[\s|:-]+$/.test(line)) return line;
    for (const i of cols) if (cells[i]?.trim()) cells[i] = ` ${HIDE} `;
    return cells.join('|');
  }).join('\n');
}

function redact(text) {
  let s = String(text ?? '');
  if (!s) return s;
  for (const re of TOKEN_RES) s = s.replace(re, HIDE);
  s = tables(s);
  for (const [re, to] of PLACE_RES) s = s.replace(re, to);
  s = s.replace(ENV_RE, `$1${HIDE}`);
  s = s.replace(MUSH_RE, w => (isMush(w) ? HIDE : w));
  s = s.replace(PAIR_RE, (m, pre, head, sep, a, gap, b) => {
    if (/^[а-яё]+$/iu.test(a) || a.startsWith(HIDE) || !(/[:=—–]/.test(head) || b && looksValue(b))) return m;
    const two = b && !a.includes('/') && !/^[а-яё]+$/iu.test(b);
    return `${pre}${head}${HIDE}${tail(a)}${gap ?? ''}${two ? HIDE + tail(b) : b ?? ''}`;
  });
  s = s.replace(FAR_RE, (m, pre, head, val) => {
    const latin = /^[а-яё]/iu.test(head) && /^[A-Za-z]{4,}/.test(val);
    if (val.startsWith('[скрыто') || isUrl(val) || val.length < 4 || !(looksValue(val) || latin)) return m;
    return `${pre}${head}${HIDE}${tail(val)}`;
  });
  s = s.replace(STRONG_RE, (m, pre, kw, sep, val) => {
    if (val.startsWith('[скрыто') || empty(val)) return m;
    const hasColon = /[:=]/.test(sep);
    if (!hasColon && (plainWord(val) || val.endsWith(':'))) return m; // «пароль Wi-Fi:» — это подпись, значение дальше
    return `${pre}${kw}${sep}${HIDE}${tail(val)}`;
  });
  s = s.replace(WEAK_RE, (m, pre, kw, sep, val) => {
    if (val.startsWith('[скрыто') || empty(val) || envName(val) || !/[:=]/.test(sep) && isUrl(val)) return m;
    const hasColon = /[:=]/.test(sep);
    if ((hasColon && !plainWord(val)) || (looksValue(val) && val.length >= 4)) return `${pre}${kw}${sep}${HIDE}${tail(val)}`;
    return m;
  });
  // почты рядом со словом «пароль» (в том же тексте) — скрыть все
  if (PASSWORD_WORD.test(s)) s = s.replace(EMAIL_RE, HIDE);
  return s;
}
// есть ли в тексте слово «пароль/password» — тогда описание заметки не показываем вовсе
function mentionsPassword(text) { return PASSWORD_WORD.test(String(text ?? '')); }
// для `fact set`: явные учётные данные (сильное слово + значение) в факт не кладём
function hasCredential(text) {
  const s = String(text ?? '');
  STRONG_RE.lastIndex = 0;
  let m;
  while ((m = STRONG_RE.exec(s))) { if (/[:=]/.test(m[3]) || !plainWord(m[4])) return true; }
  return false;
}

module.exports = { redact, tables, mentionsPassword, hasCredential, HIDE, TOKEN_RES, isMush };
