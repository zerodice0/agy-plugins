// One indexing pass in its own process: `node index-worker.mjs`. Exits when done, or after 30 minutes.
import { dataDir } from "../../shared/hook.ts";
import { embeddingConfigDir, loadConfig, PLUGIN_NAME, resolvePaths } from "../config.ts";
import { createEmbeddingApi } from "../embedding.ts";
import { runPass } from "../indexer.ts";

const paths = resolvePaths(dataDir(PLUGIN_NAME));
const { piAgentDir } = loadConfig(paths.data);
const embedding = createEmbeddingApi(() => embeddingConfigDir(paths.data, piAgentDir));

const timer = setTimeout(() => process.exit(1), 30 * 60_000);
timer.unref();
try {
	await runPass(paths.index, { brainDir: paths.brain, summariesDb: paths.summariesDb, hookRecords: paths.hookRecords }, { embedding });
} catch {
	process.exitCode = 1;
}
