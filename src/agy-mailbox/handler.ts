// Hook entry logic: opens this conversation's mail source and runs the delivery policy for the event.
import fs from "node:fs";
import path from "node:path";
import { ConversationState, dataDir, pruneState, type HookEvent, type HookOutput } from "../shared/hook.ts";
import { initialState, preInvocation, stop, BACKOFF_MS, type MailState } from "./delivery.ts";
import { adoptHerdrEnv, chooseBackend } from "./env.ts";
import { openLocal, registerLocal } from "./local-agent.ts";
import { HamSource, LocalSource, type MailSource } from "./source.ts";
import { Trace } from "./vendor/pi-mailbox/src/trace.ts";

export const PLUGIN = "agy-mailbox";

async function openSource(ev: HookEvent, state: MailState): Promise<MailSource> {
	state.backend ??= await chooseBackend();
	if (state.backend === "ham") return new HamSource(state, ev.cwd || ev.workspacePaths?.[0] || process.cwd());
	const mailbox = openLocal();
	return new LocalSource(mailbox, registerLocal(mailbox, ev, dataDir(PLUGIN)));
}

/** What `mailbox_why` reports: the latest hook run, whichever conversation it was. */
function writeStatus(ev: HookEvent, state: MailState): void {
	const status = JSON.stringify({ conversationId: ev.conversationId, backend: state.backend, terminal: state.terminal, error: state.error });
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
	adoptHerdrEnv();
	const conversation = new ConversationState<MailState>(PLUGIN, ev.conversationId, initialState);
	const state = conversation.load();
	const before = JSON.stringify(state);
	const trace = new Trace(dataDir(PLUGIN), ev.conversationId);
	let out: HookOutput = {};
	try {
		const source = await openSource(ev, state);
		if (ev.hookEventName === "SessionStart") pruneState(PLUGIN);
		else if (ev.hookEventName === "PreInvocation") out = await preInvocation(ev, state, source, trace);
		else if (ev.hookEventName === "Stop") out = await stop(ev, state, source, trace);
		state.error = undefined;
	} catch (error) {
		// Mail is best effort inside a run: record why, back off mid-run polling, and let the model carry on.
		const text = error instanceof Error ? error.message : String(error);
		state.error = { text: text.slice(0, 400), at: Date.now() };
		state.backoffUntil = Date.now() + BACKOFF_MS;
		trace.write("error", { event: ev.hookEventName, text: text.slice(0, 400) });
	}
	if (JSON.stringify(state) !== before) conversation.save(state);
	writeStatus(ev, state);
	return out;
}
