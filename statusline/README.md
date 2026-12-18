# agy quota status line

A status line for [Antigravity CLI](https://antigravity.google/docs/cli/statusline) (`agy`) that shows your remaining quota in one place: the agy quota agy itself reports, plus the Claude and Codex 5h / 7d limits that [pi-quota-panel](https://github.com/zerodice0/pi-quota-panel) shows in pi.

```
agy gemini 5h ━─────── 12% ↻2h00m · 7d ━━────── 30% ↻4d 15h  │  Claude 5h ━━━───── 42% ↻2h09m · 7d ━━━━━━── 77% ↻3d 23h  │  Codex 7d ━─────── 12% ↻23h59m
```

This is **not a plugin**: agy cannot load a `statusLine` from a plugin, it only reads it from `settings.json`. The installer below edits that file for you.

## Install

Needs Node 22.13 or newer. From a checkout of this repo:

```sh
node statusline/install.mjs install --dry-run   # show the settings.json diff, change nothing
node statusline/install.mjs install
```

The installer

- backs up `~/.gemini/antigravity-cli/settings.json` to `settings.json.bak-<timestamp>` next to it,
- adds one key, `statusLine` (`type: command`, `stack_with_default: true`, so agy's built-in line stays and ours is shown below it), and leaves every other key as it was,
- copies `statusline.mjs` to `~/.gemini/antigravity-cli/agy-plugins/statusline/`, so the repo can move or be deleted afterwards.

It refuses to replace a `statusLine` it did not write unless you pass `--force`, and refuses to touch a settings file that is not valid JSON.

Options: `--settings <path>` (use another settings file; the bundle is then copied next to it), `--dest <dir>`, `--no-stack` (replace the built-in status line instead of stacking below it), `--dry-run`, `--force`.

Restart `agy` (or open a new session) afterwards.

## Uninstall

```sh
node statusline/install.mjs uninstall
```

Removes only our `statusLine` key (after another backup) and the copied bundle. Cached data stays in `~/.gemini/antigravity-cli/agy-plugins/quota-statusline/`; delete it if you like.

## What is shown

| Part | Source |
| --- | --- |
| `agy <model> 5h / 7d` | The `quota` object agy pipes to the status line (`remaining_fraction`, `reset_time` / `reset_in_seconds`; disabled buckets are skipped). Buckets with the same model name are grouped, the 5h window first. |
| `Claude`, `Codex` 5h / 7d | pi-quota-panel's store `~/.pi/agent/quota-panel.db` (read-only), which any running pi session keeps current. If it is older than 5 minutes the status line asks the same usage APIs pi asks, in a detached background process (at most once every 3 minutes, cached in the data folder). |
| Burn rate, `today +x%p` | Computed from pi's stored samples with pi-quota-panel's own trend code. Only shown when pi's store has the samples. A fast burn is coloured orange or red, as in pi. |

The line shrinks with the terminal width: bars + resets + trend, then resets, then percentages only, then one window per provider, then it is cut with `…`. Colours and thresholds (blue below 70 %, orange from 70 %, red from 90 %) match the pi panel.

Rendering never waits for the network. A render opens the SQLite file read-only and prints in well under 100 ms; agy runs it at most every 300 ms.

## Differences from the pi panel

- One line instead of a draggable overlay: agy has no TUI overlay API. There is no `/quota` command (no cause analysis, no action marks) and no pi-only providers.
- agy's own quota is read from stdin, not from pi-acp-bridge, and has no history, so no burn rate or "today" for agy buckets.
- Claude/Codex numbers come from pi's data. Without pi installed there is nothing to read (no `~/.pi/agent/auth.json`), so only the agy part is drawn. Nothing is ever written to pi's files.
- Texts are English (the pi panel is Korean).

## Configuration (environment variables)

| Variable | Effect |
| --- | --- |
| `AGY_QUOTA_STATUSLINE_FETCH=0` | Never call the Claude/Codex usage APIs; only show what pi's store already has. |
| `AGY_QUOTA_STATUSLINE_DATA` | Cache folder (default `~/.gemini/antigravity-cli/agy-plugins/quota-statusline`). |
| `PI_CODING_AGENT_DIR` | pi's agent folder (default `~/.pi/agent`), same as in pi. |

## Privacy

The status line is a local process; agy does not send its output to the model. It reads pi's usage database and, when that data is stale, pi's OAuth access token from `~/.pi/agent/auth.json`, which it sends only to `api.anthropic.com` and `chatgpt.com` (the endpoints pi-quota-panel uses) to read your usage. The token is never stored or logged; the cache holds only percentages, reset times and an account hash. It never reads agy's own credentials. Set `AGY_QUOTA_STATUSLINE_FETCH=0` to rule out any network access.

## Development

Sources are in `src/agy-quota-statusline/`; `bun scripts/build.ts agy-quota-statusline` writes `statusline/dist/`, which is committed. Files under `src/agy-quota-statusline/vendor/` are unmodified copies from pi-quota-panel (`bun scripts/vendor-sync.ts agy-quota-statusline`).
