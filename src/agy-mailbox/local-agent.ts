// How an agy conversation appears in pi-mailbox's local mailbox. Hooks register it (a hook process is
// short-lived, so the registered pid is the agy process, which stays alive while the session does);
// the MCP server, which does not receive the conversation id, finds the same record by that pid.
import path from "node:path";
import type { HookCommon } from "../shared/hook.ts";
import { expandHome, hostPid } from "./env.ts";
import { LocalMailbox, type AgentRecord } from "./vendor/pi-mailbox/src/local.ts";
import type { NativeAgent } from "./vendor/pi-mailbox/src/types.ts";

/** One mailbox handle per process; every pid-bound operation (claim, registration) must use the same pid. */
export const openLocal = (): LocalMailbox => new LocalMailbox({ pid: hostPid() });

export function registerLocal(mailbox: LocalMailbox, ev: HookCommon, dataDirectory: string): NativeAgent {
	const cwd = ev.cwd || ev.workspacePaths?.[0] || process.cwd();
	// session_ref must be an absolute path; agy documents the transcript path with a leading `~`.
	const transcript = ev.transcriptPath ? expandHome(ev.transcriptPath) : "";
	const registration = mailbox.register({
		session_ref: path.isAbsolute(transcript) ? transcript : path.join(dataDirectory, "sessions", ev.conversationId),
		client: "agy",
		agent_id: ev.conversationId,
		alias: path.basename(cwd) || "agy",
		cwd,
	});
	return registration.agent;
}

/**
 * The record of the conversation this MCP server belongs to: registered by this agy process, else the
 * newest live one in the same project (the pid can differ if agy runs hooks in a short-lived shell).
 */
export function currentAgent(mailbox: LocalMailbox, project: string): AgentRecord {
	const agents = mailbox.agents();
	const newest = (list: AgentRecord[]) => list.sort((a, b) => b.last_seen - a.last_seen)[0];
	const mine = newest(agents.filter((agent) => agent.pid === hostPid()));
	const found = mine ?? newest(agents.filter((agent) => agent.live && agent.cwd === project));
	if (!found) throw new Error("This agy session has no mailbox registration yet; it registers on its first model call.");
	return found;
}
