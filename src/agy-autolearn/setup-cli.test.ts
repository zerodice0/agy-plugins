import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { runSetup } from "./setup-cli.ts";
import { type Fixture, fixture } from "./testkit.ts";

let f: Fixture;
beforeEach(() => {
	f = fixture("setup");
});
afterEach(() => f.cleanup());

const run = (...argv: string[]) => runSetup(["--project", f.project, ...argv]);
const ok = async (...argv: string[]) => {
	const r = await run(...argv);
	expect(r.code).toBe(0);
	return r.out;
};
const refused = async (...argv: string[]) => {
	const r = await run(...argv);
	expect(r.code).toBe(1);
	return r.out;
};

describe("edits keep what they do not know", () => {
	test("unknown keys, odd entries and key order survive every kind of edit", async () => {
		const other = path.join(f.root, "other");
		fs.mkdirSync(other);
		f.writeConfig({
			futureKey: { nested: [1, 2, 3] },
			rules: [{ prefix: "~/a", vault: "notes", note: "kept" }, "not a rule", { prefix: "~/b", vault: "notes" }],
			projects: { "/elsewhere": false },
			lessonsDir: "/old",
		});
		await ok("set", "autoContinue", "on");
		await ok("set", "minToolCalls", "7");
		await ok("vaults", "add", "other", other);
		await ok("rules", "add", "~/c", "other", "--folder", "lessons", "--exclusive");
		await ok("rules", "set", "2", "vault", "other");
		await ok("project-vault", "none");
		await ok("topic", "my-topic");
		await ok("embedding", "notes", "off");
		const cfg = f.readConfig() as Record<string, any>;
		expect(cfg.futureKey).toEqual({ nested: [1, 2, 3] });
		expect(cfg.lessonsDir).toBe("/old");
		expect(cfg.projects).toEqual({ "/elsewhere": false, [f.project]: false });
		expect(cfg.rules[0]).toEqual({ prefix: "~/a", vault: "notes", note: "kept" });
		expect(cfg.rules[1]).toBe("not a rule");
		// rule numbers count the rules pi-autolearn reads, so #2 is `~/b`, not the stray string
		expect(cfg.rules[2]).toEqual({ prefix: "~/b", vault: "other" });
		expect(cfg.rules[3]).toEqual({ prefix: "~/c", vault: "other", folder: "lessons", exclusive: true });
		expect(cfg.autoContinue).toBe(true);
		expect(cfg.minToolCalls).toBe(7);
		expect(cfg.projectTopics).toEqual({ [f.project]: "my-topic" });
		expect(cfg.embeddingVaults).toEqual({ notes: false });
		expect(cfg.vaults).toEqual({ notes: f.vault, other });
	});

	test("a missing config is created; an invalid one is not overwritten", async () => {
		fs.rmSync(f.config);
		await ok("set", "enabled", "off");
		expect(f.readConfig()).toEqual({ enabled: false });
		fs.writeFileSync(f.config, "{ broken");
		await refused("set", "enabled", "on");
		expect(fs.readFileSync(f.config, "utf8")).toBe("{ broken");
	});
});

describe("validation", () => {
	test("values are checked like pi's setup screen", async () => {
		expect(await refused("set", "autoContinue", "maybe")).toContain("on 또는 off");
		expect(await refused("set", "minToolCalls", "-1")).toContain("정수");
		expect(await refused("set", "folder", "../x")).toContain("쓸 수 없습니다");
		expect(await refused("set", "host", "bad host")).toContain("쓸 수 없습니다");
		expect(await refused("set", "unknown", "x")).toContain("알 수 없는 설정");
		expect(await refused("topic", "None")).toContain("예약된");
		expect(await refused("topic", "Bad Topic")).toContain("형식");
		expect(await refused("vaults", "add", "none", f.vault)).toContain("예약");
		expect(await refused("vaults", "add", "notes", f.vault)).toContain("이미 있습니다");
		expect(await refused("vaults", "add", "new", "relative/path")).toContain("절대 경로");
		expect(await refused("vaults", "add", "new", path.join(f.root, "missing"))).toContain("찾을 수 없습니다");
		expect(await refused("rules", "add", "relative", "notes")).toContain("절대 경로");
		expect(await refused("rules", "remove", "3")).toContain("없습니다");
		expect(await refused("project-vault", "ghost")).toContain("고를 수 있는 vault가 아닙니다");
		expect(await refused("embedding", "ghost", "off")).toContain("알 수 없는 vault");
		expect((await runSetup(["--project", f.project, "frobnicate"])).code).toBe(2);
	});

	test("a duplicate rule prefix, spelled differently, is refused", async () => {
		await ok("rules", "add", f.root + "/work", "notes");
		expect(await refused("rules", "add", f.root + "/work/", "notes")).toContain("이미 있습니다");
	});

	test("a project whose vault a rule decides cannot be changed per project", async () => {
		await ok("rules", "add", path.dirname(f.project), "notes");
		expect(await refused("project-vault", "none")).toContain("규칙");
	});

	test("setting back to defaults removes the keys", async () => {
		await ok("set", "folder", "lessons");
		await ok("set", "folder", "default");
		await ok("project-vault", "none");
		await ok("project-vault", "default");
		await ok("topic", "x");
		await ok("topic", "default");
		await ok("default-vault", "clear");
		const cfg = f.readConfig() as Record<string, any>;
		expect(cfg.folder).toBeUndefined();
		expect(cfg.projects).toEqual({});
		expect(cfg.projectTopics).toEqual({});
		expect(cfg.defaultVault).toBeUndefined();
	});
});

describe("status", () => {
	test("reports the project's vault, folder and what decides it", async () => {
		const out = await ok("status");
		expect(out).toContain(`config: ${f.config}`);
		expect(out).toContain(`project: ${f.project}`);
		expect(out).toContain(`vault: notes (${f.vault})`);
		expect(out).toContain(`lessons folder: ${path.join(f.vault, "agent-lessons")}`);
		expect(out).toContain("default vault: notes");
		expect(out).toContain("embedding: 서버 주소가 설정되지 않음");
	});
	test("says why lessons are off and warns about shadowed rules", async () => {
		await ok("project-vault", "none");
		await ok("rules", "add", "/zzz/a", "notes");
		await ok("rules", "add", "/zzz/a/b", "notes");
		const out = await ok("status");
		expect(out).toContain("off: 이 프로젝트에서는 기록하지 않도록 설정됨");
		expect(out).toContain("경고: 규칙 #2");
	});
});

describe("embedding-server", () => {
	test("sets the server in embedding.json and keeps other keys", async () => {
		fs.writeFileSync(path.join(f.agent, "embedding.json"), JSON.stringify({ mode: "off", extra: 1 }));
		await ok("embedding-server", "set", "127.0.0.1:18765");
		const raw = JSON.parse(fs.readFileSync(path.join(f.agent, "embedding.json"), "utf8"));
		expect(raw).toMatchObject({ mode: "on", url: "http://127.0.0.1:18765", extra: 1 });
		expect(await refused("embedding-server", "set", "ftp://x")).toContain("http(s)");
	});
});
