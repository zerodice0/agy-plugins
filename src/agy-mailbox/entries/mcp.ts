// MCP server: the mailbox_* tools (pi-mailbox's names) for the local mailbox or HAM.
import { fileURLToPath } from "node:url";
import { serveMcp, type McpServer } from "../../shared/mcp.ts";
import { adoptHerdrEnv } from "../env.ts";
import { mailboxTools } from "../tools.ts";

adoptHerdrEnv();

let server: McpServer | undefined;
let root: Promise<string> | undefined;

/** The workspace root agy reports through roots/list; the server's own cwd when the client cannot say. */
const project = () =>
	(root ??= (async () => {
		try {
			if (!server?.clientCapabilities?.roots) return process.cwd();
			const reply = (await server.request("roots/list")) as { roots?: { uri?: string }[] };
			const uri = reply.roots?.find((item) => item.uri?.startsWith("file://"))?.uri;
			return uri ? fileURLToPath(uri) : process.cwd();
		} catch {
			return process.cwd();
		}
	})());

server = serveMcp({
	name: "agy-mailbox",
	version: "0.1.0",
	instructions:
		"Mailbox tools for mail between agent sessions. Incoming mail is injected into the conversation by the plugin's hooks; use mailbox_list to read a message in full and mailbox_handle when its work is done.",
	tools: mailboxTools({ project }),
});
