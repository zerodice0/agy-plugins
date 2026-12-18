# agy-mailbox

Mail between agent sessions for the Antigravity CLI (`agy`), ported from [pi-mailbox](https://github.com/zerodice0/pi-mailbox). Another session (or you, through HAM) sends mail; it reaches this conversation while the agent works, with urgent **amend** and **cancel**.

## Install

```sh
agy plugin install https://github.com/zerodice0/agy-plugins/tree/main/plugins/agy-mailbox
```

Requires Node >= 22.13 on `PATH` (the hooks and the MCP server are plain Node; nothing to `npm install`). The plugin adds:

- hooks on `SessionStart`, `PreInvocation` and `Stop` (`dist/hook.mjs`) that deliver mail;
- the MCP server `agy-mailbox_mailbox` with the `mailbox_*` tools;
- the skill `/mailbox` (show the mailbox, reply, complete, find out why mail is not arriving).

## Backends

Chosen once per conversation, like pi-mailbox (`AGY_MAILBOX_BACKEND=auto|ham|local`; `PI_MAILBOX_BACKEND` is read as a fallback).

- **HAM** (default inside [Herdr](https://herdr.dev) with the HAM plugin `herdr.agent-messenger` installed). The session reads its mailbox with `python3 -m ham ... cli inbox read` and completes mail with `inbox handle`; HAM identifies the calling pane from process ancestry, so the agy pane must be one Herdr recognises (`herdr integration install antigravity-cli`). Mail is addressed by its HAM address, e.g. `local/blue-owl` or `main`.
- **local** (everywhere else). pi-mailbox's file mailbox, shared with your pi sessions on this host: `~/.pi/agent/mailbox` (or `PI_MAILBOX_DIR`, `PI_CODING_AGENT_DIR`). agy conversations register there under the project folder name, so agy and pi sessions can mail each other.

### How the session is identified

- **HAM:** by the pane (process ancestry, resolved by HAM itself). `HERDR_*` variables are optional; if agy does not pass them on to hook and MCP processes, the plugin reads `HERDR_ENV`, `HERDR_SOCKET_PATH`, `HERDR_PANE_ID` and `HERDR_BIN_PATH` from the nearest ancestor process that has them (Linux, `/proc`). Hooks only receive `PLUGIN_ROOT`/`PLUGIN_DATA` by agy's contract, the rest is inherited from the agy process.
- **local:** the conversation id is the agent id and the project folder name the alias. The registration stores the pid of the agy process; the MCP server (which is not told the conversation id) finds its conversation by that pid, else by the newest live session in the same project.

## Tools

Same names and parameters as pi-mailbox; the local mailbox returns the same JSON as pi. With HAM they call the HAM CLI, and `mailbox_send`, `mailbox_amend`, `mailbox_cancel` and `mailbox_agents` return HAM's own JSON, so no HAM skill is needed in agy.

| Tool | Purpose |
| --- | --- |
| `mailbox_send` | Queue mail (`to`, `body`, `kind` action\|fyi, `reply_to`, `subject`). |
| `mailbox_list` | View the mailbox (`message_id`, `all`); never acknowledges. |
| `mailbox_handle` | Mark messages handled. |
| `mailbox_agents` | List addressable sessions. |
| `mailbox_amend` / `mailbox_cancel` | Supplement or cancel mail you sent. |
| `mailbox_why` | Backend, what is waiting and the last hook error (pi's `/mail why`). |

## Behavior compared with pi

| | pi-mailbox | agy-mailbox |
| --- | --- | --- |
| Mail with a prompt | `before_agent_start` carries queued mail | `PreInvocation` with `invocationNum` 0 injects everything queued as a system message, each message once |
| Idle delivery of action mail | wake claim at idle, editor empty and input quiet | `Stop` at a normal end of turn continues once (`continuationActive` false, reason `NO_TOOL_CALL`) with the bundle; action or urgent mail only, FYI waits for the next prompt; at most 4 continuations per hour with HAM (the local mailbox applies its own limit) |
| Amend | steered into the run working on that thread, else first at idle | injected at the next model call when the amended thread is one this run received; otherwise it waits for idle |
| Cancel | aborts the run on that thread, then a report turn | `PreInvocation` returns `terminate` with an error message; the cancel stays queued and is delivered first with your next prompt, when the agent reports what was done |
| Mid-run checks | bell-file watcher | doorbell file `stat` per model call (HAM terminal bell, or the local bell); a full check at most every 30 s without it; a failing HAM call pauses mid-run checks for a minute |
| Delivery receipt | exact journal entry hash then `applied` | local: claim then `applied` when the bundle is emitted; HAM: not available, mail stays `queued` until `mailbox_handle`, and the plugin remembers what it injected |
| Roles, modes, wake limits | HAM `register`/`inspect` protocol | not applied: HAM's receiver protocol only accepts OMP and pi, so there is no registration, role or mode check |
| Board, `/mail` commands, status line | TUI overlay | none (agy has no extension UI); use the `/mailbox` skill and `mailbox_why` |

## What is missing

- **No idle wake-up.** pi can start a turn when mail arrives at an idle prompt; agy's hooks only run while the agent is running, and there is no supported way to start a turn from outside the CLI. Mail that arrives while the session is idle is delivered with your next prompt (or at the end of the turn if it arrives during one). This plugin deliberately does not inject keystrokes into the terminal.
- HAM claims, `delivered` state, hourly wake accounting and mode/role gating (see below).
- The mail board, `/mail` commands and the trace viewer.

## Recommended HAM changes (not part of this plugin)

1. Accept the Antigravity client in `ledger runtime register` (`RECEIVER_CLIENTS` currently holds `omp` and `pi`), with the transcript path as `session_ref`, and report the `pi_observed_idle` capability for it. agy-mailbox could then use the same claim/`applied` protocol as pi-mailbox: `delivered` state, role and mode gating, hourly limits, and no id bookkeeping on the plugin side.
2. Confirm that `inbox read`, `inbox handle` and `mail send/amend/cancel` accept the pane's `antigravity_cli` agent as a mailbox participant (they only need the pane's agent to be registered). This plugin has only been exercised against a fake HAM CLI, not a live agy pane.

## Configuration

| Variable | Meaning |
| --- | --- |
| `AGY_MAILBOX_BACKEND` | `auto` (default), `ham` or `local`. |
| `PI_MAILBOX_DIR` | Local mailbox directory (default `~/.pi/agent/mailbox`). |
| `HERDR_AGENT_MESSENGER_ROOT`, `HERDR_AGENT_PYTHON` | HAM plugin root and Python interpreter, as for pi-mailbox. |

Plugin state (per-conversation delivery state, a small decision trace, `status.json`, hook errors) lives in `~/.gemini/antigravity-cli/plugin_data/agy-mailbox`. The trace records reasons and counts only, never mail bodies.

## Privacy

Mail bundles injected by the hooks and results of the `mailbox_*` tools are sent to the model, and under the Antigravity terms Google may use them for training or review. Do not send secrets through the mailbox. With the local backend the plugin reads and writes the mailbox files of your pi sessions on this host; HAM mail stays in HAM's ledger until a hook or tool reads it. The plugin makes no network requests of its own.

## Development

Sources are in `src/agy-mailbox`; `dist/` is generated by `bun scripts/build.ts agy-mailbox`. The HAM and local mailbox modules are vendored unmodified from pi-mailbox (`bun scripts/vendor-sync.ts agy-mailbox`). Tests run against a fake HAM CLI (`bun test ./src/agy-mailbox`).
