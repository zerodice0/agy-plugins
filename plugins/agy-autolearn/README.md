# agy-autolearn

Record reusable lessons as Markdown notes in an Obsidian vault, and find them again in later sessions.
A port of [pi-autolearn](https://github.com/zerodice0/pi-autolearn) to the Antigravity CLI (`agy`). It reads and writes
the same notes and the same config file as pi, so a lesson recorded in one tool is found by the other.

The note format and the rules for which vault a project uses are pi-autolearn's. They are described in its
documentation (`docs/LESSONS.md`); this plugin vendors the original modules (`src/agy-autolearn/vendor/`) instead of
re-implementing them.

## Install

```sh
agy plugin install https://github.com/zerodice0/agy-plugins/tree/main/plugins/agy-autolearn
```

Needs Node.js 22.13 or later (`node` is what runs the MCP server and the hooks). Nothing is installed besides the
plugin folder.

## What you get

| Piece | What it does |
| --- | --- |
| MCP server `agy-autolearn_lessons` | The tools `lesson_search` and `lesson_record`, with pi-autolearn's parameters, descriptions and answers (word search, or meaning search when an embedding server answers; refusal of secrets; similar-lesson check on `add`). |
| `SessionStart` hook | Injects the same guidance and topic list pi puts in the system prompt (lessons folder, how to record, this project's topic, shared and other projects' topics, at most 3,000 characters), once per conversation. Keeps `AUTOLEARN.md` up to date and reports sync-conflict copies. |
| `PreInvocation` hook | Once per new user prompt, points at lessons that look relevant (titles only, never bodies; each lesson at most once per conversation). Nothing is injected when nothing matches or lessons are off for the project. |
| `Stop` hook | pi's end-of-run checks: with `autoContinue`, after a run with at least `minToolCalls` tool calls it asks the model for one capture turn; with `autoTidy`, at most hourly, it starts one tidy turn when the lessons need it (same claim, 24-hour interval and review bookkeeping in the vault as pi). Never loops: it only continues after a normal end of turn and never from a continuation. |
| Skill `/autolearn` | Replaces pi's `/autolearn` commands and setup screen: status, on/off, vault per project, default vault, vaults, rules, topic, embedding use. |

## Configuration

The config file is pi's: `~/.pi/agent/autolearn.json` (or `autolearn.json` in `$PI_CODING_AGENT_DIR`). Every key is
optional; see pi-autolearn's README for the keys (`rules`, `vaults`, `projects`, `defaultVault`, `folder`,
`embeddingVaults`, ...). A project with no rule, no stored choice and no default vault has lessons off, as in a pi
session without a UI: pi asks which vault to use, agy cannot ask from a hook, so choose one with the skill:

```
/autolearn                   status of this project, and a guided change
/autolearn default notes     vault for projects without a rule
/autolearn vault none        do not record in this project
```

The skill runs `node dist/setup.mjs <command>` (try `node dist/setup.mjs help` in the plugin folder). It edits the
file under a lock and keeps keys it does not know. Changes apply from the next prompt.

Semantic search uses the embedding server of [pi-embedding-gemma2](https://github.com/zerodice0/pi-embedding-gemma2)
through its own settings file `~/.pi/agent/embedding.json`; set it with `setup.mjs embedding-server set <url>` or in pi
with `/embedding setup`. Without it, search falls back to words and the first line of the answer says why. Vectors are
cached outside the vault in `~/.pi/agent/cache/autolearn-embeddings/`, shared with pi.

Other environment variables: `AGY_AUTOLEARN_PROJECT` (force the project directory), `AGY_AUTOLEARN_MIN_COSINE`
(relevance bar for the meaning match in the `PreInvocation` hook, default 0.7), `PI_CTX_LESSON_LIMIT` (as in pi).

### How the project is found

Hooks get the agent's working directory (`cwd`, else the first workspace path) and resolve its git root, like pi.
An MCP server is not told the workspace, so `lesson_search` and `lesson_record` ask the client with `roots/list` (agy
advertises the `roots` capability and sends `notifications/roots/list_changed` when it changes) and use the first
root. If the client gives none, they fall back to `AGY_AUTOLEARN_PROJECT`, then the server process's working directory
(unless that is the plugin folder, your home or `/`), then the single workspace a hook saw in the last 12 hours. If
none identifies the project the tools refuse rather than guess, because a guess could write into another project's
vault.

## Differences from the pi version

- **No scheduled tidy** (`/autolearn schedule`). It starts a separate model session from a systemd or launchd timer,
  which would spend agy quota unattended. The hourly check in the `Stop` hook (`autoTidy`) still tidies, inside a
  working session. A folder that pi has a schedule for is left to pi, as in pi.
- **No capture before compaction** (`compactCapture`, `/autolearn capture`): agy has no compaction event. The keys stay
  in the file for pi and have no effect here.
- **No vault question**: see above. `/autolearn` chooses the vault instead of a dialog.
- **The lesson tools are always listed**, also where lessons are off; there they answer
  `Lessons are off for this project: <reason>`. pi hides the tools in that case.
- **Print mode never captures or tidies**, as in pi, which does so only with a UI. The Stop event does not say how agy
  was started, so the hook looks up to ten process ancestors (Linux `/proc`) for the nearest `agy` and skips both turns
  when its command line has `-p`, `--print` or `--prompt`. Where `/proc` is missing, or no agy ancestor is found (for
  example when a shared agy server starts the hook), it behaves as in a UI session.
- **Capture and tidy turns are not locked down.** pi refuses every other tool during such a turn; a hook cannot. The
  prompt asks the model to use only the lesson tools. The Stop hook marks the turn in `$PLUGIN_DATA/turn.json` so lessons
  recorded in it get the `자동 캡처` / `자동 정리` marker (and a tidy turn the merge protection); the marker is host-wide
  and expires after 30 minutes, so a lesson that another agy session records in that window may be marked too.
- **Pointers before a prompt are new.** pi relies on the model calling `lesson_search`; here the `PreInvocation` hook
  also lists up to 3 lessons that match the prompt (by meaning from cached vectors when the server answers within about
  a second, else by title words), because agy shows MCP tools only on demand. Embedding calls in hooks give up after
  1.2 seconds, and a server that failed is left alone for 5 minutes.
- Vectors are never built in a hook (the process is too short-lived); the MCP server builds them as pi does.
- No notifications: pi shows warnings in its UI; the hooks put them into the injected message, and the skill reports status.

## Privacy

- Everything the tools return and everything the hooks inject (the topic list, lesson titles, search results with lesson
  bodies) is sent to the model. Under the Antigravity terms, Google may use conversation content for training and
  review. Do not record anything you would not want in a conversation.
- Lessons are plain notes in your vault; this plugin writes only inside the lessons folder (`topics/`, `archive/`,
  `AUTOLEARN.md`, `.autolearn-tidy.json`, `.autolearn-locks/`), plus the config files and vector cache listed above and its
  own state in `$PLUGIN_DATA` (`~/.gemini/antigravity-cli/plugin_data/agy-autolearn`: per-conversation dedupe by hash, the workspace paths hooks saw, no prompt text).
- Text that looks like a secret is refused when recording.
- If an embedding server is configured and the vault is not turned off in `embeddingVaults`, search queries and lesson
  titles, topic names and bodies (to build vectors) are sent to it. The `PreInvocation` hook also sends each new user
  prompt (first 1,500 characters) as a query. A server on `localhost` stays on your machine; a remote one does not.
  Turn it off per vault with `/autolearn` (or `setup.mjs embedding <vault> off`).

## Development

```sh
bun scripts/vendor-sync.ts agy-autolearn   # copy the pi modules from the sibling checkouts at their HEAD
bun scripts/build.ts agy-autolearn
bun test ./src/agy-autolearn
agy plugin validate --strict plugins/agy-autolearn
```
