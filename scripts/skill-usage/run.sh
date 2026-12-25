#!/bin/sh
# Замер подсказок за 30 дней: открыт ли навык, когда он подходил, и сколько нужных заметок подсказка приносит сама.
# Только чтение; на сотнях чатов занимает несколько минут.   run.sh [сколько пропущенных заметок показать]
set -e
d=$(cd "$(dirname "$0")" && pwd)
t=$(mktemp -d)
trap 'rm -rf "$t"' EXIT
echo "Навыки:"
python3 "$d/extract.py" "$t/skills.json"
node "$d/report.js" "$t/skills.json"
echo "Заметки:"
python3 "$d/notes_extract.py" "$t/notes.json"
node "$d/notes_report.js" "$t/notes.json" "${1:-0}"
