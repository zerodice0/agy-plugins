---
name: session-search-setup
description: Configure or diagnose the session_search tool (agy-session-search plugin): include pi sessions, point it at an embedding server, or find out why results are word-search only or empty. Use when the user asks to set up, check or change session search.
---

The `session_search` tool of this plugin searches earlier Antigravity conversations. Its files are in the plugin data directory `~/.gemini/antigravity-cli/plugin_data/agy-session-search/` (called DATA below).

Check the state before changing anything:

1. Call `session_search` with a short query. The first lines of the result say whether meaning search ran or only word search (and why), which project was searched, and which sources were included.
2. Read `DATA/config.json` and `DATA/embedding.json` when they exist.

Settings (edit the files with the file tools; keep other keys; changes apply on the next search):

- `DATA/config.json`: `{ "includePi": false }`. `true` also searches the existing pi-session-search index of this machine, read-only. Explain first that the matched pi session text is then sent to the model, and under the Antigravity terms Google may use it for training and review. Change it only when the user agrees. Optional `"piAgentDir"` overrides `~/.pi/agent`.
- `DATA/embedding.json`: `{ "mode": "on", "url": "http://127.0.0.1:18765", "timeoutMs": 2000 }`. The server is the one from pi-embedding-gemma2 (`server/install.sh` in that repository). Without this file the plugin reads `~/.pi/agent/embedding.json` if it exists; without either, only word search runs.
- An unreachable server only turns the result into word search; it never fails the call.

Never delete `DATA/index/`; it is rebuilt from the transcripts in the background, but that takes time.
