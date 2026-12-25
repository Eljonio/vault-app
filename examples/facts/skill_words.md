---
name: skill_words
description: "Words for skill hints: what the user says → which skill to open before starting"
metadata:
  type: facts
---

# Skill words for vault-recall

Last updated: **—**

When a prompt contains a word from this file, the hook names the skill, so Claude opens it before the work instead of
halfway through. A skill without a line here is never suggested.

The line format is the same as in [[synonyms]]: `- word, word, phrase → skill`. The target is the folder name in
`~/.claude/skills`. Choose words that name the task, not ones you say every day. Put `?` after a word that has other
meanings (`network?`): on its own it suggests nothing. No hint where you expected one: add the word you used.
Check an edit with `vault-recall "phrase"`.

## Examples (skills from github.com/Eljonio/claude-workbench, replace the lines with your own)
- crm, admin panel, back office, kanban, looks like ai → crm-ui-design
- market, markets, stocks, crypto, where will the money go → event-chains
- router, wifi, wi fi, dhcp, network printer, slow internet, network? → field-network
- instagram, reel, reels, hashtag, hashtags → instagram-algorithm
- landing, landing page, promo page, pricing block, first screen → landing-ux-motion
- hacked, break in, leaked, firewall, sshd, harden, audit? → server-security
- tiktok, few views → tiktok-algorithm
- clean up memory, memory review, where did i write → vault-memory
