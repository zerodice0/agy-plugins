---
name: autolearn
description: >-
  Show or change the autolearn (lesson notes) settings: status, on/off, which Obsidian vault a project or folder
  uses, rules, topics, embedding use. Use when the user runs /autolearn or asks to configure lesson recording,
  choose a vault for lessons, or see why lessons are off for a project.
---

# /autolearn

This skill is the setup screen of pi-autolearn. It edits `~/.pi/agent/autolearn.json` (shared with pi, so both tools
use the same vaults, rules and choices) through a script that locks the file and keeps keys it does not know.
Never edit that file by hand.

## Running the script

The script is `dist/setup.mjs` in the plugin root, which is two folders above this `SKILL.md`
(`<this file's folder>/../../dist/setup.mjs`). Resolve that to an absolute path from the location you loaded this
file from, then run it from the user's workspace (the current project is the working directory):

```
node <plugin root>/dist/setup.mjs <command>
```

It prints what it changed, or why it refused (non-zero exit). Add `--project <dir>` to act on another project.
Answer in the language the user writes in; the script's own messages are Korean, so summarize them.

## With arguments: map to one command

| The user types | Run |
| --- | --- |
| `/autolearn` or `status` | `status` |
| `on` / `off` | `set enabled on` / `set enabled off` |
| `auto on` / `auto off` | `set autoContinue on` / `off` |
| `min <n>` | `set minToolCalls <n>` |
| `tidy on` / `tidy off` | `set autoTidy on` / `off` |
| `vault <name>` / `vault none` / `vault ask` | `project-vault <name>` / `project-vault none` / `project-vault default` |
| `default <name>` / `default none` | `default-vault <name>` / `default-vault ask` |
| `topic <name>` / `topic default` | `topic <name>` / `topic default` |
| `setup` | the guided flow below |

## Guided flow (`setup`, or `/autolearn` when the user wants to change something)

1. Run `status`. Show the current values briefly: this project's vault and why, the rules, the default vault,
   the settings, the embedding state, and any `경고` / `config warning` lines.
2. Ask what to change with `ask_question`, offering only what makes sense now (at most 4 options per question; ask
   again for more):
   - Turn lessons on/off (`enabled`), automatic capture after long runs (`autoContinue`, with `minToolCalls`),
     automatic tidy (`autoTidy`).
   - This project's vault: list the vault names from `status` plus "do not record here" and "follow the default".
     If a rule decides the vault, say so: it cannot be changed per project (change the rule instead).
   - Default vault (for projects without a rule or stored choice), or "ask per project".
   - Vaults: add (`vaults add <name> <absolute path>`), change a path, or remove one (the folder is never deleted).
   - Rules: add (`rules add <prefix> <vault> [--folder <name>] [--exclusive]`), change a field
     (`rules set <n> prefix|vault|folder|exclusive <value>`), or remove. The first matching rule wins, so put the more
     specific prefix first; `status` warns about shadowed rules. `exclusive` keeps other projects out of that vault.
   - This project's topic (`topic <name>` or `topic default`; default is `project-<folder name>`).
   - Embedding: per vault on/off (`embedding <vault> on|off`) and the server (`embedding-server status|on|off|set <url>`).
     Before the user turns embedding on for a vault or sets a remote server, tell them what is sent (the script prints
     it): lesson titles, topic names and bodies are sent to the server for vectors, and search queries too. Only a
     loopback server stays on the machine.
3. Run the matching command, report the result, and go back to step 2 until the user is done.

## Notes for yourself

- Changes apply from the next prompt: hooks and the lesson tools read the file every time. The MCP server needs no restart.
- The settings `compactCapture` and `compactMinToolCalls` exist for pi (it captures lessons before compacting). agy has
  no such event, so they have no effect here; do not offer them.
- The scheduled tidy (`/autolearn schedule` in pi) does not exist in this plugin.
- Never print or ask for secrets. Do not write lessons from this skill; recording is the `lesson_record` tool's job.
