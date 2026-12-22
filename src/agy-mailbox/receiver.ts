// HAM's Antigravity CLI receiver protocol (`ledger runtime register|inspect|claim|applied|release`, the same
// commands OMP and pi use). The session claims mail inside a hook, injects the bundle exactly as HAM rendered
// it, and HAM accepts the delivery only when the agy transcript holds that system message. The transcript
// record appears after the hook has returned, so the ACK (`applied`) happens in a later hook.
//
// agy is never woken, and HAM admits a claim only for an active participant (repository mode on): with
// `not_participating` the mail stays queued and nothing is injected, mirroring the user's mode setting.
import fs from "node:fs";
import path from "node:path";
import { hamCli } from "./ham-cli.ts";
import type { DeliverRequest, Delivery, MailSource, Peek } from "./source.ts";
import { array, record } from "./vendor/pi-mailbox/src/ham.ts";
import { DEFAULT_THRESHOLDS, ReceiverError } from "./vendor/pi-mailbox/src/types.ts";

/** A claim whose transcript record has not been confirmed yet. */
export interface PendingClaim {
	claim_id: string;
	marker: string;
	content_sha256: string;
	/** The transcript path HAM bound the claim to; passed back unchanged. */
	session_ref: string;
	sentAt: number;
	/** Already released as `unknown` (the record may still show up, and `applied` is still tried). */
	unknown?: boolean;
	/** Last transcript scan of an `unknown` claim, which is only retried now and then. */
	scannedAt?: number;
}
/** Who HAM knows this conversation as, from `register`. */
export interface Registration {
	agent_id: string;
	terminal_id: string;
	generation: number;
	/** The doorbell file HAM touches when this terminal's mail changes. */
	bell?: string;
	at: number;
}
export interface ReceiverState {
	receiver?: Registration;
	claims: PendingClaim[];
	wakes: number[];
}

/** With no record this long after the claim, HAM is told the outcome is uncertain (it keeps the mail held). */
export const UNCONFIRMED_MS = 120_000;
/** Pending claims nobody ever confirmed are dropped from the local list after this. */
const CLAIM_KEEP_MS = 24 * 3_600_000;
export const REGISTRATION_TTL_MS = 10 * 60_000;
const LATE_RESCAN_MS = 60_000;
const TAIL_BYTES = 4 * 1024 * 1024;
const HOUR_MS = 3_600_000;

/**
 * The step_index of the newest transcript record that is a hook-injected system message holding `marker`.
 * Only the tail is read: the claim is recent. Records of other kinds (model text, tool output, user input)
 * can echo a marker but never count, exactly as in HAM's own check.
 */
export function findTranscriptStep(transcript: string, marker: string): number | undefined {
	for (const name of ["transcript.jsonl", "transcript_full.jsonl"]) {
		let descriptor: number | undefined;
		try {
			descriptor = fs.openSync(path.join(path.dirname(transcript), name), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
			const size = fs.fstatSync(descriptor).size;
			const length = Math.min(size, TAIL_BYTES);
			const buffer = Buffer.alloc(length);
			fs.readSync(descriptor, buffer, 0, length, size - length);
			const lines = buffer.toString("utf8").split("\n");
			if (size > length) lines.shift();
			for (let index = lines.length - 1; index >= 0; index--) {
				if (!lines[index].includes(marker)) continue;
				const step = JSON.parse(lines[index]) as { step_index?: unknown; source?: unknown; type?: unknown; content?: unknown };
				if (step.source === "SYSTEM_SDK" && step.type === "SYSTEM_MESSAGE" && typeof step.content === "string" && step.content.includes(marker) &&
					typeof step.step_index === "number" && Number.isInteger(step.step_index) && step.step_index >= 0) return step.step_index;
			}
		} catch {
			// no such transcript file, or a half-written line: try the next file, retry in a later hook
		} finally {
			if (descriptor !== undefined) fs.closeSync(descriptor);
		}
	}
	return undefined;
}

const runtime = (cwd: string, command: string, data: Record<string, unknown>) => hamCli(cwd, ["ledger", "runtime", command], undefined, data);

/** Short, body-free summary of a runtime reply for the trace: what HAM decided, never what the mail says. */
function summary(command: string, reply: Record<string, unknown>): Record<string, unknown> {
	const short = (id: unknown) => (typeof id === "string" ? id.slice(0, 8) : id);
	if (command === "claim") {
		return { claim: short(reply.claim_id), reason: reply.reason, via: reply.via, messages: Array.isArray(reply.messages) ? reply.messages.length : undefined };
	}
	if (command === "applied") return { receipts: Array.isArray(reply.receipts) ? reply.receipts.length : undefined };
	if (command === "release") return { released: reply.released, uncertain: reply.uncertain };
	return {
		role: reply.role ?? null, queued: reply.queued_total, action: reply.has_action, urgent: Array.isArray(reply.urgent) ? reply.urgent.length : undefined,
		pending_claims: Array.isArray(reply.pending_claims) ? reply.pending_claims.length : undefined,
	};
}

export interface TraceSink {
	write(event: string, fields?: Record<string, unknown>): void;
}

export class HamReceiverSource implements MailSource {
	readonly name = "ham";
	readonly directClaim = true;

	constructor(
		private readonly state: ReceiverState,
		private readonly cwd: string,
		/** Absolute path of this conversation's transcript.jsonl, as HAM requires it for register/claim. */
		private readonly transcript: string,
		private readonly trace: TraceSink = { write: () => undefined },
		private readonly now: () => number = Date.now,
	) {}

	/** One runtime call, traced as `runtime <command>` with HAM's decision or its error code. */
	private async traced(command: string, data: Record<string, unknown>): Promise<Record<string, unknown>> {
		try {
			const reply = await runtime(this.cwd, command, data);
			this.trace.write("runtime", { command, ...summary(command, reply) });
			return reply;
		} catch (error) {
			this.trace.write("runtime", { command, error: error instanceof ReceiverError ? error.code : "unexpected" });
			throw error;
		}
	}

	bellFile(): string | undefined {
		return this.state.receiver?.bell;
	}

	/** Registers this conversation with HAM and recovers claims HAM still lists as pending (a lost local state). */
	async register(): Promise<void> {
		const reply = await this.traced("register", { session_ref: this.transcript, client: "antigravity-cli" });
		const agent = record(reply.agent);
		const directory = typeof reply.bell_directory === "string" ? reply.bell_directory : "";
		const name = typeof reply.bell_name === "string" ? reply.bell_name : "";
		this.state.receiver = {
			agent_id: String(agent.agent_id), terminal_id: String(agent.terminal_id), generation: Number(agent.generation),
			bell: directory && name ? path.join(directory, name) : undefined, at: this.now(),
		};
		this.adopt(reply.pending_claims);
	}

	private adopt(claims: unknown): void {
		for (const item of Array.isArray(claims) ? claims : []) {
			const row = record(item);
			if (typeof row.claim_id !== "string" || this.state.claims.some((claim) => claim.claim_id === row.claim_id)) continue;
			this.state.claims.push({
				claim_id: row.claim_id, marker: String(row.marker), content_sha256: String(row.content_sha256),
				session_ref: String(row.session_ref ?? this.transcript), sentAt: this.now(),
			});
		}
	}

	/** Ensure a fresh enough registration exists; returns the identity every other call carries. */
	private async identity(): Promise<{ terminal_id: string; agent_id: string; generation: number }> {
		const known = this.state.receiver;
		if (!known || this.now() - known.at > REGISTRATION_TTL_MS) await this.register();
		const { terminal_id, agent_id, generation } = this.state.receiver!;
		return { terminal_id, agent_id, generation };
	}

	/**
	 * One runtime call with this session's identity; a changed Herdr session (`stale_session`) is re-registered
	 * once. Only inspect and claim take `terminal_id`; applied and release name the claim instead.
	 */
	private async call(command: string, data: Record<string, unknown>): Promise<Record<string, unknown>> {
		const request = async () => {
			const { terminal_id, ...agent } = await this.identity();
			return this.traced(command, { ...(command === "inspect" || command === "claim" ? { terminal_id } : {}), ...agent, ...data });
		};
		try {
			return await request();
		} catch (error) {
			if (!(error instanceof ReceiverError) || error.code !== "stale_session") throw error;
			await this.register();
			return request();
		}
	}

	/** ACK what the transcript now shows; tell HAM when a claim stays unconfirmed for too long. */
	async confirm(): Promise<void> {
		const claims = this.state.claims;
		for (const claim of [...claims]) {
			if (claim.unknown && this.now() - (claim.scannedAt ?? 0) < LATE_RESCAN_MS) continue;
			if (claim.unknown) claim.scannedAt = this.now();
			const step = findTranscriptStep(claim.session_ref, claim.marker);
			const drop = () => claims.splice(claims.indexOf(claim), 1);
			if (step !== undefined) {
				try {
					await this.call("applied", {
						claim_id: claim.claim_id, session_ref: claim.session_ref, marker: claim.marker,
						content_sha256: claim.content_sha256, entry_id: String(step),
					});
					drop();
					continue;
				} catch (error) {
					const code = error instanceof ReceiverError ? error.code : "";
					// A claim HAM no longer knows (released and requeued by an operator) is finished.
					if (code === "claim_not_found") {
						drop();
						continue;
					}
					// journal_unconfirmed: HAM does not see the claim's exact bytes in that record (yet); handled below.
					if (code !== "journal_unconfirmed") throw error;
				}
			}
			const age = this.now() - claim.sentAt;
			if (age > CLAIM_KEEP_MS) {
				drop();
			} else if (age > UNCONFIRMED_MS && !claim.unknown) {
				// The injection may or may not have happened, so never `not_applied`: HAM holds the mail and a
				// late transcript record can still be ACKed.
				await this.call("release", {
					claim_id: claim.claim_id, session_ref: claim.session_ref, marker: claim.marker, disposition: "unknown",
					evidence: `no matching system-message record in the transcript ${Math.round(age / 1000)}s after the claim`,
				});
				claim.unknown = true;
			}
		}
	}

	async peek(): Promise<Peek> {
		const reply = await this.call("inspect", {});
		this.adopt(reply.pending_claims);
		// Without a role (repository mode off, or not a member) HAM admits no claim; nothing is waiting for us.
		if (reply.role === null || reply.role === undefined) return { urgent: [], queued_total: 0, has_action: false };
		return {
			urgent: array(reply.urgent ?? []).map((item) => {
				const row = record(item);
				return {
					message_id: String(row.message_id), urgency: row.urgency === "cancel" ? "cancel" : "amend",
					target_message_id: String(row.target_message_id ?? ""), thread_id: String(row.thread_id),
				};
			}),
			queued_total: Number(reply.queued_total ?? 0),
			has_action: reply.has_action === true,
		};
	}

	async deliver(request: DeliverRequest): Promise<Delivery | undefined> {
		if (request.mode === "wake") {
			// HAM cannot wake agy and a Stop `reason` is not a transcript record HAM accepts, so the idle
			// continuation only tells the model to look; the bundle itself is claimed by the next PreInvocation.
			const now = this.now();
			this.state.wakes = this.state.wakes.filter((at) => now - at < HOUR_MS);
			if (this.state.wakes.length >= DEFAULT_THRESHOLDS.wakes_per_hour) return undefined;
			this.state.wakes.push(now);
			return {
				text: "[agy-mailbox] Mail for this session is queued in HAM. The plugin adds it to the conversation before your next step; nothing to look up.",
				threads: [], ids: [], claimNext: true,
			};
		}
		const claim = await this.call("claim", {
			session_ref: this.transcript,
			...(request.mode === "urgent" ? { urgent: request.kinds, message_ids: request.ids } : {}),
		});
		if (claim.claim_id === null || claim.claim_id === undefined) return undefined;
		const message = record(claim.message);
		const content = String(message.content);
		this.state.claims.push({
			claim_id: String(claim.claim_id), marker: String(claim.marker), content_sha256: String(claim.content_sha256),
			session_ref: String(claim.session_ref), sentAt: this.now(),
		});
		const messages = array(claim.messages).map(record);
		return {
			text: content,
			threads: [...new Set(messages.map((row) => String(row.thread_id)))],
			ids: messages.map((row) => String(row.message_id)),
		};
	}
}
