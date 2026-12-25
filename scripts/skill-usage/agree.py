#!/usr/bin/env python3
"""agree.py ДАННЫЕ.jsonl РАЗМЕТКА1.jsonl РАЗМЕТКА2.jsonl [--spor] — сошлись ли два разметчика; --spor покажет сообщения, которые решать человеку."""
import collections, json, sys
import chats


def load(path):
    with open(path, encoding='utf-8') as f:
        return {r['n']: r for r in map(json.loads, filter(str.strip, f))}


data, first, second = map(load, sys.argv[1:4])
lost = [n for n in data if n not in first or n not in second]
if lost or not data:
    sys.exit(f'размечено не всё, нет номеров: {lost[:20]}' if lost else 'в данных нет ни одного сообщения')
total = len(data)
returned = lambda r: r['тип'] == 'возврат'
name = lambda r: r.get('вид') or r['тип']
both = [n for n in data if returned(first[n]) and returned(second[n])]
one = sorted(n for n in data if returned(first[n]) != returned(second[n]))

a, b = (sum(map(returned, (r[n] for n in data))) for r in (first, second))
same = 1 - len(one) / total
chance = (a * b + (total - a) * (total - b)) / total ** 2  # столько совпало бы случайно
kappa = f'{(same - chance) / (1 - chance):.2f}' if chance < 1 else '—'
print(f'сообщений {total}; возвратов {a} и {b}; видят оба {len(both)}, только один {len(one)}; совпало {chats.share(same, 1)}, каппа {kappa}')
print(f'возвратов на 100 сообщений: от {100 * len(both) / total:.0f} (согласны оба) до {100 * (len(both) + len(one)) / total:.0f} (хотя бы один)')
kinds = collections.Counter(name(first[n]) for n in both if name(first[n]) == name(second[n]))
print(f'вид совпал у {sum(kinds.values())} из {len(both)}: ' + (', '.join(f'{k} — {v}' for k, v in kinds.most_common()) or '—'))
if '--spor' in sys.argv:
    for n in one:
        print(f"\n{n} [{name(first[n])} / {name(second[n])}] помощник: …{data[n]['помощник_перед_этим'][-110:]}\n   человек: {data[n]['человек'][:300]}")
