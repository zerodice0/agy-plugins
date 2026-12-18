// Copy pi-agnostic modules from the original pi repositories, unmodified, at a recorded commit.
// Each target has src/<target>/vendor.json:
//   { "<pkg>": { "repo": "<https url>", "checkout": "~/workspace/development/<pkg>", "files": ["a.ts", ...] } }
// Files are taken from the checkout's HEAD commit (`git show HEAD:<file>`), never from its working tree,
// so uncommitted edits in a sibling checkout cannot leak in. Output: src/<target>/vendor/<pkg>/ + VENDOR.json.
// Usage: bun scripts/vendor-sync.ts [target ...]
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

interface Source {
	repo: string;
	checkout: string;
	files: string[];
}

const srcRoot = path.resolve(import.meta.dir, "..", "src");
const wanted = process.argv.slice(2);

for (const target of fs.readdirSync(srcRoot)) {
	if (wanted.length && !wanted.includes(target)) continue;
	const configFile = path.join(srcRoot, target, "vendor.json");
	if (!fs.existsSync(configFile)) continue;
	const config = JSON.parse(fs.readFileSync(configFile, "utf8")) as Record<string, Source>;
	for (const [pkg, src] of Object.entries(config)) {
		const checkout = src.checkout.replace(/^~(?=\/)/, os.homedir());
		const git = (...args: string[]) => execFileSync("git", ["-C", checkout, ...args], { encoding: "utf8" });
		const sha = git("rev-parse", "HEAD").trim();
		const outDir = path.join(srcRoot, target, "vendor", pkg);
		fs.rmSync(outDir, { recursive: true, force: true });
		for (const file of src.files) {
			const dest = path.join(outDir, file);
			fs.mkdirSync(path.dirname(dest), { recursive: true });
			fs.writeFileSync(dest, git("show", `HEAD:${file}`));
		}
		fs.writeFileSync(
			path.join(outDir, "VENDOR.json"),
			JSON.stringify({ repo: src.repo, commit: sha, license: "MIT", files: src.files }, null, "\t") + "\n",
		);
		console.log(`✓ ${target}/${pkg} @ ${sha.slice(0, 7)}: ${src.files.length} files`);
	}
}
