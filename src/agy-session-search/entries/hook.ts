// SessionStart: pi indexes in the background when a session opens; so does this. The hook also
// remembers the conversation's workspace for the indexer, in case agy's summary database lacks it.
import { dataDir, runHook } from "../../shared/hook.ts";
import { PLUGIN_NAME, resolvePaths } from "../config.ts";
import { recordConversation, workspacePaths } from "../conversations.ts";
import { kickWorker } from "../worker-launch.ts";

await runHook(PLUGIN_NAME, (ev) => {
	if (ev.hookEventName !== "SessionStart") return;
	const paths = resolvePaths(dataDir(PLUGIN_NAME));
	const workspaces = workspacePaths(ev.workspacePaths?.length ? ev.workspacePaths : ev.cwd ? [ev.cwd] : []);
	if (ev.conversationId) recordConversation(paths.hookRecords, ev.conversationId, workspaces);
	kickWorker(undefined, 0);
});
