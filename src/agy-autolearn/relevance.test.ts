import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import path from "node:path";
import { createEmbeddingApi } from "./core.ts";
import { meaningHits, userText, wordHits } from "./relevance.ts";
import { type Fixture, fixture } from "./testkit.ts";
import { type Note, readNotes } from "./vendor/pi-autolearn/lessons.ts";
import type { EmbeddingApi, EmbeddingInfo } from "./vendor/pi-embedding-gemma2/link/embedding-link.ts";
import { lessonDocs, writeVectors } from "./vendor/pi-autolearn/semantic.ts";
import { lessonTools } from "./tools.ts";

const lesson = (title: string, body = "본문이다.") => ({ title, meta: "", body });
const note = (topic: string, ...lessons: ReturnType<typeof lesson>[]): Note => ({ topic, description: "d", frontExtra: [], intro: "", lessons });

describe("wordHits", () => {
	const notes = [
		note("git-worktree", lesson("워크트리 삭제 전 브랜치 확인"), lesson("worktree 생성 위치 규칙")),
		note("macos", lesson("키체인 접근 권한 초기화"), lesson("시스템 설정 목록 정리")),
	];
	test("needs two of the lesson's title words, so one common word is not a match", () => {
		expect(wordHits(notes, "worktree 지울 때 주의할 점").map((h) => h.title)).toEqual([]);
		expect(wordHits(notes, "워크트리 삭제하기 전에 브랜치 확인 부탁").map((h) => h.title)).toEqual(["워크트리 삭제 전 브랜치 확인"]);
	});
	test("an unrelated prompt or an empty vault matches nothing", () => {
		expect(wordHits(notes, "오늘 날씨 알려줘")).toEqual([]);
		expect(wordHits([], "워크트리 삭제 전 브랜치 확인")).toEqual([]);
	});
});

describe("wordHits with English titles and long prompts", () => {
	const notes = [note("zebra-cache", lesson("Zebra cache invalidation needs a version key", "Bump the version key instead of deleting entries."))];
	const long =
		"Smoke test, do not modify any file. 1) Quote any lesson titles injected by a hook. 2) Call the lesson_search tool with query 'zebra cache invalidation' and report the titles. 3) Keep the answer short.";
	test("three title words in a long prompt are enough, though they are under half of the title's words", () => {
		expect(wordHits(notes, long).map((h) => h.title)).toEqual(["Zebra cache invalidation needs a version key"]);
	});
	test("two common words in a long prompt are not", () => {
		expect(wordHits(notes, "please clear the cache and bump the build number, then report")).toEqual([]);
		expect(wordHits(notes, "the zebra cache looks fine in the dashboard")).toEqual([]);
	});
});

describe("userText", () => {
	test("keeps only the request from agy's wrapper", () => {
		const wrapped = "<USER_REQUEST>\nfix the zebra cache\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is: 2026-12-18T12:38:24+09:00.\n</ADDITIONAL_METADATA>\n<USER_SETTINGS_CHANGE>changed</USER_SETTINGS_CHANGE>";
		expect(userText(wrapped)).toBe("fix the zebra cache");
	});
	test("an unclosed request, metadata without a request, and plain text", () => {
		expect(userText("<ADDITIONAL_METADATA>time</ADDITIONAL_METADATA>fix it")).toBe("fix it");
		expect(userText("fix it\n<USER_SETTINGS_CHANGE>changed")).toBe("fix it");
		expect(userText("  plain  ")).toBe("plain");
	});
});

describe("meaningHits", () => {
	let f: Fixture;
	beforeEach(() => {
		f = fixture("relevance");
	});
	afterEach(() => f.cleanup());

	const info: EmbeddingInfo = { model: "m", dim: 2, docFormat: "f", queryPrompt: "" };
	const api = (query: number[] | undefined): EmbeddingApi => {
		const real = createEmbeddingApi();
		return { ...real, embedQueries: async () => (query ? { vectors: [Float32Array.from(query)], info, ms: 1 } : undefined) };
	};
	const seed = async () => {
		const tool = lessonTools(async () => f.project).find((t) => t.name === "lesson_record")!;
		for (const title of ["첫째 교훈", "둘째 교훈"])
			await tool.handler({ action: "add", topic: "macos", title, body: `${title} 본문 줄 하나.\n줄 둘.`, description: "macOS", force: true }, new AbortController().signal);
		const dir = path.join(f.vault, "agent-lessons");
		return { dir, docs: lessonDocs(readNotes(dir), info) };
	};

	test("ranks cached vectors and keeps only those above the threshold", async () => {
		const { dir, docs } = await seed();
		writeVectors(dir, info, new Map([[docs[0].key, Float32Array.from([1, 0])], [docs[1].key, Float32Array.from([0, 1])]]));
		const hits = await meaningHits(dir, "질문", api([1, 0.1]), 500);
		expect(hits?.map((h) => h.title)).toEqual(["첫째 교훈"]);
		expect(hits?.[0].via).toBe("meaning");
		// a middling match (cosine 0.71) passes the default bar of 0.7 but not a stricter one from the environment
		expect((await meaningHits(dir, "질문", api([0.7, 0.7]), 500))?.length).toBe(2);
		process.env.AGY_AUTOLEARN_MIN_COSINE = "0.9";
		expect(await meaningHits(dir, "질문", api([0.7, 0.7]), 500)).toEqual([]);
	});

	test("answers undefined when the server is silent or a lesson has no vector yet", async () => {
		const { dir, docs } = await seed();
		expect(await meaningHits(dir, "질문", api(undefined), 500)).toBeUndefined();
		writeVectors(dir, info, new Map([[docs[0].key, Float32Array.from([1, 0])]]));
		expect(await meaningHits(dir, "질문", api([1, 0]), 500)).toBeUndefined();
	});
});
