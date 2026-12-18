# agy-plugins

Antigravity CLI (`agy`) ports of four [pi](https://github.com/earendil-works/pi) extensions, aiming for the same day-to-day experience:

| Here | Ported from | How it is done in agy |
| --- | --- | --- |
| [`plugins/agy-autolearn`](plugins/agy-autolearn) | [pi-autolearn](https://github.com/zerodice0/pi-autolearn) | MCP tools `lesson_search` / `lesson_record`, lessons injected before the model call, record check at the end of a turn, `/autolearn` skill instead of the wizard |
| [`plugins/agy-session-search`](plugins/agy-session-search) | [pi-session-search](https://github.com/zerodice0/pi-session-search) | MCP tool `session_search` over agy conversations; pi sessions optional (read-only) |
| [`plugins/agy-mailbox`](plugins/agy-mailbox) | [pi-mailbox](https://github.com/zerodice0/pi-mailbox) | MCP tools, mail delivered between model calls and at the end of a turn |
| [`statusline`](statusline) | [pi-quota-panel](https://github.com/zerodice0/pi-quota-panel) | `statusLine` command (not a plugin: agy plugins cannot ship a status line) |

Each folder has its own README with setup and the parts that differ from pi.

## Install

```bash
agy plugin install https://github.com/zerodice0/agy-plugins/tree/main/plugins/agy-autolearn
agy plugin install https://github.com/zerodice0/agy-plugins/tree/main/plugins/agy-session-search
agy plugin install https://github.com/zerodice0/agy-plugins/tree/main/plugins/agy-mailbox
```

The status line is installed with a script; see [statusline/README.md](statusline/README.md).

Requires Node.js 22.13 or later on `PATH`. Plugins have no npm dependencies.

## What agy cannot do that pi can

- No custom slash commands or TUI overlays in the CLI. Interactive pi commands become skills (`/<skill-name>`), panels become the status line.
- Hooks run only while the agent is working. An idle session cannot be woken by an incoming message.
- `PreInvocation` hooks fire before every model call, and whatever they inject stays in the conversation, so the plugins inject only when the content changes.

## Privacy

Text returned by MCP tools and text injected by hooks is sent to the model. Under the Antigravity terms, such content may be used by Google for training and review. Do not point these plugins at material you do not want to share that way.

## Development

```bash
bun install
bun scripts/vendor-sync.ts   # copy pi-agnostic modules from ../pi-* at their HEAD commit (src/<target>/vendor.json)
bun scripts/build.ts         # bundle src/<target>/entries/*.ts into plugins/<target>/dist/
bun scripts/check.ts         # build, typecheck, unit tests, agy plugin validate --strict
```

Vendored files are unmodified copies; `VENDOR.json` next to them records the source commit. `dist/` is committed because installed plugins are plain folder copies.

## License

MIT
