// Installs the statusline into agy's settings.json. agy cannot load a statusLine from a plugin, so this edits
// the user's settings: backup first, touch only the `statusLine` key, and copy the bundle to a stable folder so
// the repo checkout may move or be deleted afterwards.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface Io {
	out(line: string): void;
	err(line: string): void;
	now(): Date;
}

const nodeIo: Io = { out: (l) => console.log(l), err: (l) => console.error(l), now: () => new Date() };

const BUNDLE = "statusline.mjs";
/** Fragment that identifies a statusLine command written by this installer, whatever the destination root. */
const MARK = `agy-plugins/statusline/${BUNDLE}`;
const USAGE = `Usage: node install.mjs <install|uninstall> [options]
  --settings <path>  settings file (default ~/.gemini/antigravity-cli/settings.json)
  --dest <dir>       where the bundle is copied (default <settings dir>/agy-plugins/statusline)
  --dry-run          print the diff, change nothing
  --no-stack         replace agy's built-in status line instead of stacking below it
  --force            overwrite or remove a statusLine this installer did not write`;

export interface Options {
	command: "install" | "uninstall";
	settings: string;
	dest: string;
	dryRun: boolean;
	stack: boolean;
	force: boolean;
}

export function parseArgs(argv: string[], home = os.homedir()): Options | string {
	const [command, ...rest] = argv;
	if (command !== "install" && command !== "uninstall") return USAGE;
	let settings = path.join(home, ".gemini", "antigravity-cli", "settings.json");
	let dest: string | undefined;
	const o = { dryRun: false, stack: true, force: false };
	for (let i = 0; i < rest.length; i++) {
		const a = rest[i];
		if (a === "--settings" || a === "--dest") {
			const v = rest[++i];
			if (!v) return `${a} needs a value\n${USAGE}`;
			if (a === "--settings") settings = path.resolve(v);
			else dest = path.resolve(v);
		} else if (a === "--dry-run") o.dryRun = true;
		else if (a === "--no-stack") o.stack = false;
		else if (a === "--force") o.force = true;
		else return `unknown option ${a}\n${USAGE}`;
	}
	return { command, settings, dest: dest ?? path.join(path.dirname(settings), "agy-plugins", "statusline"), ...o };
}

/** Minimal line diff (LCS) with two lines of context, enough to review a settings.json change. */
export function lineDiff(before: string, after: string): string {
	const a = before.split("\n");
	const b = after.split("\n");
	const lcs = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
	for (let i = a.length - 1; i >= 0; i--)
		for (let j = b.length - 1; j >= 0; j--) lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
	const ops: { t: " " | "-" | "+"; s: string }[] = [];
	let i = 0;
	let j = 0;
	while (i < a.length || j < b.length) {
		if (i < a.length && j < b.length && a[i] === b[j]) ops.push({ t: " ", s: a[i++] }), j++;
		else if (i < a.length && (j === b.length || lcs[i + 1][j] >= lcs[i][j + 1])) ops.push({ t: "-", s: a[i++] });
		else ops.push({ t: "+", s: b[j++] });
	}
	const keep = ops.map((op, k) => op.t !== " " || ops.slice(Math.max(0, k - 2), k + 3).some((x) => x.t !== " "));
	const lines: string[] = [];
	ops.forEach((op, k) => {
		if (keep[k]) lines.push(`${op.t} ${op.s}`);
		else if (lines.at(-1) !== "…") lines.push("…");
	});
	return lines.join("\n");
}

function indentOf(text: string): string | number {
	return /^([ \t]+)"/m.exec(text)?.[1] ?? 2;
}

const quote = (p: string) => `"${p.replace(/(["\\$`])/g, "\\$1")}"`;

function stamp(d: Date): string {
	const p = (n: number) => String(n).padStart(2, "0");
	return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function backupPath(file: string, now: Date): string {
	let target = `${file}.bak-${stamp(now)}`;
	for (let n = 1; fs.existsSync(target); n++) target = `${file}.bak-${stamp(now)}-${n}`;
	return target;
}

const isOurs = (statusLine: unknown, command: string) => {
	const c = (statusLine as { command?: unknown } | undefined)?.command;
	return typeof c === "string" && (c === command || c.replaceAll("\\", "/").includes(MARK));
};

export function run(argv: string[], sourceDir: string, io: Io = nodeIo): number {
	const parsed = parseArgs(argv);
	if (typeof parsed === "string") {
		io.err(parsed);
		return 2;
	}
	const { settings, dest } = parsed;
	const existed = fs.existsSync(settings);
	const raw = existed ? fs.readFileSync(settings, "utf8") : "";
	let json: Record<string, unknown>;
	try {
		const value = raw.trim() ? JSON.parse(raw) : {};
		if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("top level is not an object");
		json = value as Record<string, unknown>;
	} catch (e) {
		io.err(`Refusing to touch ${settings}: not valid JSON (${(e as Error).message}).`);
		return 1;
	}
	const command = `node ${quote(path.join(dest, BUNDLE))}`;
	const current = json.statusLine;
	const next = { ...json };

	if (parsed.command === "install") {
		if (current !== undefined && !isOurs(current, command) && !parsed.force) {
			io.err("settings.json already has a statusLine that this installer did not write; rerun with --force to replace it (a backup is made).");
			return 1;
		}
		next.statusLine = { type: "command", command, ...(parsed.stack ? { stack_with_default: true } : {}) };
	} else {
		if (current === undefined) {
			io.out("No statusLine in settings.json; nothing to remove.");
			return 0;
		}
		if (!isOurs(current, command) && !parsed.force) {
			io.err("The statusLine in settings.json was not written by this installer; leaving it (use --force to remove it anyway).");
			return 1;
		}
		delete next.statusLine;
	}

	const text = `${JSON.stringify(next, null, indentOf(raw))}\n`;
	const changed = text !== raw;
	if (changed) io.out(lineDiff(raw, text));
	else io.out("settings.json already up to date.");
	if (parsed.dryRun) {
		io.out(`(dry run: nothing written${parsed.command === "install" ? `; would copy ${BUNDLE} to ${dest}` : `; would remove ${dest}`})`);
		return 0;
	}

	if (changed) {
		if (existed) {
			const backup = backupPath(settings, io.now());
			fs.copyFileSync(settings, backup);
			io.out(`Backup: ${backup}`);
		}
		fs.mkdirSync(path.dirname(settings), { recursive: true });
		const tmp = `${settings}.${process.pid}.tmp`;
		fs.writeFileSync(tmp, text);
		fs.renameSync(tmp, settings);
	}
	if (parsed.command === "install") {
		fs.mkdirSync(dest, { recursive: true });
		fs.copyFileSync(path.join(sourceDir, BUNDLE), path.join(dest, BUNDLE));
		io.out(`Installed ${path.join(dest, BUNDLE)}`);
	} else {
		fs.rmSync(dest, { recursive: true, force: true });
		io.out(`Removed statusLine and ${dest}`);
	}
	return 0;
}
