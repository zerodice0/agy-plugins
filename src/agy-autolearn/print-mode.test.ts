import { describe, expect, test } from "bun:test";
import { type Proc, isPrintMode, readAncestors } from "./print-mode.ts";

const proc = (...argv: string[]): Proc => ({ argv });
const sh = proc("sh", "-c", "node ./dist/hook.mjs");

describe("isPrintMode", () => {
	test("print flags of agy --help, in every spelling", () => {
		for (const flags of [["-p", "hi"], ["--print", "hi"], ["--prompt", "hi"], ["--print=hi"], ["-p=hi"], ["-print", "hi"], ["--model", "m", "-p", "hi"], ["--output-format", "json", "--print", "x"]])
			expect(isPrintMode([sh, proc("/home/me/.local/bin/agy", ...flags)])).toBe(true);
	});
	test("an interactive agy is not print mode", () => {
		for (const flags of [[], ["-i", "hi"], ["--prompt-interactive", "hi"], ["--prompt-interactive=hi"], ["--continue"], ["--project", "p"]])
			expect(isPrintMode([sh, proc("agy", ...flags)])).toBe(false);
		// a prompt text that merely looks like a flag after `--`
		expect(isPrintMode([sh, proc("agy", "--", "-p")])).toBe(false);
	});
	test("agy is found by its executable too (a wrapper or a renamed binary)", () => {
		expect(isPrintMode([sh, { argv: ["node", "wrapper.js", "-p", "x"], exe: "/opt/antigravity/bin/agy-real" }])).toBe(true);
		expect(isPrintMode([sh, { argv: ["agy-cli", "-p", "x"], exe: "/usr/bin/agy" }])).toBe(true);
	});
	test("the nearest agy decides, and print flags of other programs do not count", () => {
		expect(isPrintMode([sh, proc("agy", "-i"), proc("agy", "-p", "x")])).toBe(false);
		expect(isPrintMode([sh, proc("some-tool", "-p", "x"), proc("agy")])).toBe(false);
		expect(isPrintMode([sh, proc("some-tool", "-p", "x")])).toBe(false);
	});
	test("no agy among the first ten ancestors, or none at all, is treated as a UI", () => {
		expect(isPrintMode([])).toBe(false);
		const far = [...Array.from({ length: 10 }, () => proc("bash")), proc("agy", "-p", "x")];
		expect(isPrintMode(far)).toBe(false);
		expect(isPrintMode(far.slice(1))).toBe(true);
	});
});

describe("readAncestors", () => {
	test("reads this process's parents from /proc, nearest first", () => {
		const list = readAncestors();
		if (!list.length) return; // no /proc on this platform
		expect(list[0].argv.length).toBeGreaterThan(0);
		expect(list.length).toBeLessThanOrEqual(10);
	});
	test("a pid that does not exist gives an empty list", () => {
		expect(readAncestors(2 ** 30)).toEqual([]);
	});
});
