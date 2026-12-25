"""chats — общее для замеров: где лежат записи чатов Claude Code и что в них сказал сам человек. Только чтение."""
import glob, json, os, re, sys, time

for stream in (sys.stdout, sys.stderr):
    stream.reconfigure(encoding='utf-8')  # на Windows вывод в файл иначе уходит в кодировку системы

HOME = os.path.expanduser('~')
CHATS = os.environ.get('CHATS_DIR') or os.path.join(os.environ.get('CLAUDE_CONFIG_DIR') or os.path.join(HOME, '.claude'), 'projects')
SKILLS = os.environ.get('SKILLS_DIR') or os.path.join(HOME, '.claude', 'skills')
VAULT = os.environ.get('VAULT_DIR') or os.path.join(HOME, 'claude-vault')

# вставки Claude Code и пульта сессий (на двух языках), а не слова человека
SERVICE = re.compile(r'<(?!pasted_content)|This session is being|Base directory|Caveat|Tool loaded'
                     r'|\[(?:Request interrupted|ТИК АУДИТА|AUDIT TICK|Летопись пульта|Panel fact log|Пульт Claude|Claude Panel)')


def files(days):
    """основные чаты (субагенты лежат глубже), в которых за эти дни что-то писали"""
    edge = time.time() - days * 86400
    return [f for f in glob.glob(os.path.join(glob.escape(CHATS), '*', '*.jsonl')) if os.path.getmtime(f) >= edge]


def records(path, need):
    """записи чата; need(строка) отсеивает лишнее до разбора: чаты большие, разбирать всё подряд долго"""
    with open(path, encoding='utf-8', errors='replace') as f:
        for line in f:
            if not need(line):
                continue
            try:
                o = json.loads(line)
            except ValueError:
                continue
            if not (o.get('isSidechain') or o.get('isMeta') or o.get('isCompactSummary')):
                yield o


def human(line):
    return '"queued_command"' in line or '"type":"user"' in line and '"type":"tool_result"' not in line


def blocks(o):
    c = (o.get('message') or {}).get('content')
    return [b for b in c if isinstance(b, dict)] if isinstance(c, list) else []


def text(c):
    return c if isinstance(c, str) else '\n'.join(b.get('text', '') for b in c or [] if isinstance(b, dict) and b.get('type') == 'text')


def said(o):
    """слова человека; '' — ответ модели, вывод команды или служебная вставка"""
    a = o.get('attachment') or {}
    if a.get('type') == 'queued_command':  # написал, пока шла работа
        t = text(a.get('prompt'))
    elif o.get('type') == 'user':
        t = text((o.get('message') or {}).get('content'))
    else:
        return ''
    t = re.sub(r'<system-reminder>.*?</system-reminder>', '', t, flags=re.S).strip()
    return '' if SERVICE.match(t) else t


def prompt(o):
    """слова, на которые срабатывает подсказка: /команды и !команды она пропускает"""
    t = said(o)
    return '' if t.startswith(('/', '!')) else t


def share(part, whole):
    return f'{100 * part / whole:.0f} %' if whole else '—'
