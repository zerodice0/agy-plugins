// The `/autolearn` skill's command line: the same choices pi-autolearn's setup screen offers, as subcommands
// that edit ~/.pi/agent/autolearn.json (shared with pi) through `updateConfig`, which locks the file and keeps keys it does not know.
import fs from "node:fs";
import path from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { blockedFor, configPath, createEmbeddingApi, resolveTarget } from "./core.ts";
import { createEmbeddingClient } from "./vendor/pi-embedding-gemma2/client.ts";
import { embeddingConfigPath, loadEmbeddingConfig, normalizeServerUrl, updateEmbeddingConfig } from "./vendor/pi-embedding-gemma2/config.ts";
import { EMBEDDING_SENT_LINES, embeddingStatusLines, serverLocality } from "./vendor/pi-autolearn/embedding-policy.ts";
import {
	type Config,
	FOLDER_RE,
	NO_TOPIC_NAMES,
	type Raw,
	SEGMENT_RE,
	TopicCache,
	configWarnings,
	defaultVaultOf,
	discoverVaults,
	embeddingOffReason,
	expandHome,
	hostName,
	loadConfig,
	matchRule,
	matchingRules,
	normalizePath,
	projectEntry,
	projectRoot,
	projectTopic,
	ruleIssues,
	setEmbeddingVault,
	setProjectChoice,
	setProjectTopic,
	updateConfig,
	vaultChoices,
} from "./vendor/pi-autolearn/lessons.ts";
import { HOST_RE } from "./vendor/pi-autolearn/schedule.ts";

export const USAGE = `Usage: setup.mjs [--project <dir>] <command>
  status
  set <enabled|autoContinue|autoTidy|compactCapture> <on|off>
  set <minToolCalls|compactMinToolCalls> <n>
  set <host|folder> <value|default>
  vaults add <name> <path> | path <name> <path> | remove <name>
  rules add <prefix> <vault> [--folder <name>] [--exclusive] | set <n> prefix|vault|folder|exclusive <value|default> | remove <n>
  project-vault <name|none|default>      this project's vault (none = do not record, default = clear the stored choice)
  default-vault <name|ask|clear>         vault for projects without a rule or stored choice (ask = ask per project)
  topic <name|default>                   this project's topic
  embedding <vault> <on|off>             whether this vault's lessons may be sent to the embedding server
  embedding-server [status|on|off|set <url>]`;

class Refused extends Error {}
const refuse = (message: string): never => {
	throw new Refused(message);
};
const isObj = (v: unknown): v is Raw => typeof v === "object" && v !== null && !Array.isArray(v);
const onOff = (b: boolean) => (b ? "켜짐" : "꺼짐");
const RESERVED_VAULTS = new Set(["none", "ask"]);
const BOOLS = ["enabled", "autoContinue", "autoTidy", "compactCapture"] as const;
const INTS = ["minToolCalls", "compactMinToolCalls"] as const;

function parseBool(s: string | undefined): boolean {
	if (s === "on" || s === "true") return true;
	if (s === "off" || s === "false") return false;
	return refuse(`"${s ?? ""}"은(는) on 또는 off가 아닙니다`);
}

function vaultPathError(p: string): string | undefined {
	const abs = expandHome(p);
	if (!path.isAbsolute(abs)) return "경로는 /로 시작하는 절대 경로이거나 ~로 시작해야 합니다";
	try {
		return fs.statSync(abs).isDirectory() ? undefined : `${p}은(는) 디렉터리가 아닙니다`;
	} catch {
		return `${p} 경로를 찾을 수 없습니다`;
	}
}

function prefixError(p: string, rules: Config["rules"], except?: number): string | undefined {
	if (!p.startsWith("/") && p !== "~" && !p.startsWith("~/")) return "접두 경로는 /로 시작하는 절대 경로이거나 ~로 시작해야 합니다";
	// `~/work`, `/home/me/work/` and a symlink to it are the same prefix.
	const same = rules.findIndex((r, i) => i !== except && (r.prefix.startsWith("/") || r.prefix.startsWith("~")) && normalizePath(r.prefix) === normalizePath(p));
	return same >= 0 ? `접두 경로 ${p} 규칙이 이미 있습니다 (규칙 #${same + 1} ${rules[same].prefix}과 같은 곳)` : undefined;
}

const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
/** What `parseConfig` keeps of a raw rule: an object with a non-empty prefix and vault. */
const isRule = (x: unknown): x is Raw => isObj(x) && !!text(x.prefix) && !!text(x.vault);

/** The raw entry of the n-th (1-based) rule `parseConfig` keeps; other entries stay where they are. */
function ruleAt(rules: unknown[], n: number): { at: number; entry: Raw } {
	let seen = 0;
	for (let at = 0; at < rules.length; at++) {
		if (isRule(rules[at]) && ++seen === n) return { at, entry: rules[at] as Raw };
	}
	return refuse(`규칙 #${n}이(가) 없습니다 (규칙은 ${seen}개)`);
}

const editRules = (file: string, change: (rules: unknown[]) => void) =>
	updateConfig(file, (raw) => {
		if (raw.rules !== undefined && !Array.isArray(raw.rules)) refuse("autolearn.json의 rules가 배열이 아닙니다");
		const rules = Array.isArray(raw.rules) ? raw.rules : [];
		change(rules);
		raw.rules = rules;
	});

const ruleLine = (r: Config["rules"][number]) => `${r.prefix} → ${r.vault}${r.folder ? `/${r.folder}` : ""}${r.exclusive ? " · exclusive" : ""}`;

export interface Result {
	out: string;
	code: number;
}

/** Take `--name value` (or a bare flag) out of `args`. */
function flag(args: string[], name: string, withValue = true): string | boolean | undefined {
	const i = args.indexOf(name);
	if (i < 0) return undefined;
	if (!withValue) {
		args.splice(i, 1);
		return true;
	}
	const value = args[i + 1];
	if (value === undefined || value.startsWith("--")) refuse(`${name}에 값이 필요합니다`);
	args.splice(i, 2);
	return value;
}

export async function status(project: string): Promise<string> {
	const file = configPath();
	const t = resolveTarget(project);
	const lines = [`config: ${file}`, `project: ${t.root}`];
	if (t.kind === "on") {
		const topics = t.read ? new TopicCache().list(t.read) : [];
		lines.push(
			`vault: ${t.vault} (${t.vaultPath})${t.ruled ? " [rule]" : ""}`,
			`lessons folder: ${t.dir}`,
			`project topic: ${projectTopic(t.root, t.cfg.projectTopics, topics.map((x) => x.topic))}${projectEntry(t.cfg.projectTopics, t.root) ? " [projectTopics]" : ""}`,
			`topics: ${topics.length} · lessons: ${topics.reduce((n, x) => n + x.count, 0)}`,
		);
	} else lines.push(`off: ${t.reason}`);
	let cfg: Config;
	try {
		cfg = loadConfig(file);
	} catch (e) {
		return [...lines, `config error: ${e instanceof Error ? e.message : String(e)}`].join("\n");
	}
	const matches = matchingRules(t.root, cfg.rules);
	if (matches.length) {
		const [first, ...hidden] = matches;
		lines.push(`rule: #${first.index + 1} ${ruleLine(first.rule)} (처음 맞는 규칙)`);
		if (hidden.length) lines.push(`rule (가려짐): ${hidden.map((h) => `#${h.index + 1} ${h.rule.prefix}`).join(", ")}도 맞지만 앞의 규칙이 먼저 적용됨`);
	}
	lines.push(
		`settings: enabled ${onOff(cfg.enabled)} · autoContinue ${onOff(cfg.autoContinue)} (minToolCalls ${cfg.minToolCalls}) · autoTidy ${onOff(cfg.autoTidy)} · compactCapture ${onOff(cfg.compactCapture)} (compactMinToolCalls ${cfg.compactMinToolCalls}; agy has no compaction event, so unused)`,
		`host: ${hostName(cfg)}${cfg.host ? "" : " (자동)"} · folder: ${cfg.folder}`,
		`default vault: ${cfg.defaultVault === false ? "매번 묻기 (none)" : (cfg.defaultVault ?? defaultVaultOf(cfg) ?? "없음")}`,
	);
	const vaults = discoverVaults(cfg);
	lines.push(`vaults: ${Object.entries(vaults).map(([n, p]) => `${n} → ${p}${Object.hasOwn(cfg.vaults, n) ? "" : " (Obsidian)"}`).join(", ") || "(없음)"}`);
	cfg.rules.forEach((r, i) => lines.push(`rule #${i + 1}: ${ruleLine(r)}`));
	for (const i of ruleIssues(cfg.rules, vaults)) lines.push(`${i.kind === "overlap" ? "참고" : "경고"}: ${i.message}`);
	for (const w of configWarnings(cfg, vaults).filter((w) => !w.startsWith("규칙 #"))) lines.push(`config warning: ${w}`);
	const api = createEmbeddingApi();
	const st = await api.probe();
	const settings = api.settings();
	lines.push(`embedding: ${api.statusLine(st)}`);
	lines.push(...embeddingStatusLines({ found: true, mode: settings.mode, url: settings.url, vault: t.kind === "on" ? t.vault : undefined, vaultOff: t.kind === "on" ? blockedFor(t.dir)() : undefined }));
	lines.push("embedding scope (agy): 이 플러그인의 PreInvocation 훅은 사용자 프롬프트(앞 1500자)도 의미로 관련 교훈을 찾으려고 임베딩 서버에 보냄 (vault가 꺼져 있으면 보내지 않음)");
	return lines.join("\n");
}

/** Run one command. `project` is the directory whose project the per-project commands change. */
export async function runSetup(argv: string[], defaultProject = process.cwd()): Promise<Result> {
	const args = [...argv];
	try {
		const project = projectRoot(path.resolve(String(flag(args, "--project") ?? defaultProject)));
		const file = configPath();
		const [command, ...rest] = args;
		const out = (s: string): Result => ({ out: s, code: 0 });
		switch (command) {
			case undefined:
			case "help":
				return out(USAGE);
			case "status":
				return out(await status(project));
			case "set": {
				const [key, value] = rest;
				if ((BOOLS as readonly string[]).includes(key)) {
					const v = parseBool(value);
					updateConfig(file, (raw) => void (raw[key] = v));
					return out(`${key}: ${onOff(v)}`);
				}
				if ((INTS as readonly string[]).includes(key)) {
					if (!/^\d+$/.test(value ?? "") || !Number.isSafeInteger(Number(value))) refuse(`"${value ?? ""}"은(는) 0 이상의 정수가 아닙니다`);
					updateConfig(file, (raw) => void (raw[key] = Number(value)));
					return out(`${key}: ${value}`);
				}
				if (key === "host" || key === "folder") {
					const re = key === "host" ? HOST_RE : FOLDER_RE;
					if (value === undefined) refuse(`${key}에 값이 필요합니다`);
					if (value !== "default" && !re.test(value!)) refuse(`${key} "${value}"은(는) 쓸 수 없습니다 (영문·숫자·._-)`);
					updateConfig(file, (raw) => (value === "default" ? void delete raw[key] : void (raw[key] = value)));
					return out(`${key}: ${value === "default" ? "기본값" : value}`);
				}
				return refuse(`알 수 없는 설정: ${key ?? ""}`);
			}
			case "vaults": {
				const [action, name, p] = rest;
				const cfg = loadConfig(file);
				if (action === "add" || action === "path") {
					if (!name || !p) refuse("vaults add|path <name> <path>");
					const err = vaultPathError(p!);
					if (err) refuse(err);
					if (action === "add") {
						if (/[\x00-\x1f]/.test(name!)) refuse("이름에 제어 문자를 쓸 수 없습니다");
						if (RESERVED_VAULTS.has(name!)) refuse(`"${name}"은(는) 예약된 이름입니다`);
						if (Object.hasOwn(cfg.vaults, name!)) refuse(`"${name}" vault가 이미 있습니다`);
					} else if (!Object.hasOwn(cfg.vaults, name!)) refuse(`"${name}" vault는 설정에 없습니다`);
					updateConfig(file, (raw) => {
						const vaults = isObj(raw.vaults) ? raw.vaults : {};
						vaults[name!] = p;
						raw.vaults = vaults;
					});
					return out(`${name} → ${p}`);
				}
				if (action === "remove") {
					if (!name || !Object.hasOwn(cfg.vaults, name)) refuse(`"${name ?? ""}" vault는 설정에 없습니다`);
					const uses = [
						...cfg.rules.filter((r) => r.vault === name).map((r) => `규칙 ${r.prefix}`),
						...(cfg.defaultVault === name ? ["기본 vault"] : []),
						...Object.entries(cfg.projects).filter(([, v]) => v === name).map(([k]) => `프로젝트 ${k}`),
					];
					updateConfig(file, (raw) => {
						if (isObj(raw.vaults)) delete raw.vaults[name!];
					});
					return out(`${name}을(를) 설정에서 지웠습니다 (vault 폴더는 지우지 않음)${uses.length ? `. 아직 쓰는 곳: ${uses.join(", ")}` : ""}`);
				}
				return refuse("vaults add|path|remove");
			}
			case "rules": {
				const [action, ...r] = rest;
				const cfg = loadConfig(file);
				if (action === "add") {
					const folder = flag(r, "--folder") as string | undefined;
					const exclusive = flag(r, "--exclusive", false) === true;
					const [prefix, vault] = r;
					if (!prefix || !vault) refuse("rules add <prefix> <vault> [--folder <name>] [--exclusive]");
					const err = prefixError(prefix, cfg.rules);
					if (err) refuse(err);
					if (folder !== undefined && !FOLDER_RE.test(folder)) refuse(`폴더 이름 "${folder}"은(는) 쓸 수 없습니다 (영문·숫자·._-)`);
					editRules(file, (rules) => void rules.push({ prefix, vault, ...(folder ? { folder } : {}), ...(exclusive ? { exclusive: true } : {}) }));
					return out(`규칙을 추가했습니다: ${ruleLine({ prefix, vault, folder, exclusive })}`);
				}
				const n = Number(r[0]);
				if (!Number.isInteger(n) || n < 1) refuse("규칙 번호는 1부터입니다 (status에서 확인)");
				if (action === "remove") {
					editRules(file, (rules) => void rules.splice(ruleAt(rules, n).at, 1));
					return out(`규칙 #${n}을(를) 지웠습니다`);
				}
				if (action === "set") {
					const [, field, value] = r;
					if (value === undefined) refuse("rules set <n> prefix|vault|folder|exclusive <value|default>");
					if (field === "prefix") {
						const err = prefixError(value, cfg.rules, n - 1);
						if (err) refuse(err);
					}
					if (field === "folder" && value !== "default" && !FOLDER_RE.test(value)) refuse(`폴더 이름 "${value}"은(는) 쓸 수 없습니다 (영문·숫자·._-)`);
					if (!["prefix", "vault", "folder", "exclusive"].includes(field)) refuse("필드는 prefix, vault, folder, exclusive 중 하나입니다");
					const flagValue = field === "exclusive" ? parseBool(value) : undefined;
					editRules(file, (rules) => {
						const { entry } = ruleAt(rules, n);
						if (field === "exclusive") flagValue ? (entry.exclusive = true) : delete entry.exclusive;
						else if (field === "folder" && value === "default") delete entry.folder;
						else entry[field] = value;
					});
					return out(`규칙 #${n}의 ${field}을(를) 바꿨습니다`);
				}
				return refuse("rules add|set|remove");
			}
			case "project-vault": {
				const [name] = rest;
				const cfg = loadConfig(file);
				const rule = matchRule(project, cfg.rules);
				if (rule) refuse(`이 프로젝트의 vault는 규칙(${ruleLine(rule)})으로 정해져 있어 바꿀 수 없습니다`);
				const choices = vaultChoices(cfg, discoverVaults(cfg));
				if (!name) refuse("project-vault <name|none|default>");
				if (name !== "none" && name !== "default" && !choices.includes(name!)) refuse(`"${name}"은(는) 고를 수 있는 vault가 아닙니다. 선택지: ${choices.join(", ") || "(없음)"}`);
				setProjectChoice(file, project, name === "default" ? undefined : name === "none" ? false : name);
				return out(`${project}: ${name === "default" ? "기본 vault를 따름" : name === "none" ? "기록하지 않음" : name}`);
			}
			case "default-vault": {
				const [name] = rest;
				const cfg = loadConfig(file);
				const choices = vaultChoices(cfg, discoverVaults(cfg));
				if (!name) refuse("default-vault <name|ask|clear>");
				if (name !== "ask" && name !== "clear" && !choices.includes(name!)) refuse(`"${name}"은(는) 고를 수 있는 vault가 아닙니다. 선택지: ${choices.join(", ") || "(없음)"}`);
				updateConfig(file, (raw) => (name === "clear" ? void delete raw.defaultVault : void (raw.defaultVault = name === "ask" ? false : name)));
				return out(`defaultVault: ${name === "clear" ? "설정 없음" : name === "ask" ? "매번 묻기" : name}`);
			}
			case "topic": {
				const [name] = rest;
				if (!name) refuse("topic <name|default>");
				const lower = name!.toLowerCase();
				if (lower !== "default") {
					if (NO_TOPIC_NAMES.has(lower)) refuse(`null, none, undefined는 예약된 주제 이름입니다: ${name}`);
					if (!SEGMENT_RE.test(lower)) refuse(`주제 이름은 [a-z0-9][a-z0-9-]{0,47} 형식이어야 합니다: ${name}`);
				}
				setProjectTopic(file, project, lower === "default" ? undefined : lower);
				return out(`${project}의 주제: ${lower === "default" ? "기본값" : lower}`);
			}
			case "embedding": {
				const [vault, mode] = rest;
				const cfg = loadConfig(file);
				const vaults = discoverVaults(cfg);
				if (!vault || !Object.hasOwn(vaults, vault)) refuse(`알 수 없는 vault: ${vault ?? ""}. 선택지: ${Object.keys(vaults).join(", ") || "(없음)"}`);
				const enabled = parseBool(mode);
				setEmbeddingVault(file, vault!, enabled);
				const why = embeddingOffReason(loadConfig(file), vaults, vault!);
				return out(
					`${vault}: 임베딩 전송 ${enabled ? "켜짐" : "꺼짐"}${enabled && why ? ` (아직 꺼져 있음: ${why})` : ""}\n보내는 내용:\n${EMBEDDING_SENT_LINES.map((l) => `  - ${l}`).join("\n")}`,
				);
			}
			case "embedding-server": {
				const [action = "status", value] = rest;
				const dir = getAgentDir();
				if (action === "status") {
					const { config, invalid } = loadEmbeddingConfig(dir);
					const client = createEmbeddingClient(dir);
					const st = await client.probeEmbedding();
					return out(`settings: ${embeddingConfigPath(dir)}\nmode: ${config.mode} · url: ${config.url || "(없음)"} (${serverLocality(config.url).label}) · timeoutMs: ${config.timeoutMs}${invalid ? `\ninvalid: ${invalid}` : ""}\nstatus: ${client.embeddingStatusLine(st)}`);
				}
				if (action === "on" || action === "off") {
					updateEmbeddingConfig(dir, (c) => void (c.mode = action));
					return out(`embedding mode: ${action}`);
				}
				if (action === "set") {
					const url = normalizeServerUrl(value ?? "");
					if (!url) refuse(`"${value ?? ""}"은(는) http(s) 주소가 아닙니다`);
					updateEmbeddingConfig(dir, (c) => void ((c.url = url!), (c.mode = "on")));
					return out(`embedding url: ${url} (${serverLocality(url).label})`);
				}
				return refuse("embedding-server [status|on|off|set <url>]");
			}
			default:
				return { out: `알 수 없는 명령: ${command}\n${USAGE}`, code: 2 };
		}
	} catch (e) {
		const message = e instanceof Error ? e.message : String(e);
		return { out: e instanceof Refused ? message : `오류: ${message}`, code: 1 };
	}
}
