// The mailbox_* MCP tools, with pi-mailbox's names, parameters and JSON results. pi only registers them for
// the local backend (with HAM its agents use the HAM skill); here they also front the HAM CLI so an agy
// session needs no HAM skill. HAM results are HAM's own JSON, which has no pi-mailbox counterpart.
import fs from "node:fs";
import path from "node:path";
import type { JsonSchema, Tool } from "../shared/mcp.ts";
import { chooseBackend, type Backend } from "./env.ts";
import { hamCli } from "./ham-cli.ts";
import { currentAgent, openLocal } from "./local-agent.ts";
import { array, mailRecord, record } from "./vendor/pi-mailbox/src/ham.ts";
import type { LocalMailbox, StoredMessage } from "./vendor/pi-mailbox/src/local.ts";
import { dataDir } from "../shared/hook.ts";

const PLUGIN = "agy-mailbox";

export interface ToolContext {
	/** The project directory of this agy session (workspace root), as best the MCP client reveals it. */
	project(): Promise<string>;
}

const text = (value: unknown) => (typeof value === "string" ? value : JSON.stringify(value));
const str = (args: Record<string, unknown>, key: string): string | undefined => (typeof args[key] === "string" && args[key] ? (args[key] as string) : undefined);
const required = (args: Record<string, unknown>, key: string): string => {
	const value = str(args, key);
	if (value === undefined) throw new Error(`${key} is required.`);
	return value;
};
const object = (properties: Record<string, unknown>, need: string[] = []): JsonSchema => ({ type: "object", properties, required: need });
const STRING = { type: "string" };

function row(message: StoredMessage) {
	return {
		message_id: message.message_id, thread_id: message.thread_id, from: message.sender_label, kind: message.kind,
		urgency: message.urgency, reply_to: message.reply_to, state: message.state, subject: message.subject, body: message.body,
	};
}

function localTools(context: ToolContext): Record<string, (args: Record<string, unknown>) => Promise<unknown>> {
	let mailbox: LocalMailbox | undefined;
	const open = () => (mailbox ??= openLocal());
	const self = async () => currentAgent(open(), await context.project()).agent_id;
	return {
		async mailbox_send(args) {
			const message = open().send({ kind: "agent", agent_id: await self() }, required(args, "to"), {
				body: required(args, "body"), kind: args.kind === "fyi" ? "fyi" : "action", reply_to: str(args, "reply_to") ?? null, subject: str(args, "subject"),
			});
			return { message_id: message.message_id, thread_id: message.thread_id, to: message.recipient_label, state: message.state };
		},
		async mailbox_list(args) {
			const me = await self(), wanted = str(args, "message_id");
			const messages = wanted ? [open().findMessage(wanted)].filter((message) => message.recipient === me) : open().read(me, { all: args.all === true });
			return messages.map(row);
		},
		async mailbox_handle(args) {
			const ids = array(args.message_ids).map(String);
			return open().handle(await self(), ids).map((message) => ({ message_id: message.message_id, state: message.state }));
		},
		async mailbox_agents() {
			return open().agents().map((agent) => ({ alias: agent.alias, agent_id: agent.agent_id, live: agent.live, cwd: agent.cwd }));
		},
		async mailbox_amend(args) {
			return open().urgent({ kind: "agent", agent_id: await self() }, required(args, "message_id"), "amend", required(args, "body"));
		},
		async mailbox_cancel(args) {
			return open().urgent({ kind: "agent", agent_id: await self() }, required(args, "message_id"), "cancel", str(args, "reason"));
		},
	};
}

function hamTools(context: ToolContext): Record<string, (args: Record<string, unknown>) => Promise<unknown>> {
	const cli = async (...args: string[]) => hamCli(await context.project(), args);
	return {
		async mailbox_send(args) {
			const kind = args.kind === "fyi" ? "fyi" : "action";
			const reply = str(args, "reply_to"), subject = str(args, "subject");
			return cli("mail", "send", "--to", required(args, "to"), "--kind", kind, ...(reply ? ["--reply-to", reply] : []), ...(subject ? ["--subject", subject] : []), "--body", required(args, "body"));
		},
		async mailbox_list(args) {
			const id = str(args, "message_id");
			const reply = await cli("inbox", "read", "--verbose", ...(id ? ["--message", id] : args.all === true ? ["--all"] : []));
			const terminal = String(reply.terminal_id ?? "");
			return array(reply.messages).map((item) => {
				const mail = mailRecord(record(item), terminal);
				return {
					message_id: mail.message_id, thread_id: mail.thread_id, from: mail.sender, kind: mail.kind, urgency: mail.urgency,
					reply_to: mail.reply_to, state: mail.state, subject: mail.subject, body: mail.body,
				};
			});
		},
		async mailbox_handle(args) {
			const ids = array(args.message_ids).map(String);
			const reply = await cli("inbox", "handle", ...ids.flatMap((id) => ["--message", id]));
			return array(reply.receipts ?? []).map((receipt) => ({ message_id: record(receipt).message_id, state: record(receipt).state }));
		},
		async mailbox_agents() {
			return cli("list", "--host", "local");
		},
		async mailbox_amend(args) {
			return cli("mail", "amend", "--message", required(args, "message_id"), "--body", required(args, "body"));
		},
		async mailbox_cancel(args) {
			const reason = str(args, "reason");
			return cli("mail", "cancel", "--message", required(args, "message_id"), ...(reason ? ["--body", reason] : []));
		},
	};
}

export function mailboxTools(context: ToolContext): Tool[] {
	let impl: Promise<{ backend: Backend; run: Record<string, (args: Record<string, unknown>) => Promise<unknown>> }> | undefined;
	const backend = () =>
		(impl ??= chooseBackend().then((name) => ({ backend: name, run: name === "ham" ? hamTools(context) : localTools(context) })));
	const define = (name: string, description: string, schema: JsonSchema): Tool => ({
		name,
		description,
		inputSchema: schema,
		async handler(args) {
			return text(await (await backend()).run[name](args));
		},
	});
	return [
		define("mailbox_send", "Queue mail for another agent session (local mailbox: a session on this host; HAM: a HAM address such as local/blue-owl or main). " +
			"It is processed when that session is idle. Use reply_to with a received message ID to reply in its thread; kind action asks for work, fyi informs.",
			object({ to: { ...STRING, description: "Recipient alias or session ID (see mailbox_agents); with HAM a HAM address." }, body: STRING,
				kind: { type: "string", enum: ["action", "fyi"] }, reply_to: STRING, subject: { ...STRING, maxLength: 256 } }, ["to", "body"])),
		define("mailbox_list", "View your mailbox without acknowledging anything (default: queued/delivering/delivered).",
			object({ message_id: STRING, all: { type: "boolean" } })),
		define("mailbox_handle", "Mark received messages handled once their work is done (a reply with reply_to already does this).",
			object({ message_ids: { type: "array", items: STRING, minItems: 1 } }, ["message_ids"])),
		define("mailbox_agents", "List agent sessions that can receive mail (local mailbox: ● live sessions on this host; HAM: its agent list).", object({})),
		define("mailbox_amend", "Urgently supplement mail YOU sent earlier; the recipient gets it injected into that work. Only for real corrections.",
			object({ message_id: STRING, body: STRING }, ["message_id", "body"])),
		define("mailbox_cancel", "Cancel mail YOU sent earlier. Still queued: withdrawn. Otherwise the recipient stops that work and reports back.",
			object({ message_id: STRING, reason: STRING }, ["message_id"])),
		{
			name: "mailbox_why",
			description: "Why mail is or is not being delivered to this session: backend, identity, what is waiting, and the last hook error. View only.",
			inputSchema: object({}),
			async handler() {
				const { backend: name } = await backend();
				const out: Record<string, unknown> = { backend: name, ...lastHookStatus() };
				try {
					const mail = await (await backend()).run.mailbox_list({});
					out.waiting = (mail as { state: string }[]).filter((item) => item.state === "queued").length;
				} catch (error) {
					out.inbox_error = error instanceof Error ? error.message : String(error);
				}
				return text(out);
			},
		},
	];
}

/** What the hooks last saw, written by handler.ts; empty before any hook ran. */
function lastHookStatus(): Record<string, unknown> {
	try {
		const { backend: _backend, ...rest } = JSON.parse(fs.readFileSync(path.join(dataDir(PLUGIN), "status.json"), "utf8")) as Record<string, unknown>;
		return { hook: rest };
	} catch {
		return { hook: "no hook has run yet" };
	}
}
