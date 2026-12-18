# agy-session-search

Search earlier [Antigravity CLI](https://antigravity.google/docs/cli) (`agy`) conversations by meaning and by exact word. Port of [pi-session-search](https://github.com/zerodice0/pi-session-search): the same store, tokenizer, ranking and output, fed from agy's transcripts.

The plugin adds one MCP tool, `session_search { query, limit?, project? }`. The model calls it when a question is about something that was already worked on ("how did we fix the port conflict last week?"). It finds descriptions as well as exact strings (file names, ports, error codes, commit hashes).

## Install

```bash
agy plugin install https://github.com/zerodice0/agy-plugins/tree/main/plugins/agy-session-search
```

Requires Node.js 22.13 or later on `PATH` (the index uses the built-in `node:sqlite`). The plugin has no npm dependencies. Indexing starts when a session opens and then every couple of minutes while the MCP server runs; the first pass over a long history takes a while, and until it finishes older conversations are missing from results.

## What is indexed

- Source: `~/.gemini/antigravity-cli/brain/<conversation>/.system_generated/logs/transcript.jsonl` (read-only).
- Indexed: the user's own prompts (`USER_EXPLICIT`), the model's text answers, and for tool calls the tool name, the key argument (command, path, query, …) and the first line of the result, exactly like pi. A turn (one prompt plus everything the model did until the next prompt) is one unit; long turns are split into pieces of about 1,600 characters.
- Not indexed: messages that plugins injected (`SYSTEM_SDK`), system steps, the model's thinking, the rest of tool output. `transcript.jsonl` already shortens very long fields; those parts are not recoverable.
- A transcript modified in the last two minutes waits for a later pass. A transcript that grows is read again; chunks that already exist are skipped, so only new text is stored (and embedded).
- The index lives in the plugin's data directory, `~/.gemini/antigravity-cli/plugin_data/agy-session-search/index/index.sqlite`. Deleting it is safe: it is rebuilt from the transcripts.
- Indexing runs in a separate short-lived process (`dist/index-worker.mjs`) under a writer lock, so a tool call never waits for it and several agy sessions do not collide.

## Projects

Like pi-session-search, a search covers every project by default. To limit it, the model passes `project`: `"current"` for the current workspace, or a folder path for one project.

For `"current"`, each conversation's workspace folders come from agy's `conversation_summaries.db` (read-only; only the conversation id, title and workspace columns), or from a record the `SessionStart` hook writes when the summary database has none. A conversation matches when one of its workspace folders is the project folder, inside it or contains it. agy gives MCP servers no workspace variable, so the plugin asks the client for its MCP **roots** (`roots/list`, which agy advertises) and falls back to the server's working directory unless that is an install or system folder. If neither tells, the result says so and every project is searched.

## Meaning search (optional embedding server)

Meaning search needs the local HTTP embedding server from [pi-embedding-gemma2](https://github.com/zerodice0/pi-embedding-gemma2). Install it as described in that repository (`server/install.sh`), then tell this plugin where it is by creating `~/.gemini/antigravity-cli/plugin_data/agy-session-search/embedding.json`:

```json
{ "mode": "on", "url": "http://127.0.0.1:18765", "timeoutMs": 2000 }
```

The format is the same as pi-embedding-gemma2's `embedding.json`. If this file does not exist, the plugin reads `~/.pi/agent/embedding.json` (read-only) when it exists, so an existing pi setup works unchanged; without either file only word search runs. The `session-search-setup` skill (`/session-search-setup`) explains the settings to the model.

Without a reachable server nothing breaks: word search (SQLite FTS5 with BM25) answers alone, the first lines of the result say so and why, and the index is still built. Vectors are made in the background once the server is reachable. The server has no login; keep it on loopback or a trusted private network (see its README).

## Including pi sessions (`includePi`)

By default only agy conversations are searched. To also search pi sessions, create `~/.gemini/antigravity-cli/plugin_data/agy-session-search/config.json`:

```json
{ "includePi": true }
```

- The existing pi-session-search index (`~/.pi/agent/cache/session-search/index.sqlite`, or under `PI_CODING_AGENT_DIR`; override with `"piAgentDir": "/path/to/agent"`) is opened **read-only**. The plugin never writes to it, never indexes or embeds pi sessions, and never starts pi's indexer. pi sessions are only found if pi-session-search has indexed them.
- Results are labelled `[agy]` or `[pi]`, and the header lists the sources searched. A `project` filter applies to both.
- Both indexes must use the same embedding model for meaning search; a pi index built with another model contributes word-search results only.
- The config file is read on every search; no restart is needed.

## Differences from the pi version

- No `/embedding` commands or wizard: embedding settings are a file, see above. agy plugins cannot register slash commands.
- No subagent-child or pi-team special cases; agy subagent conversations are separate transcripts and are indexed like any other.
- Results point to the `transcript.jsonl` path and the `step_index` of the prompt instead of a pi session file and entry id. The tool result does not carry pi's `details` (timings, RSS).
- Chunk ids include the conversation id, so identical text in two conversations stays two chunks and project filtering stays correct. (pi stores the first occurrence only.)
- Tool arguments and results come from agy's tool set (`run_command`, `read_file`, …) and are paired in order, because agy transcripts have no call ids.

## Privacy

Everything the tool returns is sent to the model and, under the Antigravity terms, may be used by Google for training and review. That includes snippets of earlier conversations. With `includePi` on, **text from your pi sessions is sent to Google** the same way. Leave it off for material you do not want to share. The index, the settings and the hook records stay on your machine; the plugin makes no network request except to the embedding server you configure (document and query text go there; keep it on a machine you trust). It never reads agy's OAuth credentials.

## Development

`src/agy-session-search/vendor/` holds unmodified copies of the pi-agnostic modules (store, tokenizer, chunking, ranking, the embedding client) with the source commit in `VENDOR.json`; refresh them with `bun scripts/vendor-sync.ts agy-session-search`. The adapter (transcript parser, indexer pass, search over several stores) sits next to them. `dist/` is built with `bun scripts/build.ts agy-session-search` and committed. Tests: `bun test ./src/agy-session-search` with synthetic transcripts.
