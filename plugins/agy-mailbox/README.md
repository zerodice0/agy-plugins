# agy-mailbox

Mail between agent sessions for the Antigravity CLI (`agy`), ported from [pi-mailbox](https://github.com/zerodice0/pi-mailbox). Another session (or you, through HAM) sends mail; it reaches this conversation while the agent works, with urgent **amend** and **cancel**.

## Install

```sh
agy plugin install https://github.com/zerodice0/agy-plugins/tree/main/plugins/agy-mailbox
```

Requires Node >= 22.13 on `PATH` (the hooks and the MCP server are plain Node; nothing to `npm install`). The plugin adds:

- hooks on `SessionStart`, `PreInvocation` and `Stop` (`dist/hook.mjs`, 25 s timeout; each HAM call has 5 s and stops before the hook's budget is used up) that deliver mail;
- the MCP server `agy-mailbox_mailbox` with the `mailbox_*` tools;
- the skill `/mailbox` (show the mailbox, reply, complete, find out why mail is not arriving).

## Backends

Chosen once per conversation, like pi-mailbox (`AGY_MAILBOX_BACKEND=auto|ham|local`; `PI_MAILBOX_BACKEND` is read as a fallback).

- **HAM** (default inside [Herdr](https://herdr.dev) with the HAM plugin `herdr.agent-messenger` installed). Mail is addressed by its HAM address, e.g. `local/blue-owl` or `main`. The session needs the Herdr integration so Herdr reports the conversation to HAM (`herdr integration install antigravity-cli`), and how it receives depends on the HAM version, decided once per conversation:
  - **HAM with the Antigravity receiver** (`ledger runtime register|inspect|claim|applied|release`, `client: "antigravity-cli"`): the plugin registers the conversation by its `transcript.jsonl` (agy hands hooks `transcript_full.jsonl`; HAM names the session by the sibling `transcript.jsonl`), claims mail in a hook, injects HAM's bundle unchanged, and a later hook confirms from the transcript that the system message is there (`applied`). HAM reads the transcript itself before accepting the confirmation, so a hook that failed never counts as delivered, and a claim that stays unconfirmed is released as `unknown` after two minutes (HAM holds that mail for operator recovery; a late record is still confirmed). HAM admits claims only for active participants: with the repository mode `off` (or a manual non-member) the mail stays queued and is not injected any other way.
  - **Older HAM** (register answers `unsupported_client`): the plugin falls back to view-only reads, `python3 -m ham ... cli inbox read`, and remembers which mail it injected. HAM returns the same error when the pane's agent is not the requested client, so the plugin switches only after `herdr api snapshot` confirms that its own pane (`HERDR_PANE_ID`) is Antigravity CLI; otherwise nothing is injected in that hook and the receiver is tried again in the next one. The confirmed result is cached per HAM plugin root for 12 hours.
  - **No other failure switches the way**: a session Herdr has not reported yet (`native_session_pending`), `stale_session`, `invalid_session`, timeouts and other errors inject nothing in that hook and retry the receiver in the next one (mid-run model calls pause for a minute after a failure). If the claim at the start of a run could not be made (typically Herdr reports the conversation to HAM a moment after the first hook), the first later hook of that run that works makes it, and a turn with a single model call is covered by the end-of-turn check and the next prompt. A conversation whose registration succeeded stays on the receiver for good, and one that fell back to reading stays on reading, so mail is never injected both ways.
  - `AGY_MAILBOX_HAM=receiver|pull` forces one way (testing).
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
| Idle delivery of action mail | wake claim at idle, editor empty and input quiet | `Stop` at a normal end of turn continues once (`continuationActive` false, reason `NO_TOOL_CALL`) with the bundle (HAM receiver: with a note, and the next `PreInvocation` claims the bundle); action or urgent mail only, FYI waits for the next prompt; at most 4 continuations per hour (the local mailbox applies its own limit) |
| Amend | steered into the run working on that thread, else first at idle | injected at the next model call when the amended thread is one this run received; otherwise it waits for idle |
| Cancel | aborts the run on that thread, then a report turn | `PreInvocation` returns `terminate` with an error message; the cancel stays queued and is delivered first with your next prompt, when the agent reports what was done |
| Mid-run checks | bell-file watcher | doorbell file `stat` per model call (HAM terminal bell, or the local bell); a full check at most every 30 s without it; a failing HAM call pauses mid-run checks for a minute |
| Delivery receipt | exact journal entry hash then `applied` | local: claim then `applied` when the bundle is emitted; HAM receiver: `applied` from a later hook once the transcript holds the system message; older HAM: none, mail stays `queued` until `mailbox_handle` and the plugin remembers what it injected |
| Roles, modes, wake limits | HAM `register`/`inspect`/`claim` | HAM receiver: HAM applies them (mode off means no delivery); older HAM: not applied; idle continuations are limited to 4 per hour |
| Board, `/mail` commands, status line | TUI overlay | none (agy has no extension UI); use the `/mailbox` skill and `mailbox_why` |

## What is missing

- **No idle wake-up.** pi can start a turn when mail arrives at an idle prompt; agy's hooks only run while the agent is running, and there is no supported way to start a turn from outside the CLI. Mail that arrives while the session is idle is delivered with your next prompt (or at the end of the turn if it arrives during one). This plugin deliberately does not inject keystrokes into the terminal.
- With an older HAM: claims, the `delivered` state and mode/role gating (the receiver protocol of a current HAM provides them).
- **No confirmation after the last hook.** Delivery is confirmed from the transcript by the next hook. If the session ends before another hook runs (for example, you exit right after an interrupted tool call), HAM keeps that mail as `delivering` and does not resend it, even though the model received it.
- The mail board, `/mail` commands and the trace viewer.

## Configuration

| Variable | Meaning |
| --- | --- |
| `AGY_MAILBOX_BACKEND` | `auto` (default), `ham` or `local`. |
| `PI_MAILBOX_DIR` | Local mailbox directory (default `~/.pi/agent/mailbox`). |
| `AGY_MAILBOX_HAM` | `receiver` or `pull` to force how a HAM session receives (default: detected). |
| `HERDR_AGENT_MESSENGER_ROOT`, `HERDR_AGENT_PYTHON` | HAM plugin root and Python interpreter, as for pi-mailbox. |

Plugin state (per-conversation delivery state, a small decision trace, `status.json`, hook errors) lives in `~/.gemini/antigravity-cli/plugin_data/agy-mailbox`. The trace records reasons and counts only, never mail bodies.

## Privacy

Mail bundles injected by the hooks and results of the `mailbox_*` tools are sent to the model, and under the Antigravity terms Google may use them for training or review. Do not send secrets through the mailbox. With the local backend the plugin reads and writes the mailbox files of your pi sessions on this host; HAM mail stays in HAM's ledger until a hook or tool reads it. The plugin makes no network requests of its own.

## Development

Sources are in `src/agy-mailbox`; `dist/` is generated by `bun scripts/build.ts agy-mailbox`. The HAM and local mailbox modules are vendored unmodified from pi-mailbox (`bun scripts/vendor-sync.ts agy-mailbox`). Tests run against a fake HAM CLI (`bun test ./src/agy-mailbox`); the receiver path was also exercised against HAM's real CLI with an isolated ledger and a stub `herdr` (no real Herdr pane or agy session).
