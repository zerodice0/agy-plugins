// Where mail comes from. Both sources answer the same two questions for the delivery policy:
// what is waiting (`peek`, never changes mail state) and "hand me this mail now" (`deliver`).
//
// - HAM: HAM's `ledger runtime` receiver protocol only accepts the OMP and pi clients, so an agy pane reads
//   its mailbox the way HAM's skill does for Codex: view-only `inbox read`, and the model completes mail with
//   `inbox handle`. HAM keeps such mail `queued` until it is handled, so this source remembers which ids it
//   already injected (the conversation state) instead of claiming them.
// - local: pi-mailbox's file mailbox, with its full claim/applied protocol.
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ledgerDirectory } from "./env.ts";
import { hamCli } from "./ham-cli.ts";
import { array, mailRecord, record } from "./vendor/pi-mailbox/src/ham.ts";
import {
	BUNDLE_MESSAGES,
	renderBundle,
	type LocalMailbox,
	type StoredMessage,
} from "./vendor/pi-mailbox/src/local.ts";
import { DEFAULT_THRESHOLDS, type NativeAgent, type Urgency, type UrgentItem } from "./vendor/pi-mailbox/src/types.ts";

export interface Peek {
	urgent: UrgentItem[];
	queued_total: number;
	/** Action mail or urgent mail: what justifies spending a model turn at idle. FYI alone waits for the next prompt. */
	has_action: boolean;
}
export interface Delivery {
	/** Bundle text for the model. */
	text: string;
	threads: string[];
	ids: string[];
	/** The text is only a prompt to continue; the next PreInvocation must claim the mail, whatever its invocationNum. */
	claimNext?: boolean;
}
export type DeliverRequest =
	| { mode: "natural" }
	| { mode: "wake" }
	| { mode: "urgent"; kinds: Urgency[]; ids: string[] };

export interface MailSource {
	readonly name: "ham" | "local";
	/** Natural delivery can go straight to a claim, without a `peek` first. */
	readonly directClaim?: boolean;
	/** File whose mtime moves when this session's mail changes (a doorbell), if it can be named yet. */
	bellFile(): string | undefined;
	/** Settle deliveries made by earlier hooks (the receiver protocol confirms them from the transcript). */
	confirm?(): Promise<void>;
	peek(): Promise<Peek>;
	deliver(request: DeliverRequest): Promise<Delivery | undefined>;
}

/** The part of the conversation state the HAM source reads and updates. */
export interface HamState {
	terminal?: string;
	/** Ids already injected into this conversation, newest last. */
	injected: string[];
	/** Start times (ms) of idle-time continuations in the last hour. */
	wakes: number[];
}
const INJECTED_KEEP = 500;
const HOUR_MS = 3_600_000;

const byAge = (a: StoredMessage, b: StoredMessage) => a.created_at - b.created_at || a.message_id.localeCompare(b.message_id);

/** Bundle for the longest prefix of `rows` that fits HAM-sized bounds, or undefined when nothing fits. */
function bundle(rows: StoredMessage[]): { text: string; rows: StoredMessage[] } | undefined {
	const marker = "AGY_MAIL_" + randomUUID().replace(/-/g, "").slice(0, 12);
	for (let count = Math.min(rows.length, BUNDLE_MESSAGES); count > 0; count--) {
		const chosen = rows.slice(0, count);
		const text = renderBundle(chosen, marker);
		if (text !== undefined) return { text, rows: chosen };
	}
	return undefined;
}

function delivery(text: string, rows: readonly StoredMessage[]): Delivery {
	return { text, threads: [...new Set(rows.map((row) => row.thread_id))], ids: rows.map((row) => row.message_id) };
}

/** `quote(terminal, safe="._-:")` as HAM names a terminal's bell file. */
const bellName = (terminal: string) =>
	encodeURIComponent(terminal)
		.replace(/%3A/g, ":")
		.replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());

export class HamSource implements MailSource {
	readonly name = "ham";
	private rows: StoredMessage[] = [];

	constructor(
		private readonly state: HamState,
		private readonly cwd: string,
	) {}

	bellFile(): string | undefined {
		return this.state.terminal ? path.join(ledgerDirectory(), "bell", bellName(this.state.terminal)) : undefined;
	}

	async peek(): Promise<Peek> {
		const reply = await hamCli(this.cwd, ["inbox", "read", "--verbose", "--limit", "100"]);
		const terminal = typeof reply.terminal_id === "string" ? reply.terminal_id : "";
		if (terminal) this.state.terminal = terminal;
		const seen = new Set(this.state.injected);
		this.rows = array(reply.messages)
			.map(record)
			.filter((row) => row.state === "queued" && !seen.has(String(row.message_id)) && Number(row.hop ?? 0) <= DEFAULT_THRESHOLDS.max_hop)
			.map((row): StoredMessage => {
				const mail = mailRecord(row, terminal);
				return {
					message_id: mail.message_id, thread_id: mail.thread_id, reply_to: mail.reply_to, subject: mail.subject,
					sender: mail.sender, sender_label: mail.sender, recipient: terminal, recipient_label: "this session",
					kind: mail.kind === "action" ? "action" : "fyi", urgency: mail.urgency, hop: Number(row.hop ?? 0),
					body: mail.body ?? "", created_at: mail.created_at, state: "queued", updated_at: mail.created_at,
					claim_id: null, claimed_generation: null, via: null, evidence: null, hold_reason: null,
					delivered_at: null, handled_at: null,
				};
			})
			.sort(byAge);
		return {
			urgent: this.rows.flatMap((row) =>
				row.urgency ? [{ message_id: row.message_id, urgency: row.urgency, target_message_id: row.reply_to ?? "", thread_id: row.thread_id }] : [],
			),
			queued_total: this.rows.length,
			has_action: this.rows.some((row) => row.kind === "action" || row.urgency),
		};
	}

	async deliver(request: DeliverRequest): Promise<Delivery | undefined> {
		let rows = this.rows;
		if (request.mode === "urgent") {
			rows = rows.filter((row) => row.urgency && request.kinds.includes(row.urgency) && request.ids.includes(row.message_id));
		} else if (request.mode === "wake") {
			const now = Date.now();
			this.state.wakes = this.state.wakes.filter((at) => now - at < HOUR_MS);
			if (this.state.wakes.length >= DEFAULT_THRESHOLDS.wakes_per_hour) return undefined;
			const trigger = rows.find((row) => row.kind === "action" || row.urgency);
			if (!trigger) return undefined;
			// Like HAM's wake claim, the bundle always carries the message that justified the wake.
			if (!rows.slice(0, BUNDLE_MESSAGES).includes(trigger)) rows = [...rows.slice(0, BUNDLE_MESSAGES - 1), trigger].sort(byAge);
		}
		const fitted = bundle(rows);
		if (!fitted) return undefined;
		this.state.injected = [...this.state.injected, ...fitted.rows.map((row) => row.message_id)].slice(-INJECTED_KEEP);
		if (request.mode === "wake") this.state.wakes.push(Date.now());
		return delivery(fitted.text, fitted.rows);
	}
}

export class LocalSource implements MailSource {
	readonly name = "local";

	constructor(
		private readonly mailbox: LocalMailbox,
		private readonly agent: NativeAgent,
	) {}

	bellFile(): string {
		return path.join(this.mailbox.bellDirectory(), this.agent.agent_id);
	}

	async peek(): Promise<Peek> {
		const record = this.mailbox.agent(this.agent.agent_id);
		if (!record) return { urgent: [], queued_total: 0, has_action: false };
		const { urgent, queued_total, has_action } = this.mailbox.inspect(record);
		return { urgent, queued_total, has_action };
	}

	async deliver(request: DeliverRequest): Promise<Delivery | undefined> {
		const identity = { terminal_id: this.agent.terminal_id, agent_id: this.agent.agent_id, generation: this.agent.generation };
		const claim = await this.mailbox.call("claim", {
			...identity,
			...(request.mode === "wake" ? { wake: true } : request.mode === "urgent" ? { urgent: request.kinds, message_ids: request.ids } : { wake: false }),
		});
		if (claim.claim_id === null) return undefined;
		// The bundle goes out in this hook's own output, so acceptance is recorded right away; pi can only
		// confirm it later from its session journal.
		await this.mailbox.call("applied", {
			claim_id: claim.claim_id, agent_id: claim.agent_id, generation: claim.generation, session_ref: claim.session_ref,
			marker: claim.marker, content_sha256: claim.content_sha256, entry_id: `agy:${claim.claim_id}`,
		});
		return {
			text: claim.message.content,
			threads: [...new Set(claim.messages.map((message) => message.thread_id))],
			ids: claim.messages.map((message) => message.message_id),
		};
	}
}

/** Doorbell mtime in ms; undefined when there is no file (or no doorbell yet). */
export function bellTime(file: string | undefined): number | undefined {
	if (!file) return undefined;
	try {
		return fs.statSync(file).mtimeMs;
	} catch {
		return undefined;
	}
}
