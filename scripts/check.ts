// build -> typecheck -> unit tests -> `agy plugin validate --strict` for every plugin folder.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dir, "..");
const run = (cmd: string, args: string[]) => {
	console.log(`$ ${cmd} ${args.join(" ")}`);
	const r = spawnSync(cmd, args, { cwd: root, stdio: "inherit" });
	if (r.status !== 0) process.exit(r.status ?? 1);
};

run("bun", ["scripts/build.ts"]);
run("npx", ["tsc", "--noEmit", "-p", "."]);
run("npx", ["tsc", "--noEmit", "-p", "tsconfig.scripts.json"]);
run("bun", ["test", "./src"]);
for (const name of fs.readdirSync(path.join(root, "plugins"))) {
	if (fs.existsSync(path.join(root, "plugins", name, "plugin.json"))) run("agy", ["plugin", "validate", "--strict", `plugins/${name}`]);
}
