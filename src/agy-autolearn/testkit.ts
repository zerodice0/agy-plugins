// Test fixture: a throwaway HOME, pi agent dir, plugin data dir, vault and project under .test-tmp/, wired through
// the environment the code reads at call time, so nothing of the user's real vault or config is touched.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const base = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../.test-tmp/agy-autolearn");
let counter = 0;
const KEYS = ["HOME", "PI_CODING_AGENT_DIR", "PLUGIN_DATA", "PLUGIN_ROOT", "AGY_AUTOLEARN_PROJECT", "AGY_AUTOLEARN_MIN_COSINE"] as const;

export interface Fixture {
	root: string;
	home: string;
	agent: string;
	data: string;
	vault: string;
	/** A git repository of its own: .test-tmp lies inside this repository, whose root would otherwise be the project. */
	project: string;
	config: string;
	writeConfig(extra?: Record<string, unknown>): void;
	readConfig(): Record<string, unknown>;
	cleanup(): void;
}

export function fixture(name: string): Fixture {
	const root = path.join(base, `${name}-${process.pid}-${counter++}`);
	const f: Fixture = {
		root,
		home: path.join(root, "home"),
		agent: path.join(root, "agent"),
		data: path.join(root, "data"),
		vault: path.join(root, "vault"),
		project: path.join(root, "work", "proj"),
		config: path.join(root, "agent", "autolearn.json"),
		writeConfig(extra = {}) {
			fs.writeFileSync(f.config, JSON.stringify({ vaults: { notes: f.vault }, defaultVault: "notes", ...extra }));
		},
		readConfig: () => JSON.parse(fs.readFileSync(f.config, "utf8")),
		cleanup() {
			for (const k of KEYS) if (saved[k] === undefined) delete process.env[k];
			else process.env[k] = saved[k];
			fs.rmSync(root, { recursive: true, force: true });
		},
	};
	const saved: Record<string, string | undefined> = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
	for (const d of [f.home, f.agent, f.data, f.vault, f.project]) fs.mkdirSync(d, { recursive: true });
	execFileSync("git", ["init", "-q"], { cwd: f.project });
	f.project = fs.realpathSync(f.project);
	process.env.HOME = f.home;
	process.env.PI_CODING_AGENT_DIR = f.agent;
	process.env.PLUGIN_DATA = f.data;
	delete process.env.AGY_AUTOLEARN_PROJECT;
	delete process.env.AGY_AUTOLEARN_MIN_COSINE;
	f.writeConfig();
	return f;
}
