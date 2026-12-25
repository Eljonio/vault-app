#!/usr/bin/env python3
"""extract.py КУДА.json [дней=30] — сообщения человека и навыки, которые Claude открыл в том же чате. Дальше: report.js"""
import glob, json, os, re, sys
import chats

days = float(sys.argv[2]) if len(sys.argv) > 2 else 30
known = {os.path.basename(os.path.dirname(p)) for p in glob.glob(os.path.join(glob.escape(chats.SKILLS), '*', 'SKILL.md'))}
messages, opened = [], {}
for path in chats.files(days):
    sid, seen = os.path.basename(path)[:-6], set()
    for o in chats.records(path, lambda l: chats.human(l) or '"tool_use"' in l and ('skills' in l or '"Skill"' in l)):
        for b in chats.blocks(o):
            i = b.get('input') or {}
            if b.get('name') == 'Skill':
                names = {str(i.get('skill'))}
            elif b.get('name') in ('Read', 'Bash'):
                names = set(re.findall(r'skills[\\/]+([\w.-]+)[\\/]', str(i.get('file_path') or i.get('command') or '')))
            else:
                continue
            for n in names & known:
                opened.setdefault(sid, {}).setdefault(n, o.get('timestamp', ''))
        t = chats.prompt(o)
        if t and t[:120] not in seen:
            seen.add(t[:120])
            messages.append({'s': sid, 't': o.get('timestamp', ''), 'm': t[:600]})
with open(sys.argv[1], 'w', encoding='utf-8') as f:
    json.dump({'msgs': messages, 'opened': opened}, f, ensure_ascii=False)
print(f'сообщений {len(messages)}, чатов {len({m["s"] for m in messages})}')
