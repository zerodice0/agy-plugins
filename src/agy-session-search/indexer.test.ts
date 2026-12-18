import { beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { fakeEmbedding, step, tempDir, writeSummaries, writeTranscript } from "./fixtures.ts";
import { type AgySources, indexTranscripts, listTranscripts, runPass } from "./indexer.ts";
import { openForWrite } from "./vendor/pi-session-search/store.ts";
import { recordConversation } from "./conversations.ts";

const NOW = Date.parse("2026-12-01T05:00:00Z");
let dir: string;
let src: AgySources;
let index: string;

beforeEach(() => {
	dir = tempDir("indexer");
	index = path.join(dir, "index");
	src = { brainDir: path.join(dir, "brain"), summariesDb: path.join(dir, "summaries.db"), hookRecords: path.join(dir, "conversations") };
	step.reset();
});

const turn = (q: string, a: string) => [step.user(q), step.model(a)];

async function index1(opts: Parameters<typeof indexTranscripts>[2] = {}) {
	const store = openForWrite(index);
	try {
		return await indexTranscripts(store, src, { now: () => NOW, ...opts });
	} finally {
		store.close();
	}
}

describe("incremental indexing", () => {
	test("unchanged transcripts are skipped, a grown one is read again and only new chunks are added", async () => {
		writeSummaries(src.summariesDb, [{ id: "c1", workspaces: ["/work/alpha"] }, { id: "c2", workspaces: ["/work/beta"] }]);
		writeTranscript(src.brainDir, "c1", turn("first alpha question", "first alpha answer"));
		writeTranscript(src.brainDir, "c2", turn("beta question here", "beta answer here"));
		expect(await index1()).toMatchObject({ files: 2, parsed: 2, added: 2 });
		expect(await index1()).toMatchObject({ parsed: 0, added: 0 });

		writeTranscript(src.brainDir, "c1", turn("second alpha question", "second alpha answer"), { append: true });
		expect(await index1()).toMatchObject({ parsed: 1, added: 1 });
	});

	test("a transcript touched within the settle time waits", async () => {
		writeSummaries(src.summariesDb, [{ id: "c1", workspaces: ["/work/alpha"] }]);
		writeTranscript(src.brainDir, "c1", turn("recent question text", "recent answer text"), { mtime: new Date(NOW - 30_000) });
		expect(await index1()).toMatchObject({ parsed: 0, deferred: 1 });
		expect(await index1({ now: () => NOW + 5 * 60_000 })).toMatchObject({ parsed: 1, deferred: 0 });
	});

	test("an unknown workspace waits for the summary database or the hook record", async () => {
		writeSummaries(src.summariesDb, []);
		const file = writeTranscript(src.brainDir, "c9", turn("question without workspace", "answer without workspace"), { mtime: new Date(NOW - 10 * 60_000) });
		expect(await index1()).toMatchObject({ parsed: 0, deferred: 1 });
		recordConversation(src.hookRecords, "c9", ["/work/gamma"]);
		expect(await index1()).toMatchObject({ parsed: 1 });
		expect(listTranscripts(src.brainDir)[0].file).toBe(file);
		// Hours later a transcript with no workspace anywhere is indexed without one.
		writeTranscript(src.brainDir, "c8", turn("orphan question text", "orphan answer text"), { mtime: new Date(NOW - 3 * 3600_000) });
		expect(await index1()).toMatchObject({ parsed: 1 });
	});
});

describe("background pass", () => {
	test("indexes, embeds the new chunks, and leaves nothing to do the second time", async () => {
		writeSummaries(src.summariesDb, [{ id: "c1", workspaces: ["/work/alpha"] }]);
		writeTranscript(src.brainDir, "c1", turn("how to tune the sqlite database", "use WAL mode for the database"));
		const embedding = fakeEmbedding();
		const first = await runPass(index, src, { embedding, now: () => NOW });
		expect(first).toMatchObject({ locked: true, index: { parsed: 1, added: 1 }, embedded: 1 });
		const second = await runPass(index, src, { embedding, now: () => NOW });
		expect(second.locked).toBe(true);
		expect(second.index).toBeUndefined();
		expect(fs.existsSync(path.join(index, "writer.lock"))).toBe(false);
	});

	test("with the embedding server down the index still gets the word entries and no vectors", async () => {
		writeSummaries(src.summariesDb, [{ id: "c1", workspaces: ["/work/alpha"] }]);
		writeTranscript(src.brainDir, "c1", turn("question about sockets", "answer about sockets"));
		const summary = await runPass(index, src, { embedding: fakeEmbedding({ down: true }), now: () => NOW });
		expect(summary.index?.added).toBe(1);
		expect(summary.embedded).toBe(0);
	});
});
