import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { type Io, lineDiff, run } from "./installer.ts";

const root = path.resolve(import.meta.dir, "../../.test-tmp/quota-installer");
let dir: string;
let source: string;
let out: string[];
let err: string[];
const io: Io = { out: (l) => out.push(l), err: (l) => err.push(l), now: () => new Date(2026, 11, 18, 9, 5, 7) };
const settings = () => path.join(dir, "settings.json");
const read = () => JSON.parse(fs.readFileSync(settings(), "utf8"));
const backups = () => fs.readdirSync(dir).filter((f) => f.includes(".bak-"));

beforeEach(() => {
	fs.rmSync(root, { recursive: true, force: true });
	dir = path.join(root, "cfg");
	source = path.join(root, "dist");
	fs.mkdirSync(dir, { recursive: true });
	fs.mkdirSync(source, { recursive: true });
	fs.writeFileSync(path.join(source, "statusline.mjs"), "// bundle\n");
	out = [];
	err = [];
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe("install", () => {
	test("adds statusLine, keeps every other key and indent, backs up, copies the bundle", () => {
		fs.writeFileSync(settings(), JSON.stringify({ trustedWorkspaces: ["/x"], usageIndicators: ["context"] }, null, 4));
		expect(run(["install", "--settings", settings()], source, io)).toBe(0);
		const after = read();
		expect(after.trustedWorkspaces).toEqual(["/x"]);
		expect(after.usageIndicators).toEqual(["context"]);
		expect(after.statusLine.type).toBe("command");
		expect(after.statusLine.stack_with_default).toBe(true);
		expect(after.statusLine.command).toContain(path.join(dir, "agy-plugins", "statusline", "statusline.mjs"));
		expect(fs.readFileSync(settings(), "utf8")).toContain('\n    "trustedWorkspaces"');
		expect(backups()).toEqual(["settings.json.bak-20261218-090507"]);
		expect(JSON.parse(fs.readFileSync(path.join(dir, `settings.json.bak-20261218-090507`), "utf8")).statusLine).toBeUndefined();
		expect(fs.readFileSync(path.join(dir, "agy-plugins", "statusline", "statusline.mjs"), "utf8")).toBe("// bundle\n");
	});

	test("dry run prints a diff and writes nothing", () => {
		fs.writeFileSync(settings(), '{\n  "a": 1\n}\n');
		expect(run(["install", "--dry-run", "--settings", settings()], source, io)).toBe(0);
		expect(out.join("\n")).toMatch(/^\+ .*"statusLine"/m);
		expect(fs.readFileSync(settings(), "utf8")).toBe('{\n  "a": 1\n}\n');
		expect(backups()).toEqual([]);
		expect(fs.existsSync(path.join(dir, "agy-plugins"))).toBe(false);
	});

	test("a foreign statusLine needs --force; invalid JSON is never overwritten", () => {
		fs.writeFileSync(settings(), JSON.stringify({ statusLine: { type: "command", command: "~/mine.sh" } }));
		expect(run(["install", "--settings", settings()], source, io)).toBe(1);
		expect(read().statusLine.command).toBe("~/mine.sh");
		expect(run(["install", "--force", "--settings", settings()], source, io)).toBe(0);
		expect(read().statusLine.command).toContain("statusline.mjs");

		fs.writeFileSync(settings(), "{ nope");
		expect(run(["install", "--settings", settings()], source, io)).toBe(1);
		expect(fs.readFileSync(settings(), "utf8")).toBe("{ nope");
	});

	test("creates settings.json when missing and --no-stack replaces the built-in line", () => {
		expect(run(["install", "--no-stack", "--settings", settings()], source, io)).toBe(0);
		expect(read().statusLine.stack_with_default).toBeUndefined();
		expect(backups()).toEqual([]);
	});

	test("installing twice is a no-op for settings", () => {
		expect(run(["install", "--settings", settings()], source, io)).toBe(0);
		out = [];
		expect(run(["install", "--settings", settings()], source, io)).toBe(0);
		expect(out.join("\n")).toContain("already up to date");
		expect(backups()).toEqual([]);
	});
});

describe("uninstall", () => {
	test("removes only our statusLine and the copied bundle", () => {
		fs.writeFileSync(settings(), JSON.stringify({ keep: true }));
		run(["install", "--settings", settings()], source, io);
		expect(run(["uninstall", "--settings", settings()], source, io)).toBe(0);
		expect(read()).toEqual({ keep: true });
		expect(fs.existsSync(path.join(dir, "agy-plugins", "statusline"))).toBe(false);
		expect(backups().length).toBe(2);
	});

	test("leaves someone else's statusLine alone", () => {
		fs.writeFileSync(settings(), JSON.stringify({ statusLine: { command: "~/mine.sh" } }));
		expect(run(["uninstall", "--settings", settings()], source, io)).toBe(1);
		expect(read().statusLine.command).toBe("~/mine.sh");
	});
});

test("lineDiff marks only changed lines", () => {
	expect(lineDiff("a\nb\nc", "a\nB\nc")).toBe("  a\n- b\n+ B\n  c");
});
