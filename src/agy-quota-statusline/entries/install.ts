// CLI entry for statusline/install.mjs; the logic is in installer.ts so tests can call it directly.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { run } from "../installer.ts";

process.exitCode = run(process.argv.slice(2), path.dirname(fileURLToPath(import.meta.url)));
