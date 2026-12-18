// Stand-in for the few `@earendil-works/pi-coding-agent` exports that vendored pi modules use.
// The build aliases that package to this file, so vendored sources stay byte-identical to upstream.
import os from "node:os";
import path from "node:path";

/** Same resolution as pi: PI_CODING_AGENT_DIR, else ~/.pi/agent. */
export function getAgentDir(): string {
	const env = process.env.PI_CODING_AGENT_DIR;
	if (env) return env.startsWith("~") ? path.join(os.homedir(), env.slice(1)) : path.resolve(env);
	return path.join(os.homedir(), ".pi", "agent");
}
