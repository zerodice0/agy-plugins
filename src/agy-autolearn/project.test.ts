import { describe, expect, test } from "bun:test";
import type { McpServer } from "../shared/mcp.ts";
import { RootsTracker, eventDir, firstRoot, resolveProjectDir } from "./project.ts";

const NOW = 1_000_000_000_000;
const HOUR = 3_600_000;

describe("firstRoot", () => {
	test("takes the first file URI, decoding it", () => {
		expect(firstRoot({ roots: [{ uri: "https://x" }, { uri: "file:///home/me/my%20app" }, { uri: "file:///b" }] })).toBe("/home/me/my app");
	});
	test("nothing usable gives undefined", () => {
		expect(firstRoot({ roots: [] })).toBeUndefined();
		expect(firstRoot(null)).toBeUndefined();
		expect(firstRoot({ roots: [{ uri: 5 }] })).toBeUndefined();
	});
});

describe("resolveProjectDir", () => {
	const env = { PLUGIN_ROOT: "/plugins/agy-autolearn", HOME: "/home/me" };
	test("explicit override wins over roots", () => {
		expect(resolveProjectDir({ root: "/r", env: { ...env, AGY_AUTOLEARN_PROJECT: "/explicit" }, cwd: "/c" })).toBe("/explicit");
	});
	test("roots win over cwd", () => {
		expect(resolveProjectDir({ root: "/r", env, cwd: "/c/app" })).toBe("/r");
	});
	test("cwd is used unless it is the plugin folder, the home folder or /", () => {
		expect(resolveProjectDir({ env, cwd: "/c/app", published: {} })).toBe("/c/app");
		for (const cwd of ["/plugins/agy-autolearn", "/plugins/agy-autolearn/dist", "/home/me", "/"])
			expect(resolveProjectDir({ env, cwd, published: {} })).toBeUndefined();
	});
	test("a single recently published workspace is the last resort; two are ambiguous", () => {
		const cwd = "/plugins/agy-autolearn";
		expect(resolveProjectDir({ env, cwd, now: NOW, published: { "/a": NOW - HOUR } })).toBe("/a");
		expect(resolveProjectDir({ env, cwd, now: NOW, published: { "/a": NOW - HOUR, "/b": NOW - 2 * HOUR } })).toBeUndefined();
		expect(resolveProjectDir({ env, cwd, now: NOW, published: { "/a": NOW - 13 * HOUR } })).toBeUndefined();
	});
});

describe("eventDir", () => {
	test("cwd first, then the first workspace", () => {
		expect(eventDir({ cwd: "/c", workspacePaths: ["/w"] })).toBe("/c");
		expect(eventDir({ cwd: "", workspacePaths: ["/w"] })).toBe("/w");
		expect(eventDir({})).toBeUndefined();
	});
});

describe("RootsTracker", () => {
	const server = (answer: () => Promise<unknown>, roots = true) => {
		const calls: string[] = [];
		const s = { clientCapabilities: roots ? { roots: {} } : {}, request: (m: string) => (calls.push(m), answer()) } as unknown as McpServer;
		return { s, calls };
	};
	test("asks once, shares concurrent asks and caches until invalidated", async () => {
		const { s, calls } = server(async () => ({ roots: [{ uri: "file:///p" }] }));
		const t = new RootsTracker();
		expect(await Promise.all([t.current(s), t.current(s)])).toEqual(["/p", "/p"]);
		expect(await t.current(s)).toBe("/p");
		expect(calls).toEqual(["roots/list"]);
		t.invalidate();
		await t.current(s);
		expect(calls.length).toBe(2);
	});
	test("a failed ask is not repeated on every call", async () => {
		const { s, calls } = server(async () => {
			throw new Error("timeout");
		});
		const t = new RootsTracker();
		expect(await t.current(s)).toBeUndefined();
		expect(await t.current(s)).toBeUndefined();
		expect(calls.length).toBe(1);
	});
	test("a client without the roots capability is never asked", async () => {
		const { s, calls } = server(async () => ({}), false);
		expect(await new RootsTracker().current(s)).toBeUndefined();
		expect(calls).toEqual([]);
	});
});
