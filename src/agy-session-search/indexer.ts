/**
 * Background indexing of agy conversations into the pi-session-search SQLite store. The pass is the same
 * shape as pi's `runPass` (writer lock, scan, save, embed what has no vector) over agy's brain folder:
 * a transcript is parsed again when its size or mtime changed, chunks that already exist are skipped by
 * id, and a transcript touched in the last couple of minutes waits for a later pass.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import * as readline from "node:readline";
import { lookupConversations } from "./conversations.ts";
import { TranscriptParser } from "./transcript.ts";
import { type EmbeddingSource, embedPending, type IndexResult, resolveEmbedding, SETTLE_MS } from "./vendor/pi-session-search/indexer.ts";
import { openForWrite, type StoreWriter, withIndexState } from "./vendor/pi-session-search/store.ts";
import { tryWriterLock, watchWriterLock } from "./vendor/pi-session-search/writer-lock.ts";

/** A transcript whose workspace is still unknown after this long is indexed without one (it only matches `project: "all"`). */
const WORKSPACE_WAIT_MS = 60 * 60 * 1000;
const TRANSCRIPT = path.join(".system_generated", "logs", "transcript.jsonl");

export interface Transcript {
	id: string;
	file: string;
	size: number;
	mtimeMs: number;
}

export function listTranscripts(brainDir: string): Transcript[] {
	let ids: fs.Dirent[];
	try {
		ids = fs.readdirSync(brainDir, { withFileTypes: true });
	} catch {
		return [];
	}
	const out: Transcript[] = [];
	for (const d of ids) {
		if (!d.isDirectory()) continue;
		const file = path.join(brainDir, d.name, TRANSCRIPT);
		try {
			const st = fs.statSync(file);
			if (st.isFile()) out.push({ id: d.name, file, size: st.size, mtimeMs: st.mtimeMs });
		} catch {
			// A conversation without a transcript has nothing to index.
		}
	}
	return out;
}

export interface AgySources {
	brainDir: string;
	summariesDb: string;
	hookRecords: string;
}

export interface PassOptions {
	settleMs?: number;
	now?: () => number;
	stop?: () => boolean;
	touch?: () => void;
	embedding?: EmbeddingSource;
}

/** Save chunks of new and changed transcripts. Call with the writer lock held. */
export async function indexTranscripts(store: StoreWriter, src: AgySources, opts: PassOptions = {}): Promise<IndexResult> {
	const now = opts.now ?? Date.now;
	const settle = opts.settleMs ?? SETTLE_MS;
	const all = listTranscripts(src.brainDir).sort((a, b) => b.mtimeMs - a.mtimeMs);
	const result: IndexResult = { files: all.length, parsed: 0, deferred: 0, added: 0 };
	const todo = all.filter((t) => !store.indexed(t.file, t.size, t.mtimeMs) && !store.failed("session", t));
	if (!todo.length) return result;
	const info = lookupConversations(src, todo.map((t) => t.id));
	for (const t of todo) {
		if (opts.stop?.()) break;
		const age = now() - t.mtimeMs;
		const workspaces = info.get(t.id)?.workspaces ?? [];
		if (age < settle || (!workspaces.length && age < WORKSPACE_WAIT_MS)) {
			result.deferred++;
			continue;
		}
		const parser = new TranscriptParser(t.id);
		const input = fs.createReadStream(t.file, { encoding: "utf8", highWaterMark: 1 << 20 });
		try {
			let n = 0;
			for await (const line of readline.createInterface({ input, crlfDelay: Infinity })) {
				parser.feed(line);
				if ((++n & 255) === 0) {
					if (opts.stop?.()) return result;
					await new Promise<void>((r) => setImmediate(r));
				}
			}
		} catch {
			if (!opts.stop?.()) store.markFailed("session", t);
			continue;
		} finally {
			input.destroy();
		}
		const cwd = workspaces.join("\n");
		const records = parser.finish().chunks.map((c) => ({ ...c, file: t.file, cwd }));
		const pause = () => {
			opts.touch?.();
			return new Promise<void>((r) => setImmediate(r));
		};
		const saved = await store.saveSession(t.file, t.size, t.mtimeMs, records, { pause, stop: opts.stop });
		result.added += saved.added;
		if (saved.complete) result.parsed++;
		else break;
	}
	return result;
}

export interface PassSummary {
	locked: boolean;
	index?: IndexResult;
	embedded?: number;
	error?: string;
}

/** Whether an embedding server is configured at all; without one nothing is sent anywhere. */
const embeddingConfigured = (source: EmbeddingSource | undefined) => {
	const settings = resolveEmbedding(source)?.settings();
	return !!settings && settings.mode === "on" && !!settings.url && !settings.invalid;
};

/** One locked pass: index changed transcripts, then embed chunks without a vector. Cheap read-only checks come first. */
export async function runPass(dir: string, src: AgySources, opts: PassOptions = {}): Promise<PassSummary> {
	const lock = tryWriterLock(dir);
	if (!lock) return { locked: false };
	const summary: PassSummary = { locked: true };
	const heartbeat = watchWriterLock(lock);
	const stop = () => !!(heartbeat.lost() || opts.stop?.());
	const now = (opts.now ?? Date.now)();
	const settle = opts.settleMs ?? SETTLE_MS;
	let store: StoreWriter | undefined;
	try {
		const wantEmbedding = embeddingConfigured(opts.embedding);
		const needed = withIndexState(dir, (state) => {
			if (listTranscripts(src.brainDir).some((t) => now - t.mtimeMs >= settle && !state?.indexed(t.file, t.size, t.mtimeMs) && !state?.failed("session", t))) return true;
			if (!wantEmbedding || !state) return false;
			if (state.hasPendingVectors()) return true;
			const have = state.modelInfo();
			const status = have && resolveEmbedding(opts.embedding)?.status();
			const info = status?.state === "ok" ? status.info : undefined;
			return !!(have && info && (have.model !== info.model || have.dim !== info.dim || have.docFormat !== info.docFormat));
		});
		if (!needed || stop()) return summary;
		store = openForWrite(dir);
		summary.index = await indexTranscripts(store, src, { ...opts, stop, touch: () => { lock.touch(); opts.touch?.(); } });
		if (wantEmbedding && !stop()) {
			const emb = await embedPending(store, { embedding: opts.embedding, stop, touch: () => lock.touch() });
			summary.embedded = emb.embedded;
		}
	} catch (e) {
		summary.error = e instanceof Error ? e.message : String(e);
	} finally {
		try {
			store?.close();
		} catch (e) {
			summary.error ??= e instanceof Error ? e.message : String(e);
		} finally {
			heartbeat.stop();
			lock.release();
		}
	}
	return summary;
}
