// Hook entry logic: opens this conversation's mail source and runs the delivery policy for the event.
import fs from "node:fs";
import path from "node:path";
import { ConversationState, dataDir, pruneState, type HookEvent, type HookOutput } from "../shared/hook.ts";
import { initialState, preInvocation, stop, BACKOFF_MS, type MailState } from "./delivery.ts";
import { adoptHerdrEnv, chooseBackend, expandHome, paneIsAgy } from "./env.ts";
import { hamRoot, setHookBudget } from "./ham-cli.ts";
import { openLocal, registerLocal } from "./local-agent.ts";
import { HamReceiverSource, type TraceSink } from "./receiver.ts";
import { HamSource, LocalSource, type MailSource } from "./source.ts";
import { Trace } from "./vendor/pi-mailbox/src/trace.ts";
import { ReceiverError } from "./vendor/pi-mailbox/src/types.ts";

export const PLUGIN = "agy-mailbox";

/** Hooks are killed after their timeout (25 s in hooks.json); HAM calls stop starting well before that. */
const PENDING_BACKOFF_MS = 2_000;
const BUDGET_MS = 20_000;
/** A HAM without the Antigravity receiver is looked at again after this, in case it was upgraded. */
const UNSUPPORTED_TTL_MS = 12 * 3_600_000;

/** Whether this host's HAM accepted the receiver protocol, remembered per HAM plugin root so hooks skip the probe. */
async function hostSupport(remember?: boolean): Promise<boolean | undefined> {
	const file = path.join(dataDir(PLUGIN), "ham-receiver.json");
	const root = await hamRoot();
	if (remember !== undefined) {
		fs.writeFileSync(file, JSON.stringify({ root, supported: remember, at: Date.now() }));
		return remember;
	}
	try {
		const known = JSON.parse(fs.readFileSync(file, "utf8")) as { root?: string; supported?: boolean; at?: number };
		if (known.root === root && (known.supported || Date.now() - (known.at ?? 0) < UNSUPPORTED_TTL_MS)) return known.supported;
	} catch {
		// never probed
	}
	return undefined;
}

/**
 * HAM with the Antigravity receiver protocol claims and ACKs mail; an older HAM only lets the session read its
 * inbox. The way is chosen once per conversation and a successful registration is final: switching later
 * could inject mail through both ways.
 *
 * Reading is chosen only when HAM says `unsupported_client` AND Herdr confirms this pane is Antigravity CLI,
 * because HAM returns the same error when the slot's agent differs from the requested client. Every other
 * failure (session not reported yet, stale session, invalid transcript path, timeouts) injects nothing in this
 * hook and is retried with the receiver in the next one.
 */
async function openHam(ev: HookEvent, state: MailState, trace: TraceSink): Promise<MailSource> {
	const cwd = ev.cwd || ev.workspacePaths?.[0] || process.cwd();
	// agy reports transcript_full.jsonl; HAM names the session by the sibling transcript.jsonl.
	const transcript = ev.transcriptPath ? path.join(path.dirname(path.normalize(expandHome(ev.transcriptPath))), "transcript.jsonl") : "";
	const pull = () => {
		state.mode = "pull";
		return new HamSource(state, cwd);
	};
	if (state.mode === "pull") return pull();
	const receiver = new HamReceiverSource(state, cwd, transcript, trace);
	if (state.mode === "receiver") return receiver;
	const forced = process.env.AGY_MAILBOX_HAM;
	if (forced === "pull" || (forced !== "receiver" && (await hostSupport()) === false)) return pull();
	try {
		await receiver.register();
	} catch (error) {
		if (!(error instanceof ReceiverError) || error.code !== "unsupported_client" || !(await paneIsAgy())) throw error;
		await hostSupport(false);
		return pull();
	}
	state.mode = "receiver";
	await hostSupport(true);
	return receiver;
}

async function openSource(ev: HookEvent, state: MailState, trace: TraceSink): Promise<MailSource> {
	state.backend ??= await chooseBackend();
	if (state.backend === "ham") return openHam(ev, state, trace);
	const mailbox = openLocal();
	return new LocalSource(mailbox, registerLocal(mailbox, ev, dataDir(PLUGIN)));
}

/** What `mailbox_why` reports: the latest hook run, whichever conversation it was. */
function writeStatus(ev: HookEvent, state: MailState): void {
	const status = JSON.stringify({
		conversationId: ev.conversationId, backend: state.backend, mode: state.mode, terminal: state.terminal,
		unconfirmed: state.claims.length || undefined, error: state.error,
	});
	const file = path.join(dataDir(PLUGIN), "status.json");
	try {
		if (fs.readFileSync(file, "utf8") === status) return;
	} catch {
		// first write
	}
	fs.writeFileSync(file, status);
}

export async function handleEvent(ev: HookEvent): Promise<HookOutput> {
	if (ev.hookEventName !== "SessionStart" && ev.hookEventName !== "PreInvocation" && ev.hookEventName !== "Stop") return {};
	// Subagents never receive mail; the root conversation owns the mailbox (as with pi-subagents).
	if (ev.rootConversationId && ev.rootConversationId !== ev.conversationId) return {};
	setHookBudget(BUDGET_MS);
	adoptHerdrEnv();
	const conversation = new ConversationState<MailState>(PLUGIN, ev.conversationId, initialState);
	const state = conversation.load();
	// After a failure, mid-run model calls skip mail entirely (not even opening the source) for a minute.
	if (ev.hookEventName === "PreInvocation" && ev.invocationNum > 0 && Date.now() < state.backoffUntil) return {};
	const before = JSON.stringify(state);
	const trace = new Trace(dataDir(PLUGIN), ev.conversationId);
	let out: HookOutput = {};
	try {
		const source = await openSource(ev, state, trace);
		if (ev.hookEventName === "SessionStart") {
			pruneState(PLUGIN);
			await source.confirm?.();
		}
		else if (ev.hookEventName === "PreInvocation") out = await preInvocation(ev, state, source, trace);
		else if (ev.hookEventName === "Stop") out = await stop(ev, state, source, trace);
		state.error = undefined;
	} catch (error) {
		// Mail is best effort inside a run: record why, back off mid-run polling, and let the model carry on.
		const text = error instanceof Error ? error.message : String(error);
		state.error = { text: text.slice(0, 400), at: Date.now() };
		// Herdr reports the conversation to HAM from its own hook, which can run after ours: retry within seconds.
		const pending = error instanceof ReceiverError && error.code === "native_session_pending";
		state.backoffUntil = Date.now() + (pending ? PENDING_BACKOFF_MS : BACKOFF_MS);
		// The claim that belongs at the start of a run did not happen; the next hook that can claim does it.
		if (ev.hookEventName === "PreInvocation" && (ev.invocationNum === 0 || state.startClaimMissed)) state.startClaimMissed = true;
		trace.write("error", { event: ev.hookEventName, text: text.slice(0, 400) });
	}
	if (JSON.stringify(state) !== before) conversation.save(state);
	writeStatus(ev, state);
	return out;
}
