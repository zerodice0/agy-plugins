// Bundle each plugin's entry points into plugins/<name>/dist/*.mjs (committed: installs copy the folder,
// and nothing is `npm install`ed there). Runtime is plain Node; `node:*` stays external.
// Usage: bun scripts/build.ts [plugin-name ...]
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dir, "..");
const shim = path.join(root, "src/shared/pi-shim.ts");

/**
 * Entry points: src/<plugin>/entries/*.ts -> plugins/<plugin>/dist/<base>.mjs.
 * The statusline is not a plugin; its output goes to statusline/dist/.
 */
const targets: Record<string, string> = {
	"agy-autolearn": "plugins/agy-autolearn/dist",
	"agy-session-search": "plugins/agy-session-search/dist",
	"agy-mailbox": "plugins/agy-mailbox/dist",
	"agy-quota-statusline": "statusline/dist",
};

const wanted = process.argv.slice(2);
let failed = false;
for (const [name, outRel] of Object.entries(targets)) {
	if (wanted.length && !wanted.includes(name)) continue;
	const entryDir = path.join(root, "src", name, "entries");
	if (!fs.existsSync(entryDir)) continue;
	const entries = fs
		.readdirSync(entryDir)
		.filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
		.map((f) => path.join(entryDir, f));
	const outdir = path.join(root, outRel);
	fs.rmSync(outdir, { recursive: true, force: true });
	const result = await Bun.build({
		entrypoints: entries,
		outdir,
		target: "node",
		format: "esm",
		naming: "[name].mjs",
		minify: false,
		plugins: [
			{
				name: "pi-shim",
				setup(build) {
					build.onResolve({ filter: /^@earendil-works\/pi-coding-agent$/ }, () => ({ path: shim }));
				},
			},
		],
	});
	if (!result.success) {
		failed = true;
		console.error(`✗ ${name}`);
		for (const log of result.logs) console.error(log);
		continue;
	}
	console.log(`✓ ${name}: ${result.outputs.map((o) => path.relative(root, o.path)).join(", ")}`);
}
if (failed) process.exit(1);
