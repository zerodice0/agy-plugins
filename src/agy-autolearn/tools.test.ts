import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { resolveTarget } from "./core.ts";
import { type Fixture, fixture } from "./testkit.ts";
import { lessonTools } from "./tools.ts";

let f: Fixture;
beforeEach(() => {
	f = fixture("tools");
});
afterEach(() => f.cleanup());

const call = async (name: string, args: Record<string, unknown>, project: string | null = f.project) => {
	const tool = lessonTools(async () => project ?? undefined).find((t) => t.name === name)!;
	const out = await tool.handler(args, new AbortController().signal);
	return typeof out === "string" ? out : out.text;
};
const add = (title: string, extra: Record<string, unknown> = {}) =>
	call("lesson_record", { action: "add", topic: "macos", title, body: "본문 첫 줄이다.\n둘째 줄이다.", description: "macOS", ...extra });

describe("project resolution (same rules as pi-autolearn)", () => {
	test("the default vault and folder apply to a project without a rule", () => {
		const t = resolveTarget(f.project);
		expect(t).toMatchObject({ kind: "on", vault: "notes", ruled: false, dir: path.join(f.vault, "agent-lessons") });
	});
	test("the first matching rule wins and carries its folder", () => {
		const other = path.join(f.root, "work-vault");
		fs.mkdirSync(other);
		f.writeConfig({
			vaults: { notes: f.vault, work: other },
			rules: [
				{ prefix: path.dirname(f.project), vault: "work", folder: "lessons" },
				{ prefix: f.project, vault: "notes" },
			],
		});
		expect(resolveTarget(f.project)).toMatchObject({ kind: "on", vault: "work", ruled: true, dir: path.join(other, "lessons") });
	});
	test("a stored `false` disables the project, a stored name overrides the default", () => {
		f.writeConfig({ projects: { [f.project]: false } });
		expect(resolveTarget(f.project)).toMatchObject({ kind: "off", reason: "이 프로젝트에서는 기록하지 않도록 설정됨" });
		const other = path.join(f.root, "other");
		fs.mkdirSync(other);
		f.writeConfig({ vaults: { notes: f.vault, other }, projects: { [f.project]: "other" } });
		expect(resolveTarget(f.project)).toMatchObject({ kind: "on", vault: "other" });
	});
	test("a subdirectory resolves to the repository root", () => {
		const sub = path.join(f.project, "src", "deep");
		fs.mkdirSync(sub, { recursive: true });
		f.writeConfig({ projects: { [f.project]: false } });
		expect(resolveTarget(sub).kind).toBe("off");
	});
	test("no vault chosen and an unreadable config are off with a reason", () => {
		f.writeConfig({ defaultVault: undefined });
		expect(resolveTarget(f.project)).toMatchObject({ kind: "off", reason: expect.stringContaining("vault를 고르지 않음") });
		fs.writeFileSync(f.config, "{ not json");
		expect(resolveTarget(f.project)).toMatchObject({ kind: "off", reason: expect.stringContaining("설정 파일을 읽을 수 없음") });
	});
});

describe("lesson tools", () => {
	test("record then search finds the lesson, with the project name in the meta line", async () => {
		expect(await add("키 이름")).toContain('Created topic and added lesson "키 이름" in topic "macos"');
		const found = await call("lesson_search", { query: "본문 첫" });
		expect(found).toContain("### macos › 키 이름");
		expect(found).toContain("proj");
		expect(found.startsWith("검색 방식: 단어 검색 (이유: 임베딩 서버 주소가 설정되지 않음)")).toBe(true);
	});
	test("`null` text for optional arguments counts as not given", async () => {
		await add("키 이름");
		expect(await call("lesson_search", { query: "", topic: "null" })).toContain("일치하는 교훈이 없습니다");
		expect(await call("lesson_search", { query: "본문", topic: "none", limit: "null" })).toContain("### macos › 키 이름");
	});
	test("a search before anything is recorded says so", async () => {
		expect(await call("lesson_search", { query: "아무거나" })).toBe("아직 기록된 교훈이 없습니다.");
	});
	test("text that looks like a secret is refused and nothing is written", async () => {
		await expect(add("비밀", { body: 'password = "Zx9!kQ7mPv2L" 로 접속한다.\n두 번째 줄.' })).rejects.toThrow(/secret/i);
		expect(fs.existsSync(path.join(f.vault, "agent-lessons", "topics", "macos.md"))).toBe(false);
	});
	test("a disabled project and an unknown project fail with a reason", async () => {
		f.writeConfig({ projects: { [f.project]: false } });
		await expect(call("lesson_search", { query: "x" })).rejects.toThrow("Lessons are off for this project: 이 프로젝트에서는 기록하지 않도록 설정됨");
		await expect(call("lesson_record", { action: "add", topic: "a", title: "b" })).rejects.toThrow("Lessons are off");
		await expect(call("lesson_search", { query: "x" }, null)).rejects.toThrow("Cannot tell which project");
	});
	test("invalid arguments are rejected", async () => {
		await expect(call("lesson_search", {})).rejects.toThrow("query must be a string");
		await expect(call("lesson_record", { action: "nope", topic: "a", title: "b" })).rejects.toThrow("action must be");
	});
});
