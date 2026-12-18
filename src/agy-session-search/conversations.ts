/**
 * What agy knows about a conversation besides its transcript: the workspace folders and the title.
 * Read-only sources, best first: agy's `conversation_summaries.db`, then the record the SessionStart hook
 * wrote (`<PLUGIN_DATA>/conversations/<id>.json`). Neither is required.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { openReadOnly } from "./sqlite.ts";

export interface ConversationInfo {
	workspaces: string[];
	title: string;
}

const MAX_IDS_PER_QUERY = 500;

function uriToPath(uri: unknown): string | undefined {
	if (typeof uri !== "string") return undefined;
	if (!uri.startsWith("file://")) return path.isAbsolute(uri) ? uri : undefined;
	try {
		return fileURLToPath(uri);
	} catch {
		return undefined;
	}
}

/** Workspace folders as paths; `file://` URIs and plain absolute paths are accepted, anything else is dropped. */
export function workspacePaths(values: unknown): string[] {
	return Array.isArray(values) ? values.map(uriToPath).filter((p): p is string => !!p).map((p) => path.resolve(p)) : [];
}

function readSummaries(dbFile: string, ids?: string[]): Map<string, ConversationInfo> {
	const out = new Map<string, ConversationInfo>();
	if (!fs.existsSync(dbFile)) return out;
	let db;
	try {
		db = openReadOnly(dbFile);
	} catch {
		return out;
	}
	try {
		const rows: Record<string, unknown>[] = [];
		if (ids) {
			for (let i = 0; i < ids.length; i += MAX_IDS_PER_QUERY) {
				const part = ids.slice(i, i + MAX_IDS_PER_QUERY);
				rows.push(...db.prepare(`SELECT conversation_id, title, workspace_uris FROM conversation_summaries WHERE conversation_id IN (${part.map(() => "?").join(",")})`).all(...part));
			}
		} else rows.push(...db.prepare("SELECT conversation_id, title, workspace_uris FROM conversation_summaries").all());
		for (const row of rows) {
			let workspaces: string[] = [];
			try {
				workspaces = workspacePaths(JSON.parse(String(row.workspace_uris ?? "[]")));
			} catch {
				// An unexpected format only costs the project label.
			}
			out.set(String(row.conversation_id), { workspaces, title: String(row.title ?? "").trim() });
		}
	} catch {
		// A schema this code does not know: fall back to the hook records.
	} finally {
		db.close();
	}
	return out;
}

const safeName = (id: string) => id.replace(/[^A-Za-z0-9_-]/g, "_");

/** Called by the SessionStart hook: remember where this conversation was started. */
export function recordConversation(dir: string, id: string, workspaces: string[]): void {
	if (!workspaces.length) return;
	fs.mkdirSync(dir, { recursive: true });
	const file = path.join(dir, `${safeName(id)}.json`);
	const tmp = `${file}.${process.pid}.tmp`;
	fs.writeFileSync(tmp, JSON.stringify({ workspaces }));
	fs.renameSync(tmp, file);
}

function readRecord(dir: string, id: string): string[] {
	try {
		return workspacePaths((JSON.parse(fs.readFileSync(path.join(dir, `${safeName(id)}.json`), "utf8")) as { workspaces?: unknown }).workspaces);
	} catch {
		return [];
	}
}

/** Info for the given conversations (all when `ids` is omitted and only the summaries database is read). */
export function lookupConversations(opts: { summariesDb: string; hookRecords: string }, ids?: string[]): Map<string, ConversationInfo> {
	const found = readSummaries(opts.summariesDb, ids);
	for (const id of ids ?? []) {
		const have = found.get(id);
		if (have?.workspaces.length) continue;
		const workspaces = readRecord(opts.hookRecords, id);
		if (workspaces.length) found.set(id, { workspaces, title: have?.title ?? "" });
	}
	return found;
}

/** The conversation id of an agy transcript path (`…/brain/<id>/.system_generated/logs/transcript.jsonl`). */
export const conversationOf = (transcript: string) => path.basename(path.resolve(transcript, "..", "..", ".."));

/** Whether a conversation's workspaces overlap any of the project folders (one inside the other counts). */
export function inProject(workspaces: string[], projects: string[]): boolean {
	const within = (a: string, b: string) => a === b || a.startsWith(b.endsWith(path.sep) ? b : b + path.sep);
	return workspaces.some((w) => !!w && projects.some((p) => !!p && (within(w, p) || within(p, w))));
}
