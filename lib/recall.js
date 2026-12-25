// recall — по фразе пользователя находит 3–5 самых нужных фактов и заметок. Без сети и без LLM, < 150 мс.
// Слова → стеммы (грубо, по окончаниям) → понятия из словаря синонимов (facts/synonyms.md) → очки по полям.
'use strict';
const fs = require('fs');
const path = require('path');
const facts = require('./facts');
const { redact, mentionsPassword } = require('./redact');

// ---------- текст ----------
const STOP = new Set(`ну шо што что че чё чо по мы же а и в во на с со к ко у о об обо за из от до как там тут это этот эта эти вот да нет не ни ли бы
ты я он она оно они вы мне меня мной тебе тебя нам нас вам вас его ее её их им так уже еще ещё все всё всех всем давай го есть был была было были
можно надо нужно какой какая какие каким где когда кто чем зачем почему или то тоже только просто щас сейчас ок окей плиз пж ага угу слушай
смотри короче типа вообще значит ж ведь вроде сам сама сами там че-как чего чему ему ей кстати ваще блин хоть пусть ну-ка мол
the a an is are of to for and or we did do does what how about with on in it this that be pls
этого этом этой этому эту этих этими моего моей моем моём моему мою моих мой моя мое моё мои твой твоего твоей твою твои свой своего своей свою свои
наш нашего нашей нашу наши нашим такой такого такая такую такие который которые которая которую которых потом сразу снова опять
удали удалить убери убрать сделай сделать делай посмотри посмотреть глянь глянуть проверь проверить покажи показать скажи сказать расскажи
напиши написать запусти запустить открой открыть добавь добавить поправь поправить исправь исправить почини починить найди найти
пожалуйста спасибо привет дарова дароу здравствуй здарова норм нормально хорошо ладно понял поняла`.split(/\s+/));
function norm(s) {
  return String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/[^a-z0-9а-яәғқңөұүһі]+/g, ' ').trim();
}
const RU_END = ['ями', 'ами', 'ого', 'его', 'ому', 'ему', 'ыми', 'ими', 'иях', 'ией', 'ах', 'ях', 'ия', 'ие', 'ий', 'ый', 'ой', 'ей', 'ая', 'яя',
  'ое', 'ее', 'ые', 'ом', 'ем', 'ам', 'ям', 'ов', 'ев', 'ую', 'юю', 'ью', 'ья', 'ье', 'ьи', 'а', 'я', 'о', 'е', 'ы', 'и', 'у', 'ю', 'ь', 'й'];
function stem(t) {
  if (/^[a-z]+$/.test(t)) return t.length > 4 && t.endsWith('s') && !t.endsWith('ss') ? t.slice(0, -1) : t;
  if (/^[а-яәғқңөұүһі]+$/.test(t)) for (const e of RU_END) if (t.length - e.length >= 3 && t.endsWith(e)) return t.slice(0, -e.length);
  return t;
}
const tokens = s => norm(s).split(' ').filter(Boolean);
const stems = s => tokens(s).map(stem);
// похожесть двух стеммов: 1 — то же, 0.8 — один начало другого, 0.6 — общий корень (≥4 букв), 0 — нет
function sim(a, b) {
  if (a === b) return 1;
  const m = Math.min(a.length, b.length);
  if (m < 4) return 0;
  if (a.startsWith(b) || b.startsWith(a)) return 0.8;
  let c = 0; while (c < m && a[c] === b[c]) c++;
  return c >= 5 && c >= m - 1 ? 0.6 : 0; // беглые гласные («станок/станка») — через словарь, не через похожесть
}
// для подсказки строже: «прод» — не «продавать»; окончание длиннее двух букв — уже другое слово
function kin(a, b) {
  const m = Math.min(a.length, b.length);
  return Math.abs(a.length - b.length) > (m >= 5 ? 2 : 1) ? 0 : sim(a, b);
}
// 1 — слово редкое в речи пользователя, 0 — звучит постоянно («работает», «браузер») и о теме не говорит.
// Частоты собирает scripts/chat-freq.js из своих чатов; нет файла — все слова равны.
const FREQ_FILE = () => process.env.VAULT_CHAT_FREQ || path.join(__dirname, 'chat-freq.json');
let CHAT = { n: 1, df: {} };
try { const c = JSON.parse(fs.readFileSync(FREQ_FILE(), 'utf8')); if (c.n > 0 && c.df) CHAT = c; } catch {}
const RARE = 0.0008, COMMON = 0.015; // доля реплик, где слово есть: 1 на 1250 и 1 на 67
function rarity(s) {
  const p = (CHAT.df[s] || 0) / CHAT.n;
  return p <= RARE ? 1 : p >= COMMON ? 0 : 1 - Math.log(p / RARE) / Math.log(COMMON / RARE);
}
// обёртка вставок, адреса, пути и хеши — не слова пользователя; от адреса оставляем имя сайта, от пути — имя файла
const clean = t => String(t || '').replace(/<\/?pasted_content[^>]*>|\[(?:Image|Pasted text) #\d+[^\]]*\]/g, ' ')
  .replace(/https?:\/\/(?:www\.)?([\w-]+)\S*/g, ' $1 ')
  .replace(/(?:~|\/|\b[A-Za-z]:\\)[\w.\\/-]{8,}/g, m => ' ' + m.split(/[\\/]/).filter(Boolean).pop() + ' ')
  .replace(/\b[0-9a-f]{7,}\b/g, ' ');

// ---------- словарь синонимов ----------
// строка: «- канон, вариант, вариант? → цель, цель»  (цели — id фактов или имена заметок, необязательно)
// «?» после варианта — слово многозначное («бот?», «команда?»): одно оно тему не доказывает, только добавляет очки
function parseSynonyms(text) {
  const groups = [];
  for (const raw of String(text || '').split('\n')) {
    const line = raw.replace(/^\s*[-*]\s+/, '').trim();
    if (!line || raw.trim().startsWith('#') || !/^\s*[-*]\s+/.test(raw)) continue;
    const [left, right = ''] = line.split(/\s*(?:→|=>|->)\s*/);
    const variants = left.split(/\s*,\s*/).map(v => v.replace(/`/g, '').trim()).filter(Boolean);
    if (!variants.length) continue;
    const weak = new Map(); // вариант → многозначный ли; точный вариант с теми же стеммами сильнее
    for (const v of variants) { const k = stems(v).join(' '); if (k) weak.set(k, v.endsWith('?') && (weak.get(k) ?? true)); }
    const seqs = [...weak.keys()].map(s => s.split(' '));
    const targets = right.split(/\s*,\s*/).map(t => t.replace(/[`\[\]]/g, '').trim()).filter(Boolean);
    groups.push({ canon: variants[0].replace(/\?$/, ''), seqs, weak: [...weak.values()], targets });
  }
  return groups;
}

// ---------- документы: факты + заметки ----------
const NOTE_DIRS = ['project', 'reference', 'feedback', 'user'];
const SKIP_NOTE = /^(MEMORY|FACTS|journal_|synonyms|memory-pins)/;
function readHead(file, n = 3072) {
  const fd = fs.openSync(file, 'r');
  try { const b = Buffer.alloc(n); const k = fs.readSync(fd, b, 0, n, 0); return b.subarray(0, k).toString('utf8'); } finally { fs.closeSync(fd); }
}
function noteMeta(file) {
  let head = readHead(file);
  if (head.startsWith('---') && !/\n---\s*\n/.test(head.slice(3))) head = readHead(file, 12288);
  const m = head.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  const fm = m ? m[1] : '';
  const desc = (fm.match(/^description:\s*(.*)$/m) || [])[1] || '';
  return desc.replace(/^["']|["']$/g, '');
}
// о чём заметка на самом деле: редкие в речи слова, которые в тексте повторяются ≥ 3 раз. Только русские и казахские
// основы: латиница в заметках — это часто логины и пароли, в кэш им нельзя.
const KEYS = 30;
function keyStems(text) {
  const tf = new Map();
  for (const s of stems(redact(text.replace(/^---[\s\S]*?\n---/, '').replace(/https?:\S+|`[^`\n]*`/g, ' '))))
    if (s.length >= 3 && /^[а-яәғқңөұүһі]+$/.test(s) && !STOP.has(s)) tf.set(s, (tf.get(s) || 0) + 1);
  return [...tf].filter(([s, c]) => c >= 3 && rarity(s) > 0).sort((a, b) => b[1] * rarity(b[0]) - a[1] * rarity(a[0])).slice(0, KEYS).map(([s]) => s);
}
// соседи заметки по графу: на кого она ссылается, чаще упомянутые первыми. Служебные заметки нужны всегда, их держит
// MEMORY.md, поэтому в соседи не берём. Свои добавить: VAULT_EVERYDAY=имя,имя
const EVERYDAY = new Set(['project_open_tasks', 'project_test_checklist', 'journal_sessions', 'journal_auto',
  ...String(process.env.VAULT_EVERYDAY || '').split(',').map(s => s.trim()).filter(Boolean)]);
function topLinks(text, self) {
  const c = new Map();
  for (const m of text.matchAll(/\[\[([\w-]+)/g)) if (m[1] !== self) c.set(m[1], Math.min(3, (c.get(m[1]) || 0) + 1));
  return [...c].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([id]) => id);
}
// заметки: описания из frontmatter + готовые стеммы полей. Кэш в $XDG_RUNTIME_DIR, у каждой заметки свой mtime:
// перечитываем только изменённые. Частоты слов влияют на отбор слов из текста, поэтому их версия тоже в ключе.
const CACHE_V = 'v4 ' + CHAT.n; // v4: кэш по файлам, слова из текста и ссылки; описания уже вычищены (redact), с флагом hide
function loadNotes(vaultDir) {
  const files = [];
  for (const d of NOTE_DIRS) {
    let ents; try { ents = fs.readdirSync(path.join(vaultDir, d)); } catch { continue; }
    for (const e of ents) {
      if (!e.endsWith('.md') || SKIP_NOTE.test(e)) continue;
      const p = path.join(vaultDir, d, e);
      let st; try { st = fs.statSync(p); } catch { continue; }
      files.push({ d, e, p, m: st.mtimeMs });
    }
  }
  const cacheFile = path.join(process.env.XDG_RUNTIME_DIR || require('os').tmpdir(),
    'vault-recall-' + require('crypto').createHash('md5').update(path.resolve(vaultDir)).digest('hex').slice(0, 10) + '.json');
  let old = {};
  try { const c = JSON.parse(fs.readFileSync(cacheFile, 'utf8')); if (c.v === CACHE_V) old = c.notes; } catch {}
  const now = {}, out = [];
  let fresh = 0;
  for (const f of files) {
    const key = f.d + '/' + f.e;
    let c = old[key];
    if (!c || c.m !== f.m) {
      let raw = '', text = '';
      try { raw = noteMeta(f.p); text = fs.readFileSync(f.p, 'utf8'); } catch { continue; }
      // учётные данные из описаний не попадают ни в вывод, ни в кэш; с «паролем» описание не показываем вовсе
      const doc = { kind: 'note', id: f.e.slice(0, -3), folder: f.d, desc: redact(raw), hide: mentionsPassword(raw) };
      doc.links = topLinks(text, doc.id);
      doc.fstems = [...docFields(doc).map(([t, w]) => [stems(t), w]), [keyStems(text), 0.7]];
      c = { m: f.m, doc }; fresh++;
    }
    now[key] = c; out.push(c.doc);
  }
  if (fresh || Object.keys(old).length !== out.length) {
    try { const tmp = cacheFile + '.' + process.pid; fs.writeFileSync(tmp, JSON.stringify({ v: CACHE_V, notes: now }), { mode: 0o600 }); fs.renameSync(tmp, cacheFile); } catch {}
  }
  return out;
}
// поля с весами: имя/название/теги весят больше текста
function docFields(doc) {
  if (doc.kind === 'fact') {
    const f = doc.fact;
    return [[f.id.replace(/_/g, ' '), 3], [f.title, 3], [(f.tags || []).join(' , '), 3], [f.status, 1], [f.value, 1],
      [(f.notes || []).join(' ').replace(/_/g, ' '), 1], [f.src, 0.5]];
  }
  return [[doc.id.replace(/_/g, ' '), 3], [doc.desc, 1]];
}

function buildIndex(vaultDir) {
  const P = facts.paths(vaultDir);
  let groups = [];
  try { groups = parseSynonyms(fs.readFileSync(P.synonyms, 'utf8')); } catch {}
  const docs = [];
  for (const f of facts.all({ dir: vaultDir })) docs.push({ kind: 'fact', id: f.id, fact: f });
  for (const n of loadNotes(vaultDir)) docs.push(n);
  return indexDocs(docs, groups);
}
// обратный индекс: стемм → [docIdx, вес]; и по первым 4 буквам — для нечёткого
function indexDocs(docs, groups) {
  const inv = new Map(), pre = new Map();
  docs.forEach((d, di) => {
    for (const [st, w] of d.fstems || docFields(d).map(([t, w2]) => [stems(t), w2])) {
      for (const s of st) {
        let row = inv.get(s);
        if (!row) { row = new Map(); inv.set(s, row); if (s.length >= 4) { const k = s.slice(0, 4); (pre.get(k) || pre.set(k, new Set()).get(k)).add(s); } }
        if ((row.get(di) || 0) < w) row.set(di, w);
      }
    }
  });
  const byId = new Map(docs.map((d, i) => [d.id, i]));
  return { docs, inv, pre, groups, byId };
}

// стемм запроса → Map(docIdx → лучший вес·похожесть)
function termHits(ix, s, minSim = 0.6) {
  const hits = new Map();
  const add = (row, k) => { for (const [di, w] of row) { const v = w * k; if ((hits.get(di) || 0) < v) hits.set(di, v); } };
  const exact = ix.inv.get(s); if (exact) add(exact, 1);
  if (s.length >= 4) for (const cand of ix.pre.get(s.slice(0, 4)) || []) {
    if (cand === s) continue;
    const k = kin(s, cand); if (k >= minSim) add(ix.inv.get(cand), k);
  }
  return hits;
}
// последовательность стеммов (вариант синонима) в документах: все слова должны найтись → min по словам
function seqHits(ix, seq) {
  let acc = null;
  for (const s of seq) {
    const h = termHits(ix, s, seq.length > 1 ? 0.8 : 0.6);
    if (!acc) { acc = h; continue; }
    const next = new Map();
    for (const [di, v] of acc) if (h.has(di)) next.set(di, Math.min(v, h.get(di)));
    acc = next;
    if (!acc.size) break;
  }
  return acc || new Map();
}
// есть ли вариант (последовательность) в запросе подряд; возвращает позиции
function findSeq(qs, seq) {
  for (let i = 0; i + seq.length <= qs.length; i++) {
    let ok = true;
    for (let j = 0; j < seq.length; j++) {
      const a = qs[i + j], b = seq[j];
      if (!(a === b || (a.length >= b.length - 1 && kin(a, b) >= 0.8))) { ok = false; break; }
    }
    if (ok) return [i, i + seq.length];
  }
  return null;
}

function recall(query, opts = {}) {
  const vaultDir = opts.dir || facts.vaultDir();
  const ix = opts.index || buildIndex(vaultDir);
  query = clean(query);
  const qs = stems(query), raws = tokens(query);
  const used = new Array(qs.length).fill(false);
  const units = []; // {label, seqs, targets, weak, rare}
  for (const g of ix.groups) {
    let hit = false, weak = true;
    g.seqs.forEach((seq, k) => {
      const r = findSeq(qs, seq);
      if (!r) return;
      hit = true; weak = weak && g.weak[k];
      for (let i = r[0]; i < r[1]; i++) used[i] = true;
    });
    if (hit) units.push({ label: g.canon + (weak ? '?' : ''), seqs: g.seqs, targets: g.targets, weak, rare: 1 });
  }
  const seen = new Set();
  qs.forEach((s, i) => {
    const raw = raws[i];
    if (used[i] || seen.has(s) || STOP.has(raw) || STOP.has(s) || (s.length < 2 && !/\d/.test(s))) return;
    seen.add(s);
    units.push({ label: raw, seqs: [[s]], targets: [], rare: rarity(s) });
  });
  if (!units.length) return { units: [], items: [], near: [] };
  const N = ix.docs.length;
  const score = new Map(); // чем больше, тем выше в списке
  const proof = new Map(); // улики, что тема та самая: редкое слово в имени или названии = 1, в тексте факта — 0.4
  const why = new Map();
  const bump = (di, v, pr, u) => {
    score.set(di, (score.get(di) || 0) + v); proof.set(di, (proof.get(di) || 0) + pr);
    if (!why.has(di)) why.set(di, new Set()); why.get(di).add(u.label);
  };
  for (const u of units) {
    const best = new Map();
    for (const seq of u.seqs) for (const [di, v] of seqHits(ix, seq)) if ((best.get(di) || 0) < v) best.set(di, v);
    const idf = Math.log(1 + N / (1 + best.size));
    const rare = Math.max(0, Math.min(1, (idf / Math.log(1 + N / 2) - 0.21) / 0.42)) * u.rare; // редкое и в памяти, и в речи
    for (const [di, v] of best) {
      const named = v >= 1.8;
      const pr = named ? (u.targets.length ? Math.max(rare, 0.7) : rare) : rare * (ix.docs[di].kind === 'note' ? 0.8 : 0.4);
      bump(di, v * idf * u.rare, u.weak ? 0.3 * pr : pr, u);
    }
    for (const t of u.targets) {
      const di = ix.byId.get(t);
      if (di !== undefined) bump(di, u.weak ? 3 : 6, u.weak ? 0.3 : 1, u);
    }
  }
  // стол/заметка, на которую ссылается найденный факт, поднимается: «джира ключ» → jira_key → desk_tracker
  // Раньше очки всех фактов складывались — стол с 14 фактами перевешивал всё по любому слову.
  // Теперь: 0.3 от лучшего факта + 0.05 от трёх следующих, и только от фактов, которые сами прошли порог.
  const min = opts.min ?? 2.5, minProof = opts.minProof ?? 0.7;
  const pass = di => score.get(di) >= min && (proof.get(di) || 0) >= minProof;
  const hub = new Map(); // noteIdx → [{sc, id}]
  for (const [di, sc] of [...score.entries()]) {
    const d = ix.docs[di];
    if (d.kind !== 'fact' || !pass(di)) continue;
    for (const n of d.fact.notes || []) {
      const ni = ix.byId.get(n);
      if (ni !== undefined && ix.docs[ni].kind === 'note') (hub.get(ni) || hub.set(ni, []).get(ni)).push({ sc, id: d.id });
    }
  }
  for (const [ni, arr] of hub) {
    arr.sort((a, b) => b.sc - a.sc);
    const bonus = 0.3 * arr[0].sc + 0.05 * arr.slice(1, 4).reduce((a, x) => a + x.sc, 0);
    score.set(ni, (score.get(ni) || 0) + bonus);
    if (!why.has(ni)) why.set(ni, new Set());
    for (const x of arr) why.get(ni).add('← ' + x.id);
  }
  const ranked = [...score.entries()].filter(([di]) => pass(di)).map(([di, s]) => ({ doc: ix.docs[di], score: s, proof: proof.get(di), why: [...why.get(di)] }))
    .sort((a, b) => b.score - a.score
      || (a.doc.kind === 'fact' ? 0 : 1) - (b.doc.kind === 'fact' ? 0 : 1)
      || (a.doc.kind === 'fact' ? (facts.STATES[a.doc.fact.state]?.order ?? 9) - (facts.STATES[b.doc.fact.state]?.order ?? 9) : 0));
  // не больше 2 заметок, всего ≤ 4; факт заметно слабее лучшего факта (заметка — лучшей заметки) уже шум
  const maxItems = opts.max || 4;
  const items = [], best = {};
  let nf = 0, nn = 0;
  for (const r of ranked) {
    if (items.length >= maxItems) break;
    best[r.doc.kind] ??= r.score;
    if (r.score < 0.6 * best[r.doc.kind] || (r.doc.kind === 'fact' ? nf >= 4 : nn >= 2)) continue;
    items.push(r); r.doc.kind === 'fact' ? nf++ : nn++;
  }
  // по две первые заметки (у факта — его стол) добавляем пятерых соседей по ссылкам: нужная заметка часто лежит рядом
  const shown = new Set(items.map(r => r.doc.id)), near = new Set();
  const roots = [...new Set(items.map(r => (r.doc.kind === 'fact' ? (r.doc.fact.notes || [])[0] : r.doc.id)).filter(Boolean))].slice(0, 2);
  for (const id of roots) {
    const known = (ix.docs[ix.byId.get(id)]?.links || []).filter(n => ix.byId.has(n) && !EVERYDAY.has(n));
    for (const n of known.slice(0, 5)) if (!shown.has(n)) near.add(n);
  }
  return { units: units.map(u => u.label), items, near: [...near] };
}

// ---------- вывод ≤ 1 КБ ----------
const B = s => Buffer.byteLength(s, 'utf8');
const cutc = (t, n) => (t.length > n ? t.slice(0, Math.max(0, n - 1)) + '…' : t);
// строка факта под бюджет байт: сначала выкидываем подробности, потом укорачиваем название и источник
function factLine(f, budget) {
  const mk = (title, src, value) => {
    const meta = [facts.sinceText(f.since), f.src ? 'src ' + cutc(f.src, src) : '', f.stale ? `не сверялось ${f.age} дн` : ''].filter(Boolean).join('; ');
    return `${f.icon} ${f.id}${title ? ' «' + cutc(f.title || '', title) + '»' : ''} — ${f.status || ''}${value ? ': ' + value : ''}${meta ? ` (${meta})` : ''}${(f.notes || []).length ? ' → ' + f.notes[0] : ''}`;
  };
  for (const [t, sr] of [[60, 40], [40, 30], [28, 24], [0, 24], [0, 14]]) {
    const base = mk(t, sr, '');
    if (B(base) > budget) continue;
    const room = budget - B(base) - 3;
    return f.value && room > 30 ? mk(t, sr, cutBytes(f.value, room)) : base;
  }
  return cutBytes(mk(0, 14, ''), budget);
}
function format(res, opts = {}) {
  const limit = opts.bytes || 1000;
  if (!res.items.length) return '';
  const head = 'память (vault-recall), сверь перед ответом:';
  const tail = 'подробно: vault fact get <id> · vault show <заметка>';
  const near = res.near || [];
  const nearLine = names => '🔗 рядом: ' + names.join(' · ');
  const keep = near.length ? Math.min(B(nearLine(near)), 220) + 1 : 0; // место соседям держим заранее, но не больше 220 байт
  const budgetEach = Math.floor((limit - B(head) - B(tail) - keep - 2) / res.items.length) - 1;
  const lines = [head];
  for (const r of res.items) {
    if (r.doc.kind === 'fact') {
      const f = r.doc.fact;
      lines.push(factLine({ ...f, title: redact(f.title), status: redact(f.status), value: redact(f.value), src: redact(f.src) }, budgetEach));
    } else if (r.doc.hide || mentionsPassword(r.doc.desc)) {
      lines.push(`📄 ${r.doc.id} (описание скрыто: там учётные данные)`);
    } else {
      lines.push(cutBytes(`📄 ${r.doc.id} — ${redact(r.doc.desc).replace(/\s+/g, ' ')}`, Math.min(budgetEach, 230)));
    }
  }
  // соседей — сколько влезет в остаток
  const room = limit - B(lines.join('\n')) - B(tail) - 2;
  let names = near;
  while (names.length && B(nearLine(names)) > room) names = names.slice(0, -1);
  if (names.length) lines.push(nearLine(names));
  lines.push(tail);
  return lines.join('\n');
}
function cutBytes(s, n) {
  if (Buffer.byteLength(s, 'utf8') <= n) return s;
  let out = '';
  for (const ch of s) { if (Buffer.byteLength(out + ch + '…', 'utf8') > n) break; out += ch; }
  return out + '…';
}

module.exports = { recall, format, buildIndex, indexDocs, readHead, parseSynonyms, stems, stem, norm, sim, rarity, tokens, STOP, FREQ_FILE };
