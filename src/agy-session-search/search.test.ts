import { beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { createEmbeddingApi } from "./embedding.ts";
import { fakeEmbedding, step, tempDir, writePiIndex, writeSummaries, writeTranscript } from "./fixtures.ts";
import { loadConfig } from "./config.ts";
import { lookupConversations } from "./conversations.ts";
import { type AgySources, runPass } from "./indexer.ts";
import { searchSessions, type Source } from "./search.ts";

const NOW = Date.parse("2026-12-01T05:00:00Z");
let dir: string;
let src: AgySources;
let index: string;

beforeEach(() => {
	dir = tempDir("search");
	index = path.join(dir, "index");
	src = { brainDir: path.join(dir, "brain"), summariesDb: path.join(dir, "summaries.db"), hookRecords: path.join(dir, "conversations") };
	step.reset();
});

const turn = (q: string, a: string) => [step.user(q), step.model(a)];
const agy: Source = { origin: "agy", dir: "" };

async function build(embedding = fakeEmbedding()) {
	writeSummaries(src.summariesDb, [
		{ id: "alpha1", title: "Tuning alpha", workspaces: ["/work/alpha"] },
		{ id: "alpha2", workspaces: ["/work/alpha/service"] },
		{ id: "beta1", workspaces: ["/work/beta"] },
	]);
	writeTranscript(src.brainDir, "alpha1", turn("why is the sqlite database slow in alpha", "alpha database needs an index on user_id"));
	writeTranscript(src.brainDir, "alpha2", turn("service listens on port 48123", "the alpha service socket port is configured in service.toml"));
	writeTranscript(src.brainDir, "beta1", turn("why is the sqlite database slow in beta", "beta database needs vacuum"));
	await runPass(index, src, { embedding, now: () => NOW });
	agy.dir = index;
}
const find = (query: string, opts: Partial<Parameters<typeof searchSessions>[1]> = {}, limit?: number) =>
	searchSessions({ query, limit }, { sources: [agy], conversations: (ids) => lookupConversations(src, ids), ...opts });

describe("project scoping", () => {
	test("current project only; a workspace inside the project and the project inside a workspace both count", async () => {
		await build();
		const alpha = await find("sqlite database slow", { projects: ["/work/alpha"], embedding: fakeEmbedding() });
		expect(alpha.text).toContain("/work/alpha");
		expect(alpha.text).not.toContain("/work/beta");
		expect(alpha.text).toContain("제목: Tuning alpha");
		expect(alpha.text).toContain("[agy]");
		const service = await find("alpha service", { projects: ["/work/alpha/service/src"] });
		expect(service.text).toContain("service.toml");
		expect(service.text).not.toContain("beta database");
	});

	test("no project means every project, and the other project's text stays out of a scoped result", async () => {
		await build();
		const all = await find("database", { embedding: undefined });
		expect(all.returned).toBe(2);
		expect(all.text).toContain("범위: 전체 프로젝트");
		const beta = await find("database", { projects: ["/work/beta"] });
		expect(beta.returned).toBe(1);
		expect(beta.text).not.toContain("alpha database");
		const none = await find("database", { projects: ["/work/elsewhere"] });
		expect(none.returned).toBe(0);
	});

	test("an exact identifier is found by word search and the limit is honoured", async () => {
		await build();
		const r = await find("48123");
		expect(r.text).toContain("port 48123");
		expect((await find("database", {}, 1)).returned).toBe(1);
	});
});

describe("embedding server", () => {
	test("meaning search joins the word search when the server answers", async () => {
		await build();
		const r = await find("postgres storage", { embedding: fakeEmbedding(), projects: ["/work/alpha"] });
		expect(r.mode).toBe("hybrid");
		expect(r.text).toContain("검색 방식: 의미 검색 + 단어 검색 (fake)");
		expect(r.text).toContain("alpha database needs an index");
	});

	test("with the server down the word search answers alone and says why", async () => {
		await build();
		const r = await find("vacuum", { embedding: fakeEmbedding({ down: true }) });
		expect(r.mode).toBe("lexical");
		expect(r.reason).toContain("임베딩 서버를 쓸 수 없음");
		expect(r.text).toContain("검색 방식: 단어 검색");
		expect(r.text).toContain("beta database needs vacuum");
	});

	test("a real client pointed at a closed port falls back to word search without throwing", async () => {
		await build();
		const configDir = tempDir("embedding-config");
		fs.writeFileSync(path.join(configDir, "embedding.json"), JSON.stringify({ mode: "on", url: "http://127.0.0.1:1", timeoutMs: 500 }));
		const r = await find("vacuum", { embedding: createEmbeddingApi(() => configDir) });
		expect(r.mode).toBe("lexical");
		expect(r.text).toContain("beta database needs vacuum");
		const unset = await find("vacuum", { embedding: createEmbeddingApi(() => tempDir("no-config")) });
		expect(unset.reason).toContain("서버 주소가 설정되지 않음");
	});

	test("an empty query and an empty index answer without searching", async () => {
		agy.dir = path.join(dir, "nothing");
		expect((await find("  ")).text).toContain("비어 있습니다");
		expect((await find("anything")).text).toContain("아직 색인된 세션이 없습니다");
	});
});

describe("includePi", () => {
	const piChunks = [
		{ id: "p1", file: "/home/u/.pi/agent/sessions/work/s1.jsonl", cwd: "/work/alpha", text: "사용자: pi session about the sqlite database in alpha\n어시스턴트: pi answer about vacuum" },
		{ id: "p2", file: "/home/u/.pi/agent/sessions/other/s2.jsonl", cwd: "/work/other", text: "사용자: pi session about the sqlite database elsewhere" },
	];
	const snapshot = (piDir: string) => {
		const file = path.join(piDir, "index.sqlite");
		return createHash("sha256").update(fs.readFileSync(file)).digest("hex");
	};

	test("off by default; on adds pi results labelled [pi] without changing the pi index", async () => {
		await build();
		const piDir = path.join(dir, "pi-index");
		await writePiIndex(piDir, piChunks);
		const before = snapshot(piDir);
		const files = fs.readdirSync(piDir).sort();

		expect(loadConfig(dir).includePi).toBe(false);
		const off = await find("sqlite database", { projects: ["/work/alpha"] });
		expect(off.text).not.toContain("[pi]");
		expect(off.byOrigin.pi).toBe(0);

		const on = await find("sqlite database", { sources: [agy, { origin: "pi", dir: piDir }], projects: ["/work/alpha"], embedding: fakeEmbedding() });
		expect(on.byOrigin.pi).toBe(1);
		expect(on.byOrigin.agy).toBeGreaterThan(0);
		expect(on.text).toContain("[pi]");
		expect(on.text).toContain("[agy]");
		expect(on.text).toContain("출처: agy+pi");
		expect(on.text).not.toContain("elsewhere");

		expect(snapshot(piDir)).toBe(before);
		expect(fs.readdirSync(piDir).sort()).toEqual(files);
	});

	test("a missing pi index is not an error", async () => {
		await build();
		const r = await find("vacuum", { sources: [agy, { origin: "pi", dir: path.join(dir, "no-pi") }] });
		expect(r.byOrigin.agy).toBe(1);
	});

	test("config file", () => {
		const data = tempDir("config");
		fs.writeFileSync(path.join(data, "config.json"), JSON.stringify({ includePi: true, piAgentDir: "/x/pi" }));
		expect(loadConfig(data)).toMatchObject({ includePi: true, piAgentDir: "/x/pi" });
		fs.writeFileSync(path.join(data, "config.json"), '{"includePi":"yes"}');
		expect(loadConfig(data)).toMatchObject({ includePi: false, invalid: expect.stringContaining("includePi") });
	});
});
