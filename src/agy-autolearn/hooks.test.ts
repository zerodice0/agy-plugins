import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import type { HookEvent, HookOutput, InjectStep } from "../shared/hook.ts";
import { TURN_MAX_MS, readTurn } from "./core.ts";
import { countToolCalls, handleHook } from "./hooks.ts";
import { lessonTools } from "./tools.ts";
import { type Fixture, fixture } from "./testkit.ts";
import { readTidyFile } from "./vendor/pi-autolearn/lessons.ts";

let f: Fixture;
beforeEach(() => {
	f = fixture("hooks");
});
afterEach(() => f.cleanup());

let conv = 0;
const common = (id: string) => ({ conversationId: id, cwd: f.project, workspacePaths: [f.project] });
const sessionStart = (id: string) => ({ hookEventName: "SessionStart", ...common(id) }) as HookEvent;
const prompt = (id: string, text: string, n = 0) => ({ hookEventName: "PreInvocation", invocationNum: n, initialNumSteps: n, lastUserInput: text, ...common(id) }) as HookEvent;
const stop = (id: string, extra: Record<string, unknown> = {}) =>
	({ hookEventName: "Stop", executionNum: 0, terminationReason: "NO_TOOL_CALL", fullyIdle: true, continuationActive: false, ...common(id), ...extra }) as HookEvent;

const texts = (out: HookOutput) => (out.injectSteps ?? []).map((s: InjectStep) => ("systemMessage" in s ? s.systemMessage.systemMessage : ""));

const record = (args: Record<string, unknown>) => {
	const tool = lessonTools(async () => f.project).find((t) => t.name === "lesson_record")!;
	return tool.handler(args, new AbortController().signal);
};
const seed = () =>
	record({ action: "add", topic: "git-worktree", title: "워크트리 삭제 전 브랜치 확인", body: "git worktree remove 전에 브랜치가 병합됐는지 확인한다.\n병합 전이면 브랜치를 남긴다.", description: "git worktree 사용법" });

describe("SessionStart", () => {
	test("injects the prompt block once per conversation", async () => {
		const id = `c${conv++}`;
		const first = texts(await handleHook(sessionStart(id)));
		expect(first).toHaveLength(1);
		expect(first[0]).toContain("lesson_search");
		expect(first[0]).toContain(path.join(f.vault, "agent-lessons"));
		expect(await handleHook(sessionStart(id))).toEqual({});
		expect(texts(await handleHook(sessionStart(`c${conv++}`)))).toHaveLength(1);
	});

	test("injects nothing when autolearn is off, disabled for the project, or has no vault", async () => {
		f.writeConfig({ enabled: false });
		expect(await handleHook(sessionStart("off1"))).toEqual({});
		f.writeConfig({ projects: { [f.project]: false } });
		expect(await handleHook(sessionStart("off2"))).toEqual({});
		f.writeConfig({ defaultVault: undefined });
		expect(await handleHook(sessionStart("off3"))).toEqual({});
	});

	test("a rule picks its own vault and folder, ahead of the default", async () => {
		const other = path.join(f.root, "other-vault");
		fs.mkdirSync(other);
		f.writeConfig({ vaults: { notes: f.vault, work: other }, rules: [{ prefix: path.dirname(f.project), vault: "work", folder: "lessons" }] });
		const [text] = texts(await handleHook(sessionStart("rule1")));
		expect(text).toContain(path.join(other, "lessons"));
	});
});

describe("PreInvocation", () => {
	test("points at a matching lesson once, and not again for the same input or the same lesson", async () => {
		await seed();
		const id = `c${conv++}`;
		await handleHook(sessionStart(id));
		const text = "worktree 삭제 전에 브랜치 확인 어떻게 하지?";
		const first = texts(await handleHook(prompt(id, text)));
		expect(first).toHaveLength(1);
		expect(first[0]).toContain("git-worktree › 워크트리 삭제 전 브랜치 확인");
		// PreInvocation fires on every model call of the turn
		expect(await handleHook(prompt(id, text, 1))).toEqual({});
		expect(await handleHook(prompt(id, text, 2))).toEqual({});
		// a new prompt about the same lesson does not repeat it
		expect(await handleHook(prompt(id, "워크트리 삭제 브랜치 확인 다시 알려줘"))).toEqual({});
		// another conversation starts fresh
		const id2 = `c${conv++}`;
		await handleHook(sessionStart(id2));
		expect(texts(await handleHook(prompt(id2, text)))).toHaveLength(1);
	});

	test("finds a lesson from agy's wrapped prompt (a long English title, a long request, metadata around it)", async () => {
		await record({ action: "add", topic: "zebra-cache", title: "Zebra cache invalidation needs a version key", body: "Bump the version key instead of deleting entries.\nDeleting races with readers.", description: "zebra cache" });
		const id = `c${conv++}`;
		await handleHook(sessionStart(id));
		const wrapped =
			"<USER_REQUEST>\nSmoke test, do not modify any file. 1) Quote any lesson titles a hook injected. 2) Call the MCP tool lesson_search with query 'zebra cache invalidation' and report the titles. 3) Keep the answer short.\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is: 2026-12-18T12:38:24+09:00.\n</ADDITIONAL_METADATA>";
		const out = texts(await handleHook(prompt(id, wrapped)));
		expect(out).toHaveLength(1);
		expect(out[0]).toContain("zebra-cache › Zebra cache invalidation needs a version key");
		// the same request with a different timestamp is the same input
		expect(await handleHook(prompt(id, wrapped.replace("12:38:24", "12:40:00")))).toEqual({});
	});

	test("injects nothing when no lesson matches, there is no input, or lessons are off", async () => {
		await seed();
		const id = `c${conv++}`;
		await handleHook(sessionStart(id));
		expect(await handleHook(prompt(id, "오늘 날씨 알려줘"))).toEqual({});
		expect(await handleHook(prompt(id, ""))).toEqual({});
		f.writeConfig({ projects: { [f.project]: false } });
		expect(await handleHook(prompt(`c${conv++}`, "worktree 삭제 전에 브랜치 확인 어떻게 하지?"))).toEqual({});
	});

	test("a conversation that never saw SessionStart gets the prompt block with its first prompt", async () => {
		const id = `c${conv++}`;
		const [text] = texts(await handleHook(prompt(id, "아무 말")));
		expect(text).toContain("lesson_search");
		expect(await handleHook(prompt(id, "다른 말"))).toEqual({});
	});

	test("an unreachable embedding server falls back to words", async () => {
		await seed();
		fs.writeFileSync(path.join(f.agent, "embedding.json"), JSON.stringify({ mode: "on", url: "http://127.0.0.1:9", timeoutMs: 300 }));
		const id = `c${conv++}`;
		await handleHook(sessionStart(id));
		const out = texts(await handleHook(prompt(id, "worktree 삭제 전에 브랜치 확인 어떻게 하지?")));
		expect(out[0]).toContain("matched by words");
		expect(fs.existsSync(path.join(f.data, "embedding-down.json"))).toBe(true);
	});
});

describe("countToolCalls", () => {
	const step = (o: object) => JSON.stringify(o);
	const write = (lines: string[]) => {
		const file = path.join(f.root, "transcript.jsonl");
		fs.writeFileSync(file, lines.join("\n") + "\n");
		return file;
	};
	test("counts tool calls after the last real user prompt only", () => {
		const file = write([
			step({ type: "USER_INPUT", source: "USER_EXPLICIT" }),
			step({ type: "PLANNER_RESPONSE", tool_calls: [{}, {}, {}] }),
			step({ type: "USER_INPUT", source: "USER_EXPLICIT" }),
			step({ type: "PLANNER_RESPONSE", tool_calls: [{}, {}] }),
			step({ type: "USER_INPUT", source: "SYSTEM_SDK" }),
			step({ type: "PLANNER_RESPONSE", content: "text" }),
			step({ type: "PLANNER_RESPONSE", tool_calls: [{}] }),
		]);
		expect(countToolCalls(file)).toBe(3);
	});
	test("a missing transcript counts as zero", () => {
		expect(countToolCalls(path.join(f.root, "none.jsonl"))).toBe(0);
		expect(countToolCalls(undefined)).toBe(0);
	});
});

describe("Stop: capture turn", () => {
	const transcript = (calls: number) => {
		const file = path.join(f.root, "t.jsonl");
		fs.writeFileSync(file, [JSON.stringify({ type: "USER_INPUT", source: "USER_EXPLICIT" }), JSON.stringify({ type: "PLANNER_RESPONSE", tool_calls: Array.from({ length: calls }, () => ({})) })].join("\n") + "\n");
		return file;
	};
	const auto = () => f.writeConfig({ autoContinue: true, minToolCalls: 3, autoTidy: false });

	test("asks for a capture after enough tool calls, once, and marks the lessons it records", async () => {
		auto();
		const id = `c${conv++}`;
		const out = await handleHook(stop(id, { transcriptPath: transcript(3) }));
		expect(out.decision).toBe("continue");
		expect(out.reason).toContain("Automated capture turn");
		expect(readTurn()?.kind).toBe("capture");
		await record({ action: "add", topic: "macos", title: "자동으로 남긴 교훈", body: "캡처 턴에서 기록한 교훈이다.\n표시가 붙는다.", description: "macOS" });
		const note = fs.readFileSync(path.join(f.vault, "agent-lessons", "topics", "macos.md"), "utf8");
		expect(note).toContain("자동 캡처");
		// the continuation's own Stop never continues again, and ends the marker
		expect(await handleHook(stop(id, { continuationActive: true, transcriptPath: transcript(9) }))).toEqual({});
		expect(readTurn()).toBeUndefined();
	});

	test("does not prompt when pi would not", async () => {
		const id = () => `c${conv++}`;
		auto();
		expect(await handleHook(stop(id(), { transcriptPath: transcript(2) }))).toEqual({});
		expect(await handleHook(stop(id(), { transcriptPath: transcript(5), terminationReason: "ERROR" }))).toEqual({});
		expect(await handleHook(stop(id(), { transcriptPath: transcript(5), terminationReason: "USER_CANCELED" }))).toEqual({});
		expect(await handleHook(stop(id(), { transcriptPath: transcript(5), fullyIdle: false }))).toEqual({});
		expect(await handleHook(stop(id(), { transcriptPath: transcript(5), rootConversationId: "parent" }))).toEqual({});
		f.writeConfig({ autoContinue: false, minToolCalls: 3, autoTidy: false });
		expect(await handleHook(stop(id(), { transcriptPath: transcript(5) }))).toEqual({});
		f.writeConfig({ autoContinue: true, minToolCalls: 3, autoTidy: false, enabled: false });
		expect(await handleHook(stop(id(), { transcriptPath: transcript(5) }))).toEqual({});
		f.writeConfig({ autoContinue: true, minToolCalls: 3, autoTidy: false, projects: { [f.project]: false } });
		expect(await handleHook(stop(id(), { transcriptPath: transcript(5) }))).toEqual({});
	});

	test("neither capture nor tidy starts when agy runs in print mode, as in pi without a UI", async () => {
		auto();
		const printing = () => [{ argv: ["agy", "-p", "task"] }];
		expect(await handleHook(stop(`c${conv++}`, { transcriptPath: transcript(5) }), printing)).toEqual({});
		f.writeConfig({ autoContinue: true, minToolCalls: 3, autoTidy: true });
		expect(await handleHook(stop(`c${conv++}`, { transcriptPath: transcript(5) }), printing)).toEqual({});
		expect(readTurn()).toBeUndefined();
		// the same Stop in an interactive agy still prompts
		const out = await handleHook(stop(`c${conv++}`, { transcriptPath: transcript(5) }), () => [{ argv: ["agy"] }]);
		expect(out.decision).toBe("continue");
	});

	test("a stale marker stops marking lessons", async () => {
		auto();
		await handleHook(stop(`c${conv++}`, { transcriptPath: transcript(3) }));
		expect(readTurn(Date.now() + TURN_MAX_MS + 1000)).toBeUndefined();
	});
});

describe("Stop: automatic tidy", () => {
	const twins = async () => {
		const body = "git worktree remove 전에 브랜치가 병합됐는지 확인한다.\n병합 전이면 브랜치를 남기고 정리하지 않는다.";
		await record({ action: "add", topic: "git-worktree", title: "워크트리 삭제 전 브랜치 확인", body, description: "git worktree 사용법" });
		await record({ action: "add", topic: "git-worktree", title: "워크트리 지우기 전에 브랜치 확인", body, force: true });
	};

	test("claims the findings, continues once, and confirms them when the turn answers without tools", async () => {
		f.writeConfig({ autoTidy: true });
		await twins();
		const id = `c${conv++}`;
		const out = await handleHook(stop(id));
		expect(out.decision).toBe("continue");
		expect(out.reason).toContain("Automated lesson tidy turn");
		const dir = path.join(f.vault, "agent-lessons");
		expect(readTidyFile(dir).running).toBeDefined();
		expect(readTurn()?.kind).toBe("tidy");
		// no second tidy within the hour, from any conversation
		expect(await handleHook(stop(`c${conv++}`))).toEqual({});
		expect(await handleHook(stop(id, { continuationActive: true }))).toEqual({});
		const file = readTidyFile(dir);
		expect(file.running).toBeUndefined();
		expect(Array.isArray(file.reviewed) && file.reviewed.length).toBeGreaterThan(0);
		expect(readTurn()).toBeUndefined();
	});

	test("a tidy turn that ends in an error gives the findings back", async () => {
		f.writeConfig({ autoTidy: true });
		await twins();
		const id = `c${conv++}`;
		await handleHook(stop(id));
		await handleHook(stop(id, { continuationActive: true, terminationReason: "ERROR" }));
		const file = readTidyFile(path.join(f.vault, "agent-lessons"));
		expect(file.running).toBeUndefined();
		expect(file.reviewed).toBeUndefined();
		expect(typeof file.failedAt).toBe("string");
	});

	test("autoTidy off, or nothing to tidy, does not continue", async () => {
		f.writeConfig({ autoTidy: false });
		await twins();
		expect(await handleHook(stop(`c${conv++}`))).toEqual({});
		f.writeConfig({ autoTidy: true });
		fs.rmSync(path.join(f.data, "audit.json"), { force: true });
		fs.rmSync(path.join(f.vault, "agent-lessons"), { recursive: true });
		expect(await handleHook(stop(`c${conv++}`))).toEqual({});
	});
});
