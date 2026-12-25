# Is the memory actually used?

Read-only measurements over your own Claude Code chats (`~/.claude/projects`, main chats without subagents). Nothing
leaves the computer; files are written only where you name them. Needs Python 3.9+ and Node; output is in Russian.

| Question | Command |
|---|---|
| Was the right skill opened, and how many of the notes Claude needed does the prompt hook bring by itself (30 days)? | `./run.sh` |
| Which hints miss? 30 example prompts with the skill they led to | `python3 extract.py /tmp/m.json`, then `node report.js /tmp/m.json 30` |
| Which notes does the hook never bring? The 20 most frequent, each with the last prompt before it | `./run.sh 20` |
| Were documents read whole, in parts or only searched (7 days)? | `python3 reading.py 7` |
| Claude says "I read it": what did it open before that? | `python3 reading.py 7 /tmp/said.json` |
| What fills the chat: commands and their output, or the conversation? | `python3 chatload.py 7` |

On Windows, or to keep the data, run the two halves of `run.sh` by hand: `extract.py` and `report.js`,
`notes_extract.py` and `notes_report.js`.

How to use the numbers: write down today's number, change one thing (a word in `facts/skill_words.md` or
`facts/synonyms.md`), run it again, and undo the change if it didn't help. `run.sh` counts the last 10 days separately:
tune the dictionaries on the older days, judge by the recent ones.

## How often does the work come back?

Counts the messages where you corrected, rejected or repeated something. Two people or two models mark the same
messages without seeing each other's marks.

1. `python3 for_raters.py 2026-12-01T00:00 2026-12-08T00:00 > data.jsonl` collects your messages and the end of the answer
   before each; passwords and tokens are masked. It is still your correspondence: check who will see the file.
2. Give both raters `razmetka.md` (the rules, in Russian) and `data.jsonl`. Each returns one JSON line per message.
3. `python3 agree.py data.jsonl first.jsonl second.jsonl --spor` prints returns per 100 messages (both agree / at least
   one says so), Cohen's kappa, the kinds of returns, and the messages the raters disagree on, for you to decide.

Kappa below about 0.6 means the raters read the rules differently: fix the rules before trusting the number.
Folders can be changed with `CLAUDE_CONFIG_DIR`, `CHATS_DIR`, `VAULT_DIR` and `SKILLS_DIR`.
