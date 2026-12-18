/**
 * Turns the lines of one agy `transcript.jsonl` into the chunks pi-session-search stores.
 *
 * The pi layout carries over: a turn is a user prompt plus everything the model answered up to the next
 * prompt (its text, the tools it called with the key argument, the first line of each result). Only real
 * prompts (`USER_EXPLICIT`) start turns; `SYSTEM_SDK` messages are what plugins injected, and `SYSTEM`
 * steps and thinking are not conversation. Tool results carry no call id in agy transcripts, so they are
 * paired with the pending calls in order.
 */
import { chunkId, MAX_CHUNK_CHARS, type ParsedChunk, splitBlocks, toolSummary } from "./vendor/pi-session-search/extract.ts";

const MAX_ARG_CHARS = 300;
const MAX_RESULT_LINE_CHARS = 240;
const HEAD_CHARS = 160;

type Block = Pick<ParsedChunk, "text" | "hasDialogue">;

interface Turn {
	entry: string;
	ts: string;
	head: string;
	blocks: Block[];
}

interface Call {
	name: string;
	summary: string;
	turn: string;
}

const collapse = (s: string) => s.replace(/\s+/g, " ").trim();
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

/** The prompt itself: agy wraps it in `<USER_REQUEST>` and appends metadata and setting-change notes. */
export function userPrompt(content: string): string {
	const wrapped = [...content.matchAll(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/g)].map((m) => m[1].trim()).filter(Boolean);
	if (wrapped.length) return wrapped.join("\n\n");
	return content.replace(/<(ADDITIONAL_METADATA|USER_SETTINGS_CHANGE)>[\s\S]*?(<\/\1>|$)/g, "").trim();
}

/** Tool arguments arrive as strings holding JSON (`"\"file.txt\""`); decode them to the plain value. */
function argText(v: unknown): string | undefined {
	if (typeof v !== "string") return undefined;
	try {
		const parsed: unknown = JSON.parse(v);
		if (typeof parsed === "string") return parsed;
	} catch {
		// Not JSON: the value is the text itself.
	}
	return v;
}

/** The one argument that says what a call did, mapped onto the keys pi's `toolSummary` looks for. */
export function callSummary(name: string, args: unknown): string {
	const a = (args && typeof args === "object" ? args : {}) as Record<string, unknown>;
	const get = (...keys: string[]) => keys.map((k) => argText(a[k])).find((v) => v);
	if (name === "call_mcp_tool") return clip(collapse(`${get("ServerName") ?? ""} ${get("ToolName") ?? ""}`), MAX_ARG_CHARS);
	return toolSummary({
		command: get("CommandLine"),
		pattern: get("Pattern", "SearchPattern"),
		query: get("Query"),
		url: get("Url", "URL"),
		task: get("Prompt", "Role"),
		message: get("Message"),
		path: get("Path", "TargetFile", "File"),
		name: get("ImageName", "TypeName"),
		action: get("Action"),
	});
}

/** The first line of a result, without the `Created At` / `Completed At` header agy puts in front. */
function firstLine(content: unknown): string {
	if (typeof content !== "string") return "";
	for (const line of content.split("\n")) {
		const t = collapse(line);
		if (t && !/^(Created|Completed) At:/.test(t)) return clip(t, MAX_RESULT_LINE_CHARS);
	}
	return "";
}

export interface ParsedTranscript {
	chunks: ParsedChunk[];
}

/** Feed the lines of one transcript, then call `finish`. Lines that are not JSON (a half-written last line) are skipped. */
export class TranscriptParser {
	private turns = new Map<string, Turn>();
	private current: string | undefined;
	private pending: Call[] = [];

	/** `conversationId` goes into every chunk id, so the same text in two conversations stays two chunks (project scoping needs both). */
	constructor(private readonly conversationId: string) {}

	feed(line: string): void {
		if (!line.trim()) return;
		let e: any;
		try {
			e = JSON.parse(line);
		} catch {
			return;
		}
		if (!e || typeof e !== "object" || typeof e.step_index !== "number") return;
		const ts = typeof e.created_at === "string" ? e.created_at : "";
		if (e.type === "USER_INPUT" && e.source === "USER_EXPLICIT") {
			const text = userPrompt(typeof e.content === "string" ? e.content : "");
			const entry = String(e.step_index);
			this.current = entry;
			this.turns.set(entry, { entry, ts, head: clip(collapse(text), HEAD_CHARS), blocks: text ? [{ text: `사용자: ${text}`, hasDialogue: true }] : [] });
			return;
		}
		if (e.source !== "MODEL" || !this.current) return;
		const turn = this.turns.get(this.current);
		if (!turn) return;
		if (e.type === "PLANNER_RESPONSE") {
			const text = typeof e.content === "string" ? e.content.trim() : "";
			if (text) turn.blocks.push({ text: `어시스턴트: ${text}`, hasDialogue: true });
			if (Array.isArray(e.tool_calls))
				for (const c of e.tool_calls) if (c && typeof c.name === "string") this.pending.push({ name: c.name, summary: callSummary(c.name, c.args), turn: turn.entry });
		} else if (e.type === "GENERIC") {
			const call = this.pending.shift();
			if (!call) return;
			const first = e.status === "CANCELED" ? "취소됨" : firstLine(e.content) || (typeof e.error === "string" ? firstLine(e.error) : "");
			const line = `[${call.name}] ${call.summary}${first ? `\n→ ${e.status === "ERROR" ? "오류: " : ""}${first}` : ""}`.trim();
			this.turns.get(call.turn)?.blocks.push({ text: line, hasDialogue: false });
		}
	}

	finish(): ParsedTranscript {
		// Calls that never got a result still say what the agent tried.
		for (const call of this.pending) this.turns.get(call.turn)?.blocks.push({ text: `[${call.name}] ${call.summary}`.trim(), hasDialogue: false });
		this.pending = [];
		const chunks: ParsedChunk[] = [];
		for (const t of this.turns.values()) {
			const pieces = splitBlocks(t.blocks, MAX_CHUNK_CHARS).filter((p) => p.text.length >= 8);
			pieces.forEach(({ text, hasDialogue }, i) =>
				chunks.push({
					id: chunkId("turn", `${this.conversationId}\0${text}`),
					kind: "turn",
					entry: t.entry,
					ts: t.ts,
					part: i,
					parts: pieces.length,
					head: i > 0 ? t.head : "",
					text,
					hasDialogue,
				}),
			);
		}
		return { chunks };
	}
}
