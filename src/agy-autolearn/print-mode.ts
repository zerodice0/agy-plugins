// pi only starts capture and tidy turns when a UI can show them (`ctx.hasUI`); its print mode never does. agy's
// Stop event does not say how agy was started, so the hook looks at the agy process above it.
import fs from "node:fs";
import path from "node:path";

export interface Proc {
	/** The process's command line. */
	argv: string[];
	/** Its executable with symlinks resolved, when known. */
	exe?: string;
}

/** `agy --help`: `--print`, its alias `--prompt`, and `-p`. (`--prompt-interactive` and `-i` keep the UI.) */
const PRINT_FLAGS = new Set(["p", "print", "prompt"]);
const MAX_LEVELS = 10;

const isAgy = (p: Proc) => path.basename(p.argv[0] ?? "") === "agy" || (p.exe !== undefined && (path.basename(p.exe) === "agy" || p.exe.includes("antigravity")));

/**
 * Whether the nearest agy among `ancestors` (nearest first) was started in print mode. No agy ancestor counts as
 * not print mode: the hook then behaves as in a UI session.
 */
export function isPrintMode(ancestors: Proc[]): boolean {
	const agy = ancestors.slice(0, MAX_LEVELS).find(isAgy);
	if (!agy) return false;
	for (const arg of agy.argv.slice(1)) {
		if (arg === "--") return false;
		const m = /^--?([^=]+)(?:=.*)?$/.exec(arg);
		if (m && PRINT_FLAGS.has(m[1])) return true;
	}
	return false;
}

/** The hook process's ancestors from /proc, nearest first; empty where /proc does not exist. */
export function readAncestors(pid = process.pid): Proc[] {
	const out: Proc[] = [];
	try {
		let at = pid;
		for (let i = 0; i < MAX_LEVELS; i++) {
			// Field 4 of /proc/<pid>/stat, after the command name, which may itself contain spaces and parentheses.
			const stat = fs.readFileSync(`/proc/${at}/stat`, "utf8");
			const parent = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
			if (!Number.isInteger(parent) || parent <= 1) break;
			at = parent;
			const argv = fs.readFileSync(`/proc/${at}/cmdline`, "utf8").split("\0");
			if (argv.at(-1) === "") argv.pop();
			let exe: string | undefined;
			try {
				exe = fs.readlinkSync(`/proc/${at}/exe`);
			} catch {
				// not ours to read
			}
			out.push({ argv, exe });
		}
	} catch {
		// no /proc: nothing is known
	}
	return out;
}
