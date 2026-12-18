// The two lesson tools with pi-autolearn's names, parameters, descriptions and output text.
import path from "node:path";
import type { Tool } from "../shared/mcp.ts";
import { blockedFor, createEmbeddingApi, readTurn, resolveTarget, type Target } from "./core.ts";
import { RECORD_DESC, SEARCH_DESC } from "./prompts.ts";
import {
	MergeSources,
	checkDirs,
	conflictWarning,
	hostName,
	recordLesson,
	type LessonOrigin,
	type RecordInput,
} from "./vendor/pi-autolearn/lessons.ts";
import { searchLessonsSemanticDetail } from "./vendor/pi-autolearn/semantic.ts";

type OnTarget = Extract<Target, { kind: "on" }>;

/** The tidy turn's merge protection is built from the findings the Stop hook stored; one per claim, since moves and renames update it. */
const mergeSources = new Map<string, MergeSources>();

function sourcesFor(id: string, dir: string, findings: Parameters<typeof MergeSources.of>[1]): MergeSources {
	let s = mergeSources.get(id);
	if (!s) {
		mergeSources.clear();
		s = MergeSources.of(dir, findings);
		mergeSources.set(id, s);
	}
	return s;
}

async function target(project: () => Promise<string | undefined>): Promise<OnTarget> {
	const dir = await project();
	if (!dir)
		throw new Error(
			"Cannot tell which project this is: the client reported no workspace root. Set AGY_AUTOLEARN_PROJECT to the project directory, or start agy from it.",
		);
	const t = resolveTarget(dir);
	if (t.kind === "off") throw new Error(`Lessons are off for this project: ${t.reason}`);
	return t;
}

const NONE_YET = "아직 기록된 교훈이 없습니다.";

export function lessonTools(project: () => Promise<string | undefined>): Tool[] {
	return [
		{
			name: "lesson_search",
			description: SEARCH_DESC,
			inputSchema: {
				type: "object",
				properties: {
					query: { type: "string", description: "space-separated words; lessons with every word come first" },
					topic: { type: "string", description: 'limit to one topic; omit to search all topics (never the text "null")' },
					limit: { type: "number", description: "max results (default 5, max 20); omit for the default" },
				},
				required: ["query"],
			},
			async handler(args) {
				if (typeof args.query !== "string") throw new Error("query must be a string");
				const t = await target(project);
				if (!t.read) return NONE_YET;
				const api = createEmbeddingApi();
				const r = await searchLessonsSemanticDetail(t.read, { query: args.query, topic: args.topic, limit: args.limit }, { embedding: () => api, blocked: blockedFor(t.read) });
				return r.text;
			},
		},
		{
			name: "lesson_record",
			description: RECORD_DESC,
			inputSchema: {
				type: "object",
				properties: {
					action: { type: "string", enum: ["add", "replace", "delete", "move"] },
					topic: { type: "string", description: "topic name, e.g. git-worktree, project-<slug> or project-<slug>/<area>" },
					title: { type: "string", description: "lesson title (<=80 chars, unique in the topic)" },
					body: { type: "string", description: "lesson body in Korean (<=1000 chars); required for add, and for replace unless newTitle is given" },
					description: { type: "string", description: "topic description (<=120 chars); required for a new topic (for move: of toTopic)" },
					toTopic: { type: "string", description: "destination topic for move" },
					newTitle: { type: "string", description: "replace only: new title for the lesson (<=80 chars)" },
					force: { type: "boolean", description: "add only: record although similar lessons were listed, after checking that yours is different" },
				},
				required: ["action", "topic", "title"],
			},
			async handler(args) {
				const p = args as unknown as RecordInput;
				if (!["add", "replace", "delete", "move"].includes(p.action)) throw new Error('action must be "add", "replace", "delete" or "move"');
				if (typeof p.topic !== "string" || typeof p.title !== "string") throw new Error("topic and title must be strings");
				const s = await target(project);
				// A capture or tidy turn the Stop hook started marks what it writes, as pi's automated turns do.
				const turn = readTurn();
				const tidy = turn?.kind === "tidy" && turn.dir === s.read && turn.id && turn.findings ? turn : undefined;
				const origin: LessonOrigin | undefined = tidy ? "tidy" : turn?.kind === "capture" ? "capture" : undefined;
				const r = await recordLesson(
					{
						vaultPath: s.vaultPath,
						dir: s.dir,
						project: path.basename(s.root),
						host: hostName(s.cfg),
						// A tidy turn merges lessons it did not learn now, so replaced lessons keep their dates.
						keepDate: !!tidy,
						origin,
						mergeSources: tidy ? sourcesFor(tidy.id!, tidy.dir!, tidy.findings!) : undefined,
					},
					p,
				);
				let conflicts = "";
				try {
					const dirs = checkDirs(s.vaultPath, s.dir);
					if (dirs) conflicts = conflictWarning(dirs.dir);
				} catch {
					// the warning is optional
				}
				return r.message + conflicts;
			},
		},
	];
}
