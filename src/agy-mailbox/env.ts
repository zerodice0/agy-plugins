// Process environment helpers: where Herdr's variables come from, which process is "the agy session",
// and which mailbox backend a session uses.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { hamAvailable } from "./vendor/pi-mailbox/src/ham.ts";

export type Backend = "ham" | "local";

const HERDR_VARS = ["HERDR_ENV", "HERDR_SOCKET_PATH", "HERDR_PANE_ID", "HERDR_BIN_PATH"];
const SHELLS = ["sh", "bash", "dash", "zsh", "fish", "ash"];

/** Parent pid and command name of `pid`, from /proc (Linux). Undefined elsewhere or once the process is gone. */
function procInfo(pid: number): { ppid: number; comm: string } | undefined {
	try {
		const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
		// The command name is parenthesised and may itself contain spaces or parentheses.
		const open = stat.indexOf("("), close = stat.lastIndexOf(")");
		const ppid = Number(stat.slice(close + 2).split(" ")[1]);
		return Number.isSafeInteger(ppid) ? { ppid, comm: stat.slice(open + 1, close) } : undefined;
	} catch {
		return undefined;
	}
}

/**
 * The agy process: hooks run through `sh -c` while MCP servers are direct children, so the first
 * non-shell ancestor is the same process for both. Without /proc this is simply the parent.
 */
export function hostPid(): number {
	let pid = process.ppid;
	for (let depth = 0; depth < 4; depth++) {
		const info = procInfo(pid);
		if (!info || !SHELLS.includes(info.comm)) return pid;
		pid = info.ppid;
	}
	return process.ppid;
}

/**
 * Herdr identifies the calling pane from process ancestry, but the vendored HAM helpers also read
 * HERDR_* from the environment. If agy scrubbed them from a hook or MCP child, take them from the
 * nearest ancestor that still has them. Only HERDR_* values are read.
 */
export function adoptHerdrEnv(env: NodeJS.ProcessEnv = process.env): void {
	if (HERDR_VARS.every((name) => env[name])) return;
	let pid = process.ppid;
	for (let depth = 0; depth < 12 && pid > 1; depth++) {
		try {
			for (const entry of fs.readFileSync(`/proc/${pid}/environ`, "utf8").split("\0")) {
				const eq = entry.indexOf("=");
				const name = entry.slice(0, eq);
				if (eq > 0 && HERDR_VARS.includes(name) && !env[name]) env[name] = entry.slice(eq + 1);
			}
		} catch {
			// not readable (other user, no /proc)
		}
		if (HERDR_VARS.every((name) => env[name])) return;
		const info = procInfo(pid);
		if (!info) return;
		pid = info.ppid;
	}
}

/** Same choice as pi-mailbox: HAM inside Herdr when its plugin is installed, otherwise the local mailbox. */
export async function chooseBackend(env: NodeJS.ProcessEnv = process.env): Promise<Backend> {
	const choice = (env.AGY_MAILBOX_BACKEND || env.PI_MAILBOX_BACKEND || "auto").toLowerCase();
	if (choice === "ham" || choice === "local") return choice;
	return (await hamAvailable(env)) ? "ham" : "local";
}

/** HAM's ledger directory (where per-terminal bell files live), resolved like HAM itself does. */
export function ledgerDirectory(env: NodeJS.ProcessEnv = process.env): string {
	if (env.HERDR_AGENT_LEDGER_DIR) return path.resolve(env.HERDR_AGENT_LEDGER_DIR.replace(/^~(?=\/)/, os.homedir()));
	const home = env.HOME || os.homedir();
	return path.join(env.XDG_STATE_HOME || path.join(home, ".local", "state"), "herdr-agent-messenger", "ledger");
}

export function expandHome(file: string): string {
	return file.replace(/^~(?=\/)/, os.homedir());
}
