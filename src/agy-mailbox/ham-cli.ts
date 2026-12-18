// Runs the HAM CLI (`python3 -m ham --cwd <cwd> cli ...`) from the current HAM plugin root, as pi-mailbox's
// vendored ham.ts does for the receiver protocol. HAM resolves the calling pane from process ancestry, so
// an agy hook or MCP child that descends from the pane's shell is recognised like any other agent.
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { findRoot, record } from "./vendor/pi-mailbox/src/ham.ts";
import { ReceiverError } from "./vendor/pi-mailbox/src/types.ts";

export const CLI_TIMEOUT_MS = 5000;

/** Plugin updates move the root, so a cached one is only trusted while its marker file exists; an explicit root is never cached. */
let cachedRoot: string | undefined;
async function hamRoot(): Promise<string> {
	if (!process.env.HERDR_AGENT_MESSENGER_ROOT && cachedRoot && fs.existsSync(path.join(cachedRoot, "ham", "__init__.py"))) return cachedRoot;
	return (cachedRoot = await findRoot());
}

/** One HAM CLI call; resolves with its JSON object, rejects with a ReceiverError carrying HAM's error code. */
export async function hamCli(cwd: string, args: string[], signal?: AbortSignal): Promise<Record<string, unknown>> {
	const phase = args.slice(0, 2).join(" ");
	const root = await hamRoot();
	const python = process.env.HERDR_AGENT_PYTHON || "python3";
	const { promise, resolve, reject } = Promise.withResolvers<Record<string, unknown>>();
	const child = execFile(
		python,
		["-m", "ham", "--cwd", cwd, "cli", ...args],
		{ cwd: root, env: process.env, timeout: CLI_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024, encoding: "utf8", signal },
		(error, stdout, stderr) => {
			let parsed: Record<string, unknown> | undefined;
			try {
				parsed = record(JSON.parse(stdout));
			} catch {
				// reported below
			}
			if (parsed?.error !== undefined) {
				const failure = record(parsed.error);
				return reject(new ReceiverError(String(failure.code ?? "cli_error"), String(failure.message ?? ""), phase));
			}
			if (error || !parsed) {
				const detail = (stderr.trim() || error?.message || "no JSON response").slice(-240);
				return reject(new ReceiverError(error ? "cli_exit" : "cli_invalid_json", detail, phase));
			}
			resolve(parsed);
		},
	);
	child.stdin?.end();
	return promise;
}
