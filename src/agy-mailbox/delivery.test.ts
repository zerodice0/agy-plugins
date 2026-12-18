import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import type { HookEvent, HookOutput } from "../shared/hook.ts";
import { handleEvent } from "./handler.ts";
import { fakeHam, type FakeHam } from "./fake-ham.ts";
import { mailboxTools } from "./tools.ts";
import { LocalMailbox } from "./vendor/pi-mailbox/src/local.ts";

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const T1 = "11111111-1111-4111-8111-111111111111";
const T2 = "22222222-2222-4222-8222-222222222222";

const ENV_KEYS = ["PLUGIN_DATA", "AGY_MAILBOX_BACKEND", "HERDR_AGENT_MESSENGER_ROOT", "FAKE_HAM_DB", "HERDR_AGENT_LEDGER_DIR", "PI_MAILBOX_DIR"];
let saved: Record<string, string | undefined>;
let dir: string;
let ham: FakeHam;
let bellTick = 0;

beforeEach(() => {
	saved = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
	const base = path.join(import.meta.dir, "..", "..", ".test-tmp");
	fs.mkdirSync(base, { recursive: true });
	dir = fs.mkdtempSync(path.join(base, "mailbox-"));
	ham = fakeHam(dir);
	Object.assign(process.env, {
		PLUGIN_DATA: path.join(dir, "data"),
		AGY_MAILBOX_BACKEND: "ham",
		HERDR_AGENT_MESSENGER_ROOT: ham.root,
		FAKE_HAM_DB: ham.db,
		HERDR_AGENT_LEDGER_DIR: path.join(dir, "ledger"),
		PI_MAILBOX_DIR: path.join(dir, "local"),
	});
	bellTick = Date.now() / 1000;
});
afterEach(() => {
	for (const key of ENV_KEYS) {
		if (saved[key] === undefined) delete process.env[key];
		else process.env[key] = saved[key];
	}
	fs.rmSync(dir, { recursive: true, force: true });
});

const common = () => ({ conversationId: "conv-1", cwd: path.join(dir, "proj"), transcriptPath: path.join(dir, "transcript.jsonl") });
const pre = (invocationNum: number) =>
	({ ...common(), hookEventName: "PreInvocation", invocationNum, initialNumSteps: 0 }) as HookEvent;
const stopEvent = (over: { terminationReason?: string; continuationActive?: boolean } = {}) =>
	({ ...common(), hookEventName: "Stop", executionNum: 0, terminationReason: "NO_TOOL_CALL", fullyIdle: true, continuationActive: false, ...over }) as HookEvent;
const send = (ev: HookEvent): Promise<HookOutput> => handleEvent(ev);

/** HAM touches the terminal's bell file whenever mail changes; each ring moves its mtime. */
function ring(terminal = "term_fake") {
	const bell = path.join(dir, "ledger", "bell", terminal);
	fs.mkdirSync(path.dirname(bell), { recursive: true });
	fs.writeFileSync(bell, "");
	bellTick += 5;
	fs.utimesSync(bell, bellTick, bellTick);
}
const injected = (out: HookOutput): string => {
	const step = out.injectSteps?.[0];
	return step && "systemMessage" in step ? step.systemMessage.systemMessage : "";
};
const row = (id: string, thread: string, over: Record<string, unknown> = {}) =>
	({ message_id: id, thread_id: thread, kind: "action" as const, body: `body of ${id.slice(0, 4)}`, ...over });

describe("HAM backend", () => {
	test("queued mail is injected once, at the first model call of a turn", async () => {
		ham.add(row(A, T1));
		const first = injected(await send(pre(0)));
		expect(first).toContain(A);
		expect(first).toContain("body of aaaa");
		expect(first).toContain("mac/blue-owl");
		expect(await send(pre(0))).toEqual({});
	});

	test("mid-run, ordinary mail waits; an amend for work in progress is injected", async () => {
		ham.add(row(A, T1));
		await send(pre(0));
		ham.add(row(B, T2, { kind: "fyi" }), row(C, T2, { urgency: "amend", reply_to: B, body: "other thread" }));
		ring();
		expect(await send(pre(1))).toEqual({});

		ham.add(row("dddddddd-dddd-4ddd-8ddd-dddddddddddd", T1, { urgency: "amend", reply_to: A, body: "also cover errors" }));
		ring();
		const out = await send(pre(2));
		expect(injected(out)).toContain("AMEND");
		expect(injected(out)).toContain("also cover errors");
		// the amend for another thread and the FYI are still waiting for idle
		expect(injected(out)).not.toContain("other thread");
		expect(out.terminationBehavior).toBeUndefined();
	});

	test("a cancel for the running work terminates the run; the cancel is delivered first with the next prompt", async () => {
		ham.add(row(A, T1));
		await send(pre(0));
		ham.add(row(B, T1, { urgency: "cancel", reply_to: A, body: "wrong repo" }));
		ring();
		const out = await send(pre(1));
		expect(out.terminationBehavior).toBe("terminate");
		expect(out.injectSteps).toEqual([{ errorMessage: { userMessage: expect.stringContaining("cancelled") } }]);

		expect(await send(stopEvent({ terminationReason: "TERMINAL_CUSTOM_HOOK" }))).toEqual({});
		const next = injected(await send(pre(0)));
		expect(next).toContain("CANCEL");
		expect(next).toContain("wrong repo");
	});

	test("a cancel for other work does not interrupt", async () => {
		ham.add(row(A, T1));
		await send(pre(0));
		ham.add(row(B, T2, { urgency: "cancel", reply_to: C }));
		ring();
		expect(await send(pre(1))).toEqual({});
	});

	test("Stop continues once with unhandled action mail, and never after errors or inside a continuation", async () => {
		await send(pre(0));
		ham.add(row(A, T1));
		expect(await send(stopEvent({ terminationReason: "ERROR" }))).toEqual({});
		expect(await send(stopEvent({ continuationActive: true }))).toEqual({});
		const out = await send(stopEvent());
		expect(out.decision).toBe("continue");
		expect(out.reason).toContain(A);
		expect(await send(stopEvent())).toEqual({});
	});

	test("Stop leaves FYI-only mail for the next prompt", async () => {
		ham.add(row(A, T1, { kind: "fyi" }));
		expect(await send(stopEvent())).toEqual({});
		expect(injected(await send(pre(0)))).toContain(A);
	});

	test("idle continuations are limited per hour", async () => {
		const ids = Array.from({ length: 5 }, (_, n) => `0000000${n}-0000-4000-8000-000000000000`);
		const outs: HookOutput[] = [];
		for (const id of ids) {
			ham.add(row(id, id));
			outs.push(await send(stopEvent()));
		}
		expect(outs.map((out) => out.decision)).toEqual(["continue", "continue", "continue", "continue", undefined]);
	});

	test("hop-limited mail is not delivered", async () => {
		ham.add(row(A, T1, { hop: 11 }));
		expect(await send(pre(0))).toEqual({});
	});

	test("a failing HAM call never breaks the hook and pauses mid-run polling", async () => {
		ham.set({ fail: "sender_unavailable" });
		expect(await send(pre(0))).toEqual({});
		const status = JSON.parse(fs.readFileSync(path.join(dir, "data", "status.json"), "utf8"));
		expect(status.error.text).toContain("sender_unavailable");
		ham.set({ fail: undefined });
		ham.add(row(A, T1));
		expect(await send(pre(1))).toEqual({});
		expect(injected(await send(pre(0)))).toContain(A);
	});

	test("tools mark mail handled through HAM and list what is left", async () => {
		ham.add(row(A, T1), row(B, T2));
		const tools = Object.fromEntries(mailboxTools({ project: async () => dir }).map((tool) => [tool.name, tool]));
		const signal = new AbortController().signal;
		const listed = JSON.parse((await tools.mailbox_list.handler({}, signal)) as string);
		expect(listed.map((item: { message_id: string }) => item.message_id)).toEqual([A, B]);
		expect(listed[0]).toMatchObject({ from: "mac/blue-owl", kind: "action", urgency: null, state: "queued" });

		const handled = JSON.parse((await tools.mailbox_handle.handler({ message_ids: [A] }, signal)) as string);
		expect(handled).toEqual([{ message_id: A, state: "handled" }]);
		expect(ham.calls().at(-1)).toEqual(["inbox", "handle", "--message", A]);
		const left = JSON.parse((await tools.mailbox_list.handler({}, signal)) as string);
		expect(left.map((item: { message_id: string }) => item.message_id)).toEqual([B]);
	});

	test("send, amend and cancel map to the HAM CLI", async () => {
		const tools = Object.fromEntries(mailboxTools({ project: async () => dir }).map((tool) => [tool.name, tool]));
		const signal = new AbortController().signal;
		await tools.mailbox_send.handler({ to: "main", body: "hi", kind: "fyi", reply_to: A, subject: "s" }, signal);
		await tools.mailbox_amend.handler({ message_id: A, body: "more" }, signal);
		await tools.mailbox_cancel.handler({ message_id: A, reason: "stop" }, signal);
		expect(ham.calls()).toEqual([
			["mail", "send", "--to", "main", "--kind", "fyi", "--reply-to", A, "--subject", "s", "--body", "hi"],
			["mail", "amend", "--message", A, "--body", "more"],
			["mail", "cancel", "--message", A, "--body", "stop"],
		]);
	});
});

describe("local backend", () => {
	let sender: LocalMailbox;
	const senderId = "sender-1";
	const me = { kind: "agent" as const, agent_id: senderId };

	beforeEach(() => {
		process.env.AGY_MAILBOX_BACKEND = "local";
		// Mail created two minutes ago has passed the local wake coalescing delay.
		sender = new LocalMailbox({ root: process.env.PI_MAILBOX_DIR, now: () => Date.now() / 1000 - 120 });
		sender.register({ session_ref: path.join(dir, "sender.jsonl"), agent_id: senderId, alias: "sender", cwd: dir });
	});
	/** The recipient has to be registered before it can be addressed; its SessionStart hook does that. */
	const register = () => send({ ...common(), hookEventName: "SessionStart" } as HookEvent);

	test("a claim delivers mail once and the tools complete it", async () => {
		await register();
		const message = sender.send(me, "proj", { body: "please check", kind: "action" });
		const text = injected(await send(pre(0)));
		expect(text).toContain(message.message_id);
		expect(text).toContain("please check");
		expect(sender.message(message.message_id)?.state).toBe("delivered");
		expect(await send(pre(0))).toEqual({});

		const tools = Object.fromEntries(mailboxTools({ project: async () => path.join(dir, "proj") }).map((tool) => [tool.name, tool]));
		const signal = new AbortController().signal;
		const handled = JSON.parse((await tools.mailbox_handle.handler({ message_ids: [message.message_id] }, signal)) as string);
		expect(handled).toEqual([{ message_id: message.message_id, state: "handled" }]);
	});

	test("amend is injected into the running work; cancel terminates it", async () => {
		await register();
		const message = sender.send(me, "proj", { body: "work", kind: "action" });
		await send(pre(0));
		await Bun.sleep(20);
		sender.urgent(me, message.message_id, "amend", "also tests");
		const amended = await send(pre(1));
		expect(injected(amended)).toContain("also tests");

		await Bun.sleep(20);
		sender.urgent(me, message.message_id, "cancel", "never mind");
		const cancelled = await send(pre(2));
		expect(cancelled.terminationBehavior).toBe("terminate");
		expect(injected(await send(pre(0)))).toContain("never mind");
	});

	test("Stop continues with queued action mail", async () => {
		await register();
		sender.send(me, "proj", { body: "idle work", kind: "action" });
		const out = await send(stopEvent());
		expect(out.decision).toBe("continue");
		expect(out.reason).toContain("idle work");
	});
});
