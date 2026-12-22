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

const ENV_KEYS = ["HERDR_BIN_PATH", "HERDR_PANE_ID", "FAKE_HERDR_AGENT", "FAKE_HAM_BELLS", "AGY_MAILBOX_HAM", "PLUGIN_DATA", "AGY_MAILBOX_BACKEND", "HERDR_AGENT_MESSENGER_ROOT", "FAKE_HAM_DB", "HERDR_AGENT_LEDGER_DIR", "PI_MAILBOX_DIR"];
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
		FAKE_HAM_BELLS: path.join(dir, "ledger", "bell"),
		HERDR_AGENT_LEDGER_DIR: path.join(dir, "ledger"),
		PI_MAILBOX_DIR: path.join(dir, "local"),
	});
	// A stub herdr whose `api snapshot` reports the pane's agent (FAKE_HERDR_AGENT, agy unless a test says otherwise).
	const herdr = path.join(dir, "herdr");
	fs.writeFileSync(herdr, `#!/bin/sh\necho '{"result":{"snapshot":{"agents":[{"pane_id":"w1:p2","agent":"'"$FAKE_HERDR_AGENT"'"}]}}}'\n`, { mode: 0o700 });
	Object.assign(process.env, { HERDR_BIN_PATH: herdr, HERDR_PANE_ID: "w1:p2", FAKE_HERDR_AGENT: "agy" });
	bellTick = Date.now() / 1000;
});
afterEach(() => {
	for (const key of ENV_KEYS) {
		if (saved[key] === undefined) delete process.env[key];
		else process.env[key] = saved[key];
	}
	fs.rmSync(dir, { recursive: true, force: true });
});

const common = () => ({ conversationId: "conv-1", cwd: path.join(dir, "proj"), transcriptPath: path.join(dir, "brain", "conv-1", ".system_generated", "logs", "transcript_full.jsonl") });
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

describe("HAM receiver protocol", () => {
	/** agy reports transcript_full.jsonl to hooks; HAM names the session by the sibling transcript.jsonl. */
	const transcript = () => path.join(dir, "brain", "conv-1", ".system_generated", "logs", "transcript.jsonl");
	let step = 0;
	const runtime = (command: string) => ham.runtime().filter(([name]) => name === command);
	const states = () => ham.state().messages.map((message: { state?: string }) => message.state ?? "queued");
	const stateFile = () => path.join(dir, "data", "state", "conv-1.json");
	const editState = (change: (state: Record<string, any>) => void) => {
		const state = JSON.parse(fs.readFileSync(stateFile(), "utf8"));
		change(state);
		fs.writeFileSync(stateFile(), JSON.stringify(state));
	};
	/** What agy writes after a hook returns: the injected text as a wrapped system message. */
	const recordInjection = (text: string, stepIndex = (step += 3)) => {
		const wrapped = "The following is a <SYSTEM_MESSAGE> not actually sent by the user. It is a message from the system.\n" + text;
		fs.mkdirSync(path.dirname(transcript()), { recursive: true });
		fs.appendFileSync(transcript(), JSON.stringify({ step_index: stepIndex, source: "SYSTEM_SDK", type: "SYSTEM_MESSAGE", status: "DONE", content: wrapped }) + "\n");
		return stepIndex;
	};

	beforeEach(() => {
		step = 0;
		ham.set({ receiver: true });
	});

	test("claim, injection, transcript record, then the ACK from a later hook", async () => {
		ham.add(row(A, T1));
		const out = await send(pre(0));
		const text = injected(out);
		expect(text).toContain("HAM_CLAIM_");
		expect(text).toContain("body of aaaa");
		expect(runtime("register")[0][1]).toMatchObject({ client: "antigravity-cli", session_ref: transcript() });
		expect(runtime("claim")[0][1].wake).toBeUndefined();
		expect(states()).toEqual(["delivering"]);

		const entry = recordInjection(text, 7);
		expect(await send(pre(1))).toEqual({});
		expect(runtime("applied")[0][1]).toMatchObject({ entry_id: String(entry), marker: expect.stringContaining("HAM_CLAIM_") });
		expect(states()).toEqual(["delivered"]);
		expect(await send(pre(0))).toEqual({});
		expect(runtime("claim").map(([, data]) => data.claim_id)).toHaveLength(2); // the second finds nothing queued
		expect(states()).toEqual(["delivered"]);
	});

	test("an unconfirmed claim is retried, then released as unknown, and a late record is still ACKed", async () => {
		ham.add(row(A, T1));
		const text = injected(await send(pre(0)));
		await send(pre(1));
		expect(runtime("applied")).toHaveLength(0);
		// A record carrying the marker with other bytes is the transcript's business, not an ACK.
		const marker = /HAM_CLAIM_\S+/.exec(text)![0];
		recordInjection(`${marker}\nnot the claimed bytes`, 4);
		await send(pre(2));
		expect(runtime("applied")).toHaveLength(1);
		expect(states()).toEqual(["delivering"]);

		editState((state) => (state.claims[0].sentAt -= 10 * 60_000));
		await send(pre(3));
		expect(runtime("release")[0][1]).toMatchObject({ disposition: "unknown" });
		expect(ham.state().claims[0].unknown).toBe(true);
		await send(pre(4));
		expect(runtime("release")).toHaveLength(1);

		recordInjection(text, 9);
		editState((state) => (state.claims[0].scannedAt = 0));
		await send(pre(5));
		expect(states()).toEqual(["delivered"]);
	});

	test("after a restart that lost the local state, HAM's pending claims are confirmed", async () => {
		ham.add(row(A, T1));
		const text = injected(await send(pre(0)));
		fs.rmSync(stateFile());
		await send({ ...common(), hookEventName: "SessionStart" } as HookEvent);
		expect(JSON.parse(fs.readFileSync(stateFile(), "utf8")).claims).toHaveLength(1);
		recordInjection(text, 5);
		await send(pre(1));
		expect(states()).toEqual(["delivered"]);
	});

	test("an urgent amend is claimed for the run that works on its thread; a cancel terminates", async () => {
		ham.add(row(A, T1));
		await send(pre(0));
		ham.add(row(B, T1, { urgency: "amend", reply_to: A, body: "also tests" }));
		ring();
		const amended = injected(await send(pre(1)));
		expect(amended).toContain("[action · amend]");
		expect(runtime("claim")[1][1]).toMatchObject({ urgent: ["amend"], message_ids: [B] });

		ham.add(row(C, T1, { urgency: "cancel", reply_to: A, body: "stop" }));
		ring();
		const cancelled = await send(pre(2));
		expect(cancelled.terminationBehavior).toBe("terminate");
		expect(runtime("claim")).toHaveLength(2);
		expect(injected(await send(pre(0)))).toContain("[action · cancel]");
	});

	test("Stop only continues; the bundle is claimed by the next PreInvocation", async () => {
		await send(pre(0));
		const claimsBefore = runtime("claim").length;
		ham.add(row(A, T1));
		const out = await send(stopEvent());
		expect(out.decision).toBe("continue");
		expect(out.reason).not.toContain("HAM_CLAIM_");
		expect(out.reason).not.toContain("mailbox_list");
		expect(runtime("claim")).toHaveLength(claimsBefore);
		// The continuation's first model call need not be numbered 0: the claim is due anyway.
		expect(injected(await send(pre(3)))).toContain(A);
		expect(runtime("claim")).toHaveLength(claimsBefore + 1);
		expect(await send(pre(4))).toEqual({});
		expect(await send(stopEvent({ continuationActive: true }))).toEqual({});
	});

	test("not participating: nothing is injected and the mail is not read another way", async () => {
		ham.set({ role: null });
		ham.add(row(A, T1));
		expect(await send(pre(0))).toEqual({});
		expect(await send(stopEvent())).toEqual({});
		expect(states()).toEqual(["queued"]);
		// The claim attempt is traced with HAM's reason, and the trace never holds mail text.
		const trace = fs.readFileSync(path.join(dir, "data", "trace", "conv-1.jsonl"), "utf8");
		const lines = trace.trim().split("\n").map((line) => JSON.parse(line));
		expect(lines).toContainEqual(expect.objectContaining({ event: "runtime", command: "claim", reason: "not_participating" }));
		expect(lines).toContainEqual(expect.objectContaining({ event: "runtime", command: "inspect", role: null }));
		expect(lines).toContainEqual(expect.objectContaining({ event: "runtime", command: "register" }));
		expect(trace).not.toContain("body of aaaa");
	});

	test("subagent conversations never receive", async () => {
		ham.add(row(A, T1));
		expect(await send({ ...pre(0), rootConversationId: "conv-root" } as HookEvent)).toEqual({});
		expect(ham.runtime()).toHaveLength(0);
	});

	test("an older HAM falls back to reading, remembered per host, and the choice is kept per conversation", async () => {
		ham.set({ receiver: false });
		ham.add(row(A, T1));
		expect(injected(await send(pre(0)))).toContain(A);
		expect(runtime("register")).toHaveLength(1);
		ham.add(row(B, T2));
		await send({ ...pre(0), conversationId: "conv-2" } as HookEvent);
		expect(runtime("register")).toHaveLength(1);

		// Upgraded HAM: conversations already reading keep reading, so mail is never injected both ways.
		ham.set({ receiver: true });
		ham.add(row(C, T1));
		expect(injected(await send(pre(0)))).not.toContain("HAM_CLAIM_");
		expect(runtime("claim")).toHaveLength(0);
	});

	test("transient failures never switch to reading; the receiver is retried by the next hook", async () => {
		ham.add(row(A, T1));
		for (const failure of ["native_session_pending", "stale_session", "invalid_session", "sender_unavailable"]) {
			ham.set({ fail: failure });
			expect(await send(pre(0))).toEqual({});
		}
		// Not even after a long wait: the state never records a pending session timeout.
		ham.set({ fail: undefined });
		expect(injected(await send(pre(0)))).toContain("HAM_CLAIM_");
		expect(states()).toEqual(["delivering"]);
	});

	test("a session Herdr reports a moment late is claimed by the first hook that works, not lost for the run", async () => {
		ham.set({ session: "pending" });
		ham.add(row(A, T1));
		expect(await send(pre(0))).toEqual({});
		expect(await send(pre(1))).toEqual({});
		ham.set({ session: undefined });
		editState((state) => (state.backoffUntil = 0));
		const text = injected(await send(pre(2)));
		expect(text).toContain("HAM_CLAIM_");
		expect(text).toContain(A);
		// done once: the following calls and the next prompt claim nothing more
		expect(await send(pre(3))).toEqual({});
		expect(runtime("claim")).toHaveLength(1);
	});

	test("a one-call turn that missed the claim still delivers: at Stop for action mail, else with the next prompt", async () => {
		ham.set({ session: "pending" });
		ham.add(row(A, T1, { kind: "fyi" }));
		expect(await send(pre(0))).toEqual({});
		ham.set({ session: undefined });
		expect(await send(stopEvent())).toEqual({});
		expect(injected(await send(pre(0)))).toContain(A);

		ham.set({ session: "pending" });
		ham.add(row(B, T2));
		const other = (event: HookEvent) => ({ ...event, conversationId: "conv-2" }) as HookEvent;
		await send(other(pre(0)));
		ham.set({ session: undefined });
		expect((await send(other(stopEvent()))).decision).toBe("continue");
		expect(injected(await send(other(pre(0))))).toContain(B);
	});

	test("unsupported_client switches to reading only when Herdr confirms this pane is agy", async () => {
		ham.set({ receiver: false });
		ham.add(row(A, T1));
		process.env.FAKE_HERDR_AGENT = "omp";
		expect(await send(pre(0))).toEqual({});
		expect(fs.existsSync(path.join(dir, "data", "ham-receiver.json"))).toBe(false);
		delete process.env.HERDR_PANE_ID;
		expect(await send(pre(0))).toEqual({});
		process.env.HERDR_PANE_ID = "w1:p2";
		process.env.FAKE_HERDR_AGENT = "agy";
		expect(injected(await send(pre(0)))).toContain(A);
		expect(runtime("claim")).toHaveLength(0);
	});

	test("a registered conversation stays on the receiver even if HAM later answers unsupported_client", async () => {
		await send(pre(0));
		ham.set({ receiver: false });
		ham.add(row(A, T1));
		expect(await send(pre(0))).toEqual({});
		expect(states()).toEqual(["queued"]);
		expect(JSON.parse(fs.readFileSync(path.join(dir, "data", "status.json"), "utf8")).mode).toBe("receiver");
	});

	test("mid-run calls skip mail during the backoff after a failure", async () => {
		ham.set({ fail: "sender_unavailable" });
		await send(pre(0));
		ham.set({ fail: undefined });
		const calls = ham.runtime().length;
		expect(await send(pre(1))).toEqual({});
		expect(ham.runtime()).toHaveLength(calls);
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
