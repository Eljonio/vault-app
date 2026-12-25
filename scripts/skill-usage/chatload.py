#!/usr/bin/env python3
"""chatload.py [дней=7] — чем забит чат: доля команд и их вывода против разговора. Основные чаты, без субагентов."""
import collections, datetime, json, sys
import chats

days = float(sys.argv[1]) if len(sys.argv) > 1 else 7
since = (datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(days=days)).strftime('%Y-%m-%dT%H:%M')
size, times, compactions = collections.Counter(), collections.Counter(), 0
for path in chats.files(days):
    tools, seen = {}, set()
    for o in chats.records(path, lambda l: '"timestamp"' in l):
        if (o.get('timestamp') or '') < since:
            continue
        compactions += o.get('subtype') == 'compact_boundary'
        c = (o.get('message') or {}).get('content')
        if isinstance(c, str) and o.get('type') == 'user':
            size['человек и вставки'] += len(c)
        for b in chats.blocks(o):
            key = b.get('id') or b.get('tool_use_id') and 'r' + b['tool_use_id'] or b.get('text')
            if key in seen:
                continue
            seen.add(key)
            if b.get('type') == 'tool_use':
                tools[b['id']] = b['name']
                k = 'агенты' if b['name'] in ('Agent', 'SendMessage') else 'команды: сам текст'
                size[k] += len(json.dumps(b.get('input'), ensure_ascii=False))
                times[k] += 1
            elif b.get('type') == 'tool_result':
                k = 'агенты' if tools.get(b.get('tool_use_id')) in ('Agent', 'SendMessage') else 'команды: их вывод'
                size[k] += len(chats.text(b.get('content')))
                times[k] += 1
            elif b.get('type') == 'text':
                size['ответы Claude' if o.get('type') == 'assistant' else 'человек и вставки'] += len(b['text'])
total = sum(size.values())
print(f'за {days:g} дн.: {total / 1e6:.1f} млн знаков, сжатий чата {compactions}')
for k, v in size.most_common():
    print(f'{chats.share(v, total):>5}  {v:>9}  {k}' + (f' ({times[k]} раз)' if times[k] else ''))
