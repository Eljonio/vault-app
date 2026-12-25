#!/usr/bin/env python3
"""for_raters.py С ПО > ДАННЫЕ.jsonl — сообщения человека целиком и начало с концом ответа Claude перед каждым, для слепой разметки.
С и ПО — местное время: 2026-12-23T00:00. Служебные вставки пропущены, пароли и ключи скрыты. Правила: razmetka.md"""
import datetime, json, os, re, subprocess, sys
import chats

utc = lambda s: datetime.datetime.fromisoformat(s).astimezone(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%S')
start, end = utc(sys.argv[1]), utc(sys.argv[2])
flat = lambda s: re.sub(r'\s+', ' ', s).strip()
days = (datetime.datetime.now() - datetime.datetime.fromisoformat(sys.argv[1])).total_seconds() / 86400
rows, seen = [], set()
for path in chats.files(days):
    chat, before = os.path.basename(path)[:8], ''
    for o in chats.records(path, lambda l: chats.human(l) or '"type":"assistant"' in l and '"type":"text"' in l):
        if o.get('type') == 'assistant':
            before = chats.text((o.get('message') or {}).get('content')).strip() or before
            continue
        a = o.get('attachment') or {}
        origin, at, t = a.get('origin') or o.get('origin') or {}, a.get('timestamp') or o.get('timestamp') or '', chats.said(o)
        # у слов человека пометка human; в старых записях пометки нет вовсе
        if not t or origin.get('kind', 'human') != 'human' or not start <= at < end or (at[:16], t[:80]) in seen:
            continue
        seen.add((at[:16], t[:80]))
        p = flat(before)
        rows.append((at, chat, flat(t)[:4000], p if len(p) <= 700 else p[:350] + ' […] ' + p[-350:], bool(a)))
rows.sort()
# секреты прячем в самих текстах, до сборки JSON: фильтр по готовой строке может съесть кавычку
plain = '\n'.join(x for r in rows for x in r[2:4])
redact = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'bin', 'redact')
clean = subprocess.run(['node', redact], input=plain, capture_output=True, encoding='utf-8', check=True).stdout.split('\n')
assert not rows or len(clean) == 2 * len(rows), 'фильтр изменил число строк'
for i, (_, chat, _, _, during) in enumerate(rows):
    print(json.dumps({'n': i + 1, 'чат': chat, 'помощник_перед_этим': clean[2 * i + 1], 'написал_пока_шла_работа': during, 'человек': clean[2 * i]}, ensure_ascii=False))
