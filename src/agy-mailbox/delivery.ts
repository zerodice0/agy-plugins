// When mail reaches the model. This mirrors pi-mailbox's queue, mapped onto agy's hook points:
//
//   pi                                   agy
//   before_agent_start (prompt carries   PreInvocation with invocationNum 0: everything queued, urgent
//     queued mail)                         mail first (the bundle orders by age and flags amend/cancel)
//   idle wake (action mail, quiet,       Stop at a normal end of turn: `continue` once with the bundle
//     claim admitted)                      (action or urgent mail only; FYI waits for the next prompt)
//   amend steered into the run on        PreInvocation mid-run: injected when the amended thread is one
//     that thread                          this run is working on, otherwise it waits for idle
//   cancel aborts the run on that        PreInvocation mid-run: terminate with an error message; the
//     thread, then a report turn           cancel stays queued and is delivered first with the next prompt
//
// Nothing can start a turn from outside agy, so there is no idle wake-up (see the README).
import { mayContinue, systemStep, type HookOutput, type PreInvocationEvent, type StopEvent } from "../shared/hook.ts";
import { bellTime, type Delivery, type MailSource } from "./source.ts";

/** Per-conversation state shared by every hook invocation (each is a new process). */
export interface MailState {
	backend?: "ham" | "local";
	terminal?: string;
	injected: string[];
	wakes: number[];
	/** Threads injected into the run in progress; cleared when the run stops. */
	activeThreads: string[];
	/** Doorbell mtime and time of the last mid-run check. */
	bellAt: number;
	checkedAt: number;
	/** Mid-run checks pause after a failure until this time (ms). */
	backoffUntil: number;
	error?: { text: string; at: number };
}
export const initialState = (): MailState => ({ injected: [], wakes: [], activeThreads: [], bellAt: 0, checkedAt: 0, backoffUntil: 0 });

/** Mid-run checks look at the doorbell; without one (or with it unchanged) they still sweep this often. */
export const SWEEP_MS = 30_000;
export const BACKOFF_MS = 60_000;
export const SOURCE_SERVER = "agy-mailbox_mailbox";

export interface Trace {
	write(event: string, fields?: Record<string, unknown>): void;
}

/** The bundle with a pointer to where the tools it names live (pi's bundle text is written for pi). */
function bundleText(delivery: Delivery): string {
	return (
		`[agy-mailbox] Mail delivered by the agy-mailbox plugin. The tools named in it (mailbox_list, mailbox_handle, mailbox_send, ...) ` +
		`are on the MCP server "${SOURCE_SERVER}" (call_mcp_tool).\n` +
		delivery.text
	);
}

function inject(state: MailState, delivery: Delivery, trace: Trace, mode: string): HookOutput {
	for (const thread of delivery.threads) if (!state.activeThreads.includes(thread)) state.activeThreads.push(thread);
	trace.write("injected", { mode, messages: delivery.ids.length });
	return { injectSteps: [systemStep(bundleText(delivery), "agy-mailbox")] };
}

export async function preInvocation(
	ev: PreInvocationEvent,
	state: MailState,
	source: MailSource,
	trace: Trace,
	now = Date.now(),
): Promise<HookOutput> {
	const natural = ev.invocationNum === 0;
	const bell = bellTime(source.bellFile());
	if (!natural) {
		if (now < state.backoffUntil) return {};
		const rung = bell !== undefined && bell !== state.bellAt;
		if (!rung && now - state.checkedAt < SWEEP_MS) return {};
	}
	const peek = await source.peek();
	state.bellAt = bell ?? state.bellAt;
	state.checkedAt = now;
	if (!peek.queued_total) return {};

	if (natural) {
		const delivery = await source.deliver({ mode: "natural" });
		return delivery ? inject(state, delivery, trace, "natural") : {};
	}
	// Mid-run only urgent mail about work this run is doing interrupts; everything else waits for idle.
	const onThread = (thread: string) => state.activeThreads.includes(thread);
	const cancels = peek.urgent.filter((item) => item.urgency === "cancel" && onThread(item.thread_id));
	if (cancels.length) {
		state.activeThreads = [];
		trace.write("cancel", { messages: cancels.length });
		return {
			injectSteps: [
				{
					errorMessage: {
						userMessage:
							"agy-mailbox: the sender cancelled the mail this run is working on, so the run was stopped. " +
							"Send any prompt and the agent will first report what it had already done.",
					},
				},
			],
			terminationBehavior: "terminate",
		};
	}
	const amends = peek.urgent.filter((item) => item.urgency === "amend" && onThread(item.thread_id));
	if (!amends.length) return {};
	const delivery = await source.deliver({ mode: "urgent", kinds: ["amend"], ids: amends.map((item) => item.message_id) });
	return delivery ? inject(state, delivery, trace, "amend") : {};
}

export async function stop(ev: StopEvent, state: MailState, source: MailSource, trace: Trace): Promise<HookOutput> {
	// The run is over whatever the reason; the next one starts with no active threads.
	state.activeThreads = [];
	if (!mayContinue(ev)) return {};
	const peek = await source.peek();
	if (!peek.has_action) return {};
	const delivery = await source.deliver({ mode: "wake" });
	if (!delivery) return {};
	state.activeThreads = [...delivery.threads];
	trace.write("injected", { mode: "stop", messages: delivery.ids.length });
	return { decision: "continue", reason: bundleText(delivery) };
}
