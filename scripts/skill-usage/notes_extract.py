#!/usr/bin/env python3
"""notes_extract.py КУДА.json [дней=30] — какие заметки памяти Claude открывал и что человек писал перед этим. Дальше: notes_report.js"""
import glob, json, os, re, sys
import chats

days = float(sys.argv[2]) if len(sys.argv) > 2 else 30
folders = [os.path.join(glob.escape(chats.VAULT), d, '*.md') for d in ('project', 'feedback', 'reference', 'user')]
notes = {os.path.basename(p)[:-3] for f in folders for p in glob.glob(f)}
vault = os.path.basename(chats.VAULT)
out = []
for path in chats.files(days):
    events, seen = [], set()
    for o in chats.records(path, lambda l: chats.human(l) or '"tool_use"' in l and (vault in l or 'vault ' in l)):
        for b in chats.blocks(o):
            if b.get('name') not in ('Read', 'Bash'):
                continue
            i = b.get('input') or {}
            t = str(i.get('file_path') or i.get('command') or '')
            if b['name'] == 'Bash' and re.search(r'python3|cat >|sed -i|git ', t):  # правка заметки не значит, что её искали
                t = ' '.join(re.findall(r'vault (?:show|toc) [\w-]+', t))
            for n in re.findall(r'[A-Za-z][\w-]{5,}', t):
                if n in notes and n not in seen:
                    seen.add(n)
                    events.append(['n', o.get('timestamp', ''), n])
        t = chats.prompt(o)
        if t and ('u', t[:120]) not in seen:
            seen.add(('u', t[:120]))
            events.append(['u', o.get('timestamp', ''), t[:600]])
    if {e[0] for e in events} == {'u', 'n'}:
        out.append(events)
with open(sys.argv[1], 'w', encoding='utf-8') as f:
    json.dump(out, f, ensure_ascii=False)
print(f'чатов {len(out)}, открытых заметок {sum(e[0] == "n" for c in out for e in c)}')
