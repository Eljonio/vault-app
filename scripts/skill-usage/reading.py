#!/usr/bin/env python3
"""reading.py [дней=7] [КУДА.json] — как Claude читал документы, которые написал не он сам: целиком, кусками или только поиском.
С именем файла ещё и собирает его слова «прочитал», «перечитал» вместе с тем, что он перед этим открывал: видно, было ли чтение."""
import collections, json, os, re, sys
import chats

days = float(sys.argv[1]) if len(sys.argv) > 1 else 7
DOC = r'[\w./\\:~$\-А-Яа-яёЁ«»%{}*]+\.(?:md|txt|html|pdf)'
CLAIM = r"[^.!?\n]*\b(?:(?:[Пп]ро|[Пп]ере)чита(?:л|ла)|I(?:'ve| have)? (?:re-?)?read)\b[^.!?\n]*[.!?\n]"
OTHER = r'>\s*[^|&]*\.(md|txt|html)|sed -i|\b(cp|mv|rm|ls|wc|git|curl|find|stat|diff|touch|ln)\b'  # не чтение
base = lambda p: re.split(r'[\\/]', p)[-1]


def kind(p):
    if os.path.basename(chats.VAULT) in p or re.match(r'(feedback|project|reference|desk|index|user)[_/]', p):
        return 'память'
    return 'навыки' if 'skills' in p or p.endswith('SKILL.md') else 'остальное'


def how(command):  # чем читали в одной команде оболочки
    if re.search(r'^\s*(grep|rg|ugrep)\b|\| *grep', command):
        return 'поиск'
    if re.search(r'\b(head|tail)\b|cut -c|sed -n', command):
        return 'кусок'
    return 'целиком' if re.search(r'\bcat\b|vault show \S+\s*$', command) else None


docs, tails, claims = {}, collections.Counter(), []  # (чат, документ) → {'how': {…}, 'kind': …}
for path in chats.files(days):
    sid, own, recent = os.path.basename(path)[:8], set(), []

    def read(p, way, group):
        docs.setdefault((sid, base(p)), {'how': set(), 'kind': group})['how'].add(way)

    for o in chats.records(path, lambda l: '"type":"assistant"' in l or chats.human(l)):
        if chats.said(o):
            recent = []
        if o.get('type') != 'assistant':
            continue
        for b in chats.blocks(o):
            i, name = b.get('input') or {}, b.get('name')
            if b.get('type') == 'text':
                claims += [{'t': o.get('timestamp', '')[:16], 'chat': sid, 'said': s.strip()[:200], 'before': recent[-14:]} for s in re.findall(CLAIM, b['text'])]
            elif name in ('Write', 'Edit'):
                own.add(base(i.get('file_path', '')))
            elif name == 'Read':
                p, part = i.get('file_path', ''), bool(i.get('limit') or i.get('offset') or i.get('pages'))
                recent.append(f'Read {base(p)}' + (f" строки {i.get('offset', 1)}+{i.get('limit', '')}" if part else ' целиком'))
                if re.fullmatch(DOC, p):
                    read(p, 'кусок' if part else 'целиком', kind(p))
            elif name == 'Bash':
                c = i.get('command') or ''
                recent.append(re.sub(r'\s+', ' ', c)[:160])
                own.update(base(w) for w in re.findall(r"(?:>|open\(['\"])\s*([^\s'\"|&;]+\.(?:md|txt|html))", c))
                c = re.sub(r"<<'?(\w+)'?.*?\n\1\b", '', c, flags=re.S)
                for part in re.split(r'\n|;|&&', c):
                    found = re.findall(DOC, part)
                    if not found or re.search(OTHER, part):
                        continue
                    h = re.search(r'\b(head|tail)\s+-n?\s*(\d+)', part)
                    if h:
                        tails[f'{h[1]} {h[2]}'] += 1
                    if how(part):
                        for p in found[:4]:
                            read(p, how(part), kind(p))
    docs = {k: v for k, v in docs.items() if k[0] != sid or k[1] not in own}

for group in ('память', 'навыки', 'остальное', None):
    ways = [d['how'] for d in docs.values() if group in (None, d['kind'])]
    full, found = sum('целиком' in w for w in ways), sum(w == {'поиск'} for w in ways)
    print(f'{group or "всего"}: документов {len(ways)}, целиком {full} ({chats.share(full, len(ways))}), кусками {len(ways) - full - found}, только поиском {found}')
print('чаще всего:', ', '.join(f'{c} — {n}' for c, n in tails.most_common(10)) or 'head и tail не встречались')
if len(sys.argv) > 2:
    with open(sys.argv[2], 'w', encoding='utf-8') as f:
        json.dump(claims, f, ensure_ascii=False, indent=1)
    print(f'«прочитал», «перечитал»: {len(claims)}, с командами перед ними — в {sys.argv[2]}')
