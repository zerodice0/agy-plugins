// Hook runtime for agy command hooks: JSON on stdin, JSON on stdout, always exit 0.
// agy fails open on non-zero exits, timeouts and invalid JSON, so a crash only loses the hook's effect;
// errors are appended to <data dir>/hook-errors.log instead of being swallowed silently.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface HookCommon {
	hookEventName: "SessionStart" | "PreToolUse" | "PostToolUse" | "PreInvocation" | "PostInvocation" | "Stop";
	conversationId: string;
	rootConversationId?: string;
	workspacePaths?: string[];
	transcriptPath?: string;
	artifactDirectoryPath?: string;
	modelName?: string;
	lastUserInput?: string;
	cwd?: string;
}

export interface ToolCall {
	id: string;
	name: string;
	args: Record<string, unknown>;
}

export interface SessionStartEvent extends HookCommon {
	hookEventName: "SessionStart";
}
export interface PreInvocationEvent extends HookCommon {
	hookEventName: "PreInvocation" | "PostInvocation";
	/** 0-based model call number. Fires on every model call, not once per user turn. */
	invocationNum: number;
	initialNumSteps: number;
}
export interface PreToolUseEvent extends HookCommon {
	hookEventName: "PreToolUse";
	toolCall: ToolCall;
	stepIdx: number;
}
export interface PostToolUseEvent extends HookCommon {
	hookEventName: "PostToolUse";
	toolCall: ToolCall;
	stepIdx: number;
	result?: string;
	error?: string;
}
export interface StopEvent extends HookCommon {
	hookEventName: "Stop";
	executionNum: number;
	terminationReason: string;
	error?: string;
	fullyIdle: boolean;
	continuationActive: boolean;
}
export type HookEvent = SessionStartEvent | PreInvocationEvent | PreToolUseEvent | PostToolUseEvent | StopEvent;

export type InjectStep =
	| { systemMessage: { systemMessage: string; metadata?: Record<string, string> } }
	| { userMessage: string }
	| { errorMessage: { userMessage: string } };

export interface HookOutput {
	injectSteps?: InjectStep[];
	terminationBehavior?: "" | "terminate" | "force_continue";
	decision?: string;
	reason?: string;
	overwrite?: Record<string, unknown>;
	overwriteResult?: string;
}

export const systemStep = (text: string, source?: string): InjectStep => ({
	systemMessage: { systemMessage: text, ...(source ? { metadata: { source } } : {}) },
});

/** Persistent writable directory of this plugin (PLUGIN_DATA is exported to hooks and MCP servers). */
export function dataDir(pluginName: string): string {
	const dir =
		process.env.PLUGIN_DATA ||
		path.join(os.homedir(), ".gemini", "antigravity-cli", "plugin_data", pluginName);
	fs.mkdirSync(dir, { recursive: true });
	return dir;
}

/**
 * Stop may only re-enter the loop after a normal end of turn, and only once.
 * Without this guard a Stop hook that returns `continue` loops forever (agy has no cap)
 * and retries failed calls after errors such as 429.
 */
export function mayContinue(ev: StopEvent): boolean {
	return ev.terminationReason === "NO_TOOL_CALL" && !ev.continuationActive;
}

/** Per-conversation JSON state, kept in <data dir>/state/<conversationId>.json. */
export class ConversationState<T extends object> {
	private readonly file: string;
	constructor(pluginName: string, conversationId: string, private readonly initial: () => T) {
		const dir = path.join(dataDir(pluginName), "state");
		fs.mkdirSync(dir, { recursive: true });
		this.file = path.join(dir, `${conversationId.replace(/[^A-Za-z0-9_-]/g, "_")}.json`);
	}
	load(): T {
		try {
			return { ...this.initial(), ...(JSON.parse(fs.readFileSync(this.file, "utf8")) as T) };
		} catch {
			return this.initial();
		}
	}
	save(value: T): void {
		const tmp = `${this.file}.${process.pid}.tmp`;
		fs.writeFileSync(tmp, JSON.stringify(value));
		fs.renameSync(tmp, this.file);
	}
}

/** Delete per-conversation state files not touched for `maxAgeDays`. Cheap; call from SessionStart. */
export function pruneState(pluginName: string, maxAgeDays = 14): void {
	const dir = path.join(dataDir(pluginName), "state");
	const cutoff = Date.now() - maxAgeDays * 86_400_000;
	let names: string[];
	try {
		names = fs.readdirSync(dir);
	} catch {
		return;
	}
	for (const name of names) {
		const file = path.join(dir, name);
		try {
			if (fs.statSync(file).mtimeMs < cutoff) fs.rmSync(file, { force: true });
		} catch {
			// raced with another hook process
		}
	}
}

function logError(pluginName: string, event: string, err: unknown): void {
	try {
		const file = path.join(dataDir(pluginName), "hook-errors.log");
		const text = err instanceof Error ? (err.stack ?? err.message) : String(err);
		fs.appendFileSync(file, `${new Date().toISOString()} ${event} ${text}\n`);
		if (fs.statSync(file).size > 256 * 1024) {
			const tail = fs.readFileSync(file, "utf8").slice(-64 * 1024);
			fs.writeFileSync(file, tail);
		}
	} catch {
		// nowhere left to report
	}
}

/** Read the event, run the handler, print its output. Never exits non-zero. */
export async function runHook(
	pluginName: string,
	handler: (ev: HookEvent) => Promise<HookOutput | void> | HookOutput | void,
): Promise<void> {
	let ev: HookEvent | undefined;
	let out: HookOutput = {};
	try {
		const raw = fs.readFileSync(0, "utf8");
		ev = JSON.parse(raw || "{}") as HookEvent;
		out = (await handler(ev)) ?? {};
	} catch (err) {
		logError(pluginName, ev?.hookEventName ?? "?", err);
		out = {};
	}
	process.stdout.write(JSON.stringify(out));
}
