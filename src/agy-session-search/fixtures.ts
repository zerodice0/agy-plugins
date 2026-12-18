// Synthetic agy data for tests: transcripts, a summaries database and a pi-format index. No real conversations.
import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { openForWrite } from "./vendor/pi-session-search/store.ts";
import type { EmbeddingApi } from "./vendor/pi-embedding-gemma2/link/embedding-link.ts";

const root = path.join(path.dirname(new URL(import.meta.url).pathname), "..", "..", ".test-tmp");

export function tempDir(name: string): string {
	const dir = path.join(root, `${name}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`);
	fs.mkdirSync(dir, { recursive: true });
	return dir;
}

type Step = Record<string, unknown>;
let counter = 0;
const base = (source: string, type: string, extra: Step): Step => ({ step_index: counter++, source, type, status: "DONE", created_at: "2026-12-01T03:00:00Z", ...extra });

/** Step builders in the shape agy writes to transcript.jsonl. */
export const step = {
	reset: () => void (counter = 0),
	user: (text: string, source = "USER_EXPLICIT") =>
		base(source, "USER_INPUT", { content: `<USER_REQUEST>\n${text}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is: 2026-12-01T12:00:00+09:00.\n</ADDITIONAL_METADATA>` }),
	system: (text: string, source = "SYSTEM") => base(source, "SYSTEM_MESSAGE", { content: text }),
	model: (text?: string, calls?: { name: string; args: Record<string, string> }[], thinking?: string) =>
		base("MODEL", "PLANNER_RESPONSE", { model: "test-model", ...(text ? { content: text } : {}), ...(thinking ? { thinking } : {}), ...(calls ? { tool_calls: calls } : {}) }),
	result: (text: string, status = "DONE") => base("MODEL", "GENERIC", { status, content: `Created At: 2026-12-01T12:00:00+09:00\nCompleted At: 2026-12-01T12:00:01+09:00\n${text}` }),
};

/** Tool arguments are strings holding JSON, as agy writes them. */
export const arg = (v: string) => JSON.stringify(v);

export function writeTranscript(brain: string, id: string, steps: Step[], opts: { append?: boolean; mtime?: Date } = {}): string {
	const file = path.join(brain, id, ".system_generated", "logs", "transcript.jsonl");
	fs.mkdirSync(path.dirname(file), { recursive: true });
	const text = steps.map((s) => JSON.stringify(s)).join("\n") + "\n";
	if (opts.append) fs.appendFileSync(file, text);
	else fs.writeFileSync(file, text);
	const mtime = opts.mtime ?? new Date("2026-12-01T03:00:00Z");
	fs.utimesSync(file, mtime, mtime);
	return file;
}

/** A `conversation_summaries` table with the columns the plugin reads. */
export function writeSummaries(file: string, rows: { id: string; title?: string; workspaces: string[] }[]): void {
	const { DatabaseSync } = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");
	const db = new DatabaseSync(file);
	db.exec("CREATE TABLE conversation_summaries (conversation_id text, title text NOT NULL DEFAULT '', workspace_uris text NOT NULL)");
	const put = db.prepare("INSERT INTO conversation_summaries VALUES (?, ?, ?)");
	for (const r of rows) put.run(r.id, r.title ?? "", JSON.stringify(r.workspaces.map((w) => pathToFileURL(w).href)));
	db.close();
}

/** A pi-session-search index with the given chunks, written by the same store code pi uses. */
export async function writePiIndex(dir: string, chunks: { id: string; file: string; cwd: string; text: string }[]): Promise<void> {
	const store = openForWrite(dir);
	try {
		for (const c of chunks)
			await store.saveSession(c.file, 1, 1, [{ id: c.id, kind: "turn", entry: "e1", ts: "2026-11-01T01:00:00Z", part: 0, parts: 1, head: "", text: c.text, hasDialogue: true, file: c.file, cwd: c.cwd }]);
	} finally {
		store.close();
	}
}

const CONCEPTS = [/database|sqlite|postgres/i, /network|socket|port/i, /image|picture|png/i];

/** Embeds by concept word: texts about the same concept get the same direction. */
export function fakeEmbedding(opts: { down?: boolean } = {}): EmbeddingApi {
	const info = { model: "fake", dim: CONCEPTS.length + 1, docFormat: "{title}|{text}", queryPrompt: "" };
	const vector = (text: string) => Float32Array.from([...CONCEPTS.map((re) => (re.test(text) ? 1 : 0)), 0.01]);
	const embed = async (texts: string[]) => (opts.down ? undefined : { vectors: texts.map(vector), info, ms: 1 });
	return {
		version: 1,
		provider: "fake",
		dim: info.dim,
		maxBatch: 64,
		settings: () => ({ mode: "on", url: "http://fake.invalid", timeoutMs: 1000 }),
		status: () => (opts.down ? { state: "unreachable", error: "connection refused" } : { state: "ok", info }),
		statusLine: () => (opts.down ? "연결할 수 없음: connection refused" : "연결됨"),
		probe: async () => ({ state: "ok", info }),
		embedQueries: (texts) => embed(texts),
		embedDocuments: (docs) => embed(docs.map((d) => `${d.title} ${d.text}`)),
		cosine: () => 0,
		topK: () => [],
	};
}
