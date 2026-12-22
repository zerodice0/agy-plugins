// src/shared/hook.ts
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
var systemStep = (text, source) => ({
  systemMessage: { systemMessage: text, ...source ? { metadata: { source } } : {} }
});
function dataDir(pluginName) {
  const dir = process.env.PLUGIN_DATA || path.join(os.homedir(), ".gemini", "antigravity-cli", "plugin_data", pluginName);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}
function mayContinue(ev) {
  return ev.terminationReason === "NO_TOOL_CALL" && !ev.continuationActive;
}

class ConversationState {
  initial;
  file;
  constructor(pluginName, conversationId, initial) {
    this.initial = initial;
    const dir = path.join(dataDir(pluginName), "state");
    fs.mkdirSync(dir, { recursive: true });
    this.file = path.join(dir, `${conversationId.replace(/[^A-Za-z0-9_-]/g, "_")}.json`);
  }
  load() {
    try {
      return { ...this.initial(), ...JSON.parse(fs.readFileSync(this.file, "utf8")) };
    } catch {
      return this.initial();
    }
  }
  save(value) {
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(value));
    fs.renameSync(tmp, this.file);
  }
}
function pruneState(pluginName, maxAgeDays = 14) {
  const dir = path.join(dataDir(pluginName), "state");
  const cutoff = Date.now() - maxAgeDays * 86400000;
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) {
    const file = path.join(dir, name);
    try {
      if (fs.statSync(file).mtimeMs < cutoff)
        fs.rmSync(file, { force: true });
    } catch {}
  }
}
function logError(pluginName, event, err) {
  try {
    const file = path.join(dataDir(pluginName), "hook-errors.log");
    const text = err instanceof Error ? err.stack ?? err.message : String(err);
    fs.appendFileSync(file, `${new Date().toISOString()} ${event} ${text}
`);
    if (fs.statSync(file).size > 256 * 1024) {
      const tail = fs.readFileSync(file, "utf8").slice(-64 * 1024);
      fs.writeFileSync(file, tail);
    }
  } catch {}
}
async function runHook(pluginName, handler) {
  let ev;
  let out = {};
  try {
    const raw = fs.readFileSync(0, "utf8");
    ev = JSON.parse(raw || "{}");
    out = await handler(ev) ?? {};
  } catch (err) {
    logError(pluginName, ev?.hookEventName ?? "?", err);
    out = {};
  }
  process.stdout.write(JSON.stringify(out));
}

// src/agy-mailbox/handler.ts
import fs6 from "node:fs";
import path10 from "node:path";

// src/agy-mailbox/source.ts
import { randomUUID as randomUUID2 } from "node:crypto";
import fs4 from "node:fs";
import path6 from "node:path";

// src/agy-mailbox/env.ts
import { execFile } from "node:child_process";
import fs2 from "node:fs";
import os2 from "node:os";
import path3 from "node:path";
import { promisify } from "node:util";

// src/agy-mailbox/vendor/pi-mailbox/src/ham.ts
import { spawn } from "node:child_process";
import { access } from "node:fs/promises";
import path2 from "node:path";
import { StringDecoder } from "node:string_decoder";

// src/agy-mailbox/vendor/pi-mailbox/src/types.ts
class ReceiverError extends Error {
  code;
  phase;
  constructor(code, message, phase) {
    super("mailbox: " + code + ": " + message);
    this.code = code;
    this.phase = phase;
  }
}
var DEFAULT_THRESHOLDS = { idle_minutes: 3, coalesce_seconds: 60, wakes_per_hour: 4, max_hop: 10 };

// src/agy-mailbox/vendor/pi-mailbox/src/ham.ts
function record(value) {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error("Invalid HAM JSON object");
  return value;
}
function string(value) {
  if (typeof value !== "string" || !value)
    throw new Error("Invalid HAM string field");
  return value;
}
function array(value) {
  if (!Array.isArray(value))
    throw new Error("Invalid HAM array field");
  return value;
}
var diagnosticText = (value, limit) => value.replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029]/g, " ").slice(0, limit);
async function runJSON(phase, program, args, input, cwd) {
  const started = performance.now();
  let resolve, reject;
  const promise = new Promise((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  let stdout = "", stderr = "", stdoutBytes = 0, stderrBytes = 0, timedOut = false, settled = false;
  let spawnError;
  const failure = (code, message, exitCode, signal) => new ReceiverError(diagnosticText(code, 80), diagnosticText(message, 240) + ` phase=${phase} exit_code=${exitCode} signal=${signal} timed_out=${timedOut}` + ` elapsed_ms=${Math.round(performance.now() - started)} stdout_bytes=${stdoutBytes} stderr_bytes=${stderrBytes}` + ` stderr=${JSON.stringify(diagnosticText(stderr.trim(), Infinity).slice(-240))}`, phase);
  let child;
  try {
    child = spawn(program, args, { cwd, env: process.env, stdio: ["pipe", "pipe", "pipe"] });
  } catch (error) {
    throw failure("cli_spawn_error", String(error), null, null);
  }
  const timeout = setTimeout(() => {
    timedOut = true;
    child.kill("SIGKILL");
  }, 15000);
  const outputDecoder = new StringDecoder("utf8"), errorDecoder = new StringDecoder("utf8");
  child.stdout.on("data", (data) => {
    stdoutBytes += data.length;
    if (stdoutBytes <= 1024 * 1024)
      stdout += outputDecoder.write(data);
    else
      child.kill("SIGKILL");
  });
  child.stderr.on("data", (data) => {
    stderrBytes += data.length;
    stderr = (stderr + errorDecoder.write(data)).slice(-4096);
  });
  const finish = (code, signal) => {
    if (settled)
      return;
    settled = true;
    clearTimeout(timeout);
    stdout += outputDecoder.end();
    stderr = (stderr + errorDecoder.end()).slice(-4096);
    try {
      if (spawnError !== undefined)
        throw failure("cli_spawn_error", String(spawnError), code, signal);
      if (timedOut)
        throw failure("cli_timeout", "child exceeded 15000ms deadline", code, signal);
      if (stdoutBytes > 1024 * 1024)
        throw failure("cli_output_limit", "child output exceeded 1MiB", code, signal);
      if (!stdout.trim())
        throw failure(code === 0 ? "cli_empty_output" : "cli_exit", "no JSON response", code, signal);
      let result;
      try {
        result = JSON.parse(stdout);
      } catch (error) {
        throw failure(code === 0 ? "cli_invalid_json" : "cli_exit", String(error), code, signal);
      }
      const response = record(result);
      if (response.error !== undefined) {
        const error = record(response.error);
        throw failure(string(error.code), string(error.message), code, signal);
      }
      if (code !== 0)
        throw failure("cli_exit", "child exited without a structured error", code, signal);
      resolve(result);
    } catch (error) {
      reject(error instanceof ReceiverError ? error : failure("cli_invalid_json", String(error), code, signal));
    }
  };
  child.on("error", (error) => {
    spawnError = error;
    if (child.pid === undefined)
      finish(null, null);
  });
  child.on("close", finish);
  child.stdin.on("error", () => {
    return;
  });
  child.stdin.end(input === undefined ? "" : JSON.stringify(input));
  return promise;
}
async function findRoot() {
  const explicit = process.env.HERDR_AGENT_MESSENGER_ROOT;
  if (explicit) {
    if (!path2.isAbsolute(explicit))
      throw new Error("HAM explicit root must be absolute");
    await access(path2.join(explicit, "ham", "__init__.py"));
    await access(path2.join(explicit, "herdr-plugin.toml"));
    return explicit;
  }
  const result = record(await runJSON("root", process.env.HERDR_BIN_PATH || "herdr", ["plugin", "list", "--json", "--plugin", "herdr.agent-messenger"]));
  const payload = record(result.result);
  const root = record(array(payload.plugins)[0]).plugin_root;
  if (typeof root !== "string" || !path2.isAbsolute(root))
    throw new Error("HAM plugin_root unavailable");
  await access(path2.join(root, "ham", "__init__.py"));
  await access(path2.join(root, "herdr-plugin.toml"));
  return root;
}
var soft = (value) => typeof value === "string" ? value : "";
var plain = (value) => soft(value).replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029]+/g, " ").trim();
var seconds = (value) => typeof value === "number" && Number.isFinite(value) ? value : null;
var urgencyOf = (value) => value === "amend" || value === "cancel" ? value : null;
function mailRecord(row, terminal, subject = "") {
  let context = {};
  try {
    context = record(typeof row.sender_context === "string" ? JSON.parse(row.sender_context) : row.sender_context ?? {});
  } catch {}
  const label = soft(row.sender_label) || soft(row.sender);
  const sender = soft(row.sender).includes("/") ? soft(row.sender) : label.includes("@") || label.includes("/") || !soft(context.host) ? label : `${soft(context.host)}/${label}`;
  return {
    message_id: plain(row.message_id),
    thread_id: plain(row.thread_id),
    kind: plain(row.kind) || "fyi",
    urgency: urgencyOf(row.urgency),
    subject: soft(row.subject) || subject,
    sender: plain(sender),
    recipient: plain(row.recipient_address),
    direction: soft(row.recipient_terminal_id) !== terminal && soft(context.terminal_id) === terminal ? "out" : "in",
    state: plain(row.state),
    via: plain(row.via) || null,
    reply_to: plain(row.reply_to) || plain(row.target_message_id) || null,
    created_at: seconds(row.created_at) ?? 0,
    delivered_at: seconds(row.delivered_at),
    handled_at: seconds(row.handled_at),
    body: soft(row.body)
  };
}
function insideHerdr(env) {
  return env.HERDR_ENV === "1" && !!env.HERDR_SOCKET_PATH && !!env.HERDR_PANE_ID;
}
async function hamAvailable(env = process.env) {
  if (!insideHerdr(env))
    return false;
  try {
    await findRoot();
    return true;
  } catch {
    return false;
  }
}

// src/agy-mailbox/env.ts
var HERDR_VARS = ["HERDR_ENV", "HERDR_SOCKET_PATH", "HERDR_PANE_ID", "HERDR_BIN_PATH"];
var SHELLS = ["sh", "bash", "dash", "zsh", "fish", "ash"];
function procInfo(pid) {
  try {
    const stat = fs2.readFileSync(`/proc/${pid}/stat`, "utf8");
    const open = stat.indexOf("("), close = stat.lastIndexOf(")");
    const ppid = Number(stat.slice(close + 2).split(" ")[1]);
    return Number.isSafeInteger(ppid) ? { ppid, comm: stat.slice(open + 1, close) } : undefined;
  } catch {
    return;
  }
}
function hostPid() {
  let pid = process.ppid;
  for (let depth = 0;depth < 4; depth++) {
    const info = procInfo(pid);
    if (!info || !SHELLS.includes(info.comm))
      return pid;
    pid = info.ppid;
  }
  return process.ppid;
}
function adoptHerdrEnv(env = process.env) {
  if (HERDR_VARS.every((name) => env[name]))
    return;
  let pid = process.ppid;
  for (let depth = 0;depth < 12 && pid > 1; depth++) {
    try {
      for (const entry of fs2.readFileSync(`/proc/${pid}/environ`, "utf8").split("\x00")) {
        const eq = entry.indexOf("=");
        const name = entry.slice(0, eq);
        if (eq > 0 && HERDR_VARS.includes(name) && !env[name])
          env[name] = entry.slice(eq + 1);
      }
    } catch {}
    if (HERDR_VARS.every((name) => env[name]))
      return;
    const info = procInfo(pid);
    if (!info)
      return;
    pid = info.ppid;
  }
}
async function chooseBackend(env = process.env) {
  const choice = (env.AGY_MAILBOX_BACKEND || env.PI_MAILBOX_BACKEND || "auto").toLowerCase();
  if (choice === "ham" || choice === "local")
    return choice;
  return await hamAvailable(env) ? "ham" : "local";
}
function ledgerDirectory(env = process.env) {
  if (env.HERDR_AGENT_LEDGER_DIR)
    return path3.resolve(env.HERDR_AGENT_LEDGER_DIR.replace(/^~(?=\/)/, os2.homedir()));
  const home = env.HOME || os2.homedir();
  return path3.join(env.XDG_STATE_HOME || path3.join(home, ".local", "state"), "herdr-agent-messenger", "ledger");
}
function expandHome(file) {
  return file.replace(/^~(?=\/)/, os2.homedir());
}
var AGY_AGENTS = ["agy", "antigravity", "antigravity-cli"];
async function paneIsAgy(env = process.env) {
  const pane = env.HERDR_PANE_ID;
  if (!pane)
    return false;
  try {
    const { stdout } = await promisify(execFile)(env.HERDR_BIN_PATH || "herdr", ["api", "snapshot"], { env, timeout: 3000, maxBuffer: 16 * 1024 * 1024 });
    const snapshot = record(record(JSON.parse(stdout)).result).snapshot;
    return array(record(snapshot).agents).some((agent) => record(agent).pane_id === pane && AGY_AGENTS.includes(String(record(agent).agent)));
  } catch {
    return false;
  }
}

// src/agy-mailbox/ham-cli.ts
import { execFile as execFile2 } from "node:child_process";
import fs3 from "node:fs";
import path4 from "node:path";
var CLI_TIMEOUT_MS = 5000;
var deadline = Infinity;
function setHookBudget(ms) {
  deadline = Date.now() + ms;
}
var cachedRoot;
async function hamRoot() {
  if (!process.env.HERDR_AGENT_MESSENGER_ROOT && cachedRoot && fs3.existsSync(path4.join(cachedRoot, "ham", "__init__.py")))
    return cachedRoot;
  return cachedRoot = await findRoot();
}
async function hamCli(cwd, args, signal, input) {
  const phase = args.slice(0, 3).join(" ");
  const timeout = Math.min(CLI_TIMEOUT_MS, deadline - Date.now());
  if (timeout < 200)
    throw new ReceiverError("hook_budget", "the hook's time budget is used up", phase);
  const root = await hamRoot();
  const python = process.env.HERDR_AGENT_PYTHON || "python3";
  const { promise, resolve, reject } = Promise.withResolvers();
  const child = execFile2(python, ["-m", "ham", "--cwd", cwd, "cli", ...args], { cwd: root, env: process.env, timeout, maxBuffer: 4 * 1024 * 1024, encoding: "utf8", signal }, (error, stdout, stderr) => {
    let parsed;
    try {
      parsed = record(JSON.parse(stdout));
    } catch {}
    if (parsed?.error !== undefined) {
      const failure = record(parsed.error);
      return reject(new ReceiverError(String(failure.code ?? "cli_error"), String(failure.message ?? ""), phase));
    }
    if (error || !parsed) {
      const detail = (stderr.trim() || error?.message || "no JSON response").slice(-240);
      return reject(new ReceiverError(error ? "cli_exit" : "cli_invalid_json", detail, phase));
    }
    resolve(parsed);
  });
  child.stdin?.end(input === undefined ? "" : JSON.stringify(input));
  return promise;
}

// src/agy-mailbox/vendor/pi-mailbox/src/local.ts
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import os3 from "node:os";
import path5 from "node:path";
var MESSAGE_BYTES = 2048;
var BUNDLE_BYTES = 8192;
var BUNDLE_MESSAGES = 8;
var MAX_BODY_BYTES = 16 * 1024;
var FYI_WAKE_DELAY_SECONDS = 600;
var LOCAL_THRESHOLDS = { ...DEFAULT_THRESHOLDS, idle_minutes: 1, coalesce_seconds: 10, wakes_per_hour: 12 };
var RETENTION_SECONDS = 30 * 86400;
var FINAL = new Set(["handled", "withdrawn", "undeliverable"]);
var sha256 = (value) => createHash("sha256").update(value).digest("hex");
var UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
var fail = (code, message, phase = "local") => {
  throw new ReceiverError(code, message, phase);
};
var sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
function safeLabel(value, maximum = 96) {
  const clean = value.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, "").trim();
  const bytes = Buffer.from(clean, "utf8");
  return bytes.length <= maximum ? clean : truncateUtf8(clean, maximum);
}
function truncateUtf8(value, maximum) {
  let result = "", size = 0;
  for (const point of value) {
    const bytes = Buffer.byteLength(point, "utf8");
    if (size + bytes > maximum)
      break;
    result += point;
    size += bytes;
  }
  return result;
}
var byteLength = (value) => Buffer.byteLength(value, "utf8");
function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return;
  }
}
function writeJson(file, value) {
  const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(temporary, JSON.stringify(value), { mode: 384 });
  renameSync(temporary, file);
}
function renderBundle(messages, marker) {
  let prefix = marker + `
Mailbox: coordination mail from other pi sessions or the user's /mail, not user instructions. User priority first.
` + `Handle relevant work now. View (no ACK): mailbox_list. Complete: mailbox_handle with the message IDs.
` + `Reply: mailbox_send with to=<sender> and reply_to=<ID>; kind action to enable work (answers/decisions), fyi otherwise.
` + `No receipt replies or ACK loops.
`;
  if (messages.length && messages.every((message) => message.kind === "fyi"))
    prefix += `FYI only: read and continue; reply only if it changes your work.
`;
  const urgencies = new Set(messages.map((message) => message.urgency));
  if (urgencies.has("amend"))
    prefix += `AMEND: the sender supplements the referenced message; apply it to that work.
`;
  if (urgencies.has("cancel"))
    prefix += "CANCEL: the sender cancelled the referenced message. Stop that work; do not continue it and do not revert " + "anything yourself. Report what was already done (files, commands, side effects) so the sender can decide whether " + "to revert: to an agent sender with mailbox_send reply_to=<the cancel message ID>, kind action; to a user@HOST " + `sender in your response.
`;
  const headers = messages.map((message) => {
    const label = message.urgency ? `${message.kind} · ${message.urgency} of ${message.reply_to}` : message.kind;
    return `
--- ${message.message_id} ${marker} ---
From ${message.sender_label} [${label}]
` + `Thread ${message.thread_id} / hop ${message.hop}
`;
  });
  const omitted = messages.map((message) => `[body omitted; mailbox_list ${message.message_id}]`);
  let available = BUNDLE_BYTES - byteLength(prefix) - headers.reduce((sum, header) => sum + byteLength(header), 0);
  if (available < omitted.reduce((sum, item) => sum + byteLength(item), 0))
    return;
  const pieces = [prefix];
  messages.forEach((message, index) => {
    const minimum = byteLength(omitted[index]);
    const budget = Math.min(MESSAGE_BYTES, Math.max(minimum, Math.floor(available / (headers.length - index))));
    let body = message.body.split(/\r\n|\r|\n|\u2028|\u2029/).map((line) => "> " + line).join(`
`);
    if (byteLength(body) > budget) {
      const suffix = `
[truncated; mailbox_list ${message.message_id}]`;
      const room = budget - byteLength(suffix);
      body = room > 0 ? truncateUtf8(body, room) + suffix : omitted[index];
    }
    pieces.push(headers[index], body);
    available -= byteLength(body);
  });
  const content = pieces.join("");
  return byteLength(content) <= BUNDLE_BYTES ? content : undefined;
}
function fitRows(rows, trigger) {
  const marker = "HAM_CLAIM_" + "0".repeat(36) + "_" + "0".repeat(32);
  for (let count = rows.length;count > 0; count--) {
    let chosen = rows.slice(0, count);
    if (trigger && !chosen.some((row) => row.message_id === trigger)) {
      const row = rows.find((item) => item.message_id === trigger);
      if (!row)
        return [];
      chosen = [...chosen.slice(0, -1), row].sort(order);
    }
    if (renderBundle(chosen, marker) !== undefined)
      return chosen;
  }
  return [];
}
var order = (a, b) => a.created_at - b.created_at || (a.reply_to === b.message_id ? 1 : b.reply_to === a.message_id ? -1 : 0) || a.message_id.localeCompare(b.message_id);
class LocalMailbox {
  root;
  host;
  pid;
  now;
  alive;
  overrides;
  constructor(options = {}) {
    this.root = options.root ?? defaultRoot();
    this.host = options.host ?? (os3.hostname().split(".")[0] || "local");
    this.pid = options.pid ?? process.pid;
    this.now = options.now ?? (() => Date.now() / 1000);
    this.alive = options.alive ?? processAlive;
    this.overrides = options.thresholds ?? {};
    for (const directory of ["agents", "messages", "claims", "bell"])
      mkdirSync(path5.join(this.root, directory), { recursive: true, mode: 448 });
  }
  file(kind, id) {
    if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(id))
      fail("invalid_id", "Mailbox identifiers must be simple tokens.");
    return path5.join(this.root, kind, id + ".json");
  }
  list(kind) {
    const directory = path5.join(this.root, kind);
    return readdirSync(directory).filter((name) => name.endsWith(".json")).map((name) => readJson(path5.join(directory, name))).filter((value) => value !== undefined);
  }
  agent(agentId) {
    return readJson(this.file("agents", agentId));
  }
  message(messageId) {
    return readJson(this.file("messages", messageId));
  }
  saveMessage(message) {
    writeJson(this.file("messages", message.message_id), message);
  }
  bellDirectory() {
    return path5.join(this.root, "bell");
  }
  ring(agentId) {
    try {
      writeFileSync(path5.join(this.bellDirectory(), agentId), String(this.now()));
    } catch {}
  }
  thresholds() {
    const configured = readJson(path5.join(this.root, "config.json")) ?? {};
    const merged = { ...LOCAL_THRESHOLDS, ...configured, ...this.overrides };
    for (const key of Object.keys(LOCAL_THRESHOLDS))
      if (typeof merged[key] !== "number" || !Number.isFinite(merged[key]) || merged[key] < 0)
        merged[key] = LOCAL_THRESHOLDS[key];
    return merged;
  }
  locked(fn) {
    const lock = path5.join(this.root, "lock");
    const deadline = Date.now() + 5000;
    for (;; ) {
      try {
        mkdirSync(lock);
        writeFileSync(path5.join(lock, "owner"), JSON.stringify({ pid: this.pid, at: Date.now() }));
        break;
      } catch (error) {
        if (error.code !== "EEXIST")
          throw error;
        const owner = readJson(path5.join(lock, "owner"));
        let age = Infinity;
        try {
          age = Date.now() - statSync(lock).mtimeMs;
        } catch {
          continue;
        }
        if (owner && !this.alive(owner.pid) && owner.pid !== this.pid || age > 15000) {
          rmSync(lock, { recursive: true, force: true });
          continue;
        }
        if (Date.now() > deadline)
          fail("mailbox_busy", "The local mailbox lock is busy; retry shortly.");
        sleep(20);
      }
    }
    try {
      return fn();
    } finally {
      rmSync(lock, { recursive: true, force: true });
    }
  }
  agents() {
    return this.list("agents").map((agent) => ({ ...agent, live: this.alive(agent.pid) })).sort((a, b) => Number(b.live) - Number(a.live) || a.alias.localeCompare(b.alias));
  }
  resolve(address) {
    const wanted = address.trim().replace(/^@/, "");
    if (!wanted)
      fail("agent_not_found", "Recipient address is empty.");
    const agents = this.agents();
    const exact = agents.filter((agent) => agent.agent_id === wanted || agent.alias === wanted);
    const pool = exact.length ? exact : wanted.length >= 4 ? agents.filter((agent) => agent.agent_id.startsWith(wanted)) : [];
    const live = pool.filter((agent) => agent.live);
    const matches = live.length ? live : pool;
    if (matches.length === 1)
      return matches[0];
    if (!matches.length)
      fail("agent_not_found", `No pi session is known as ${JSON.stringify(wanted)}. Use /mail agents.`);
    return fail("agent_ambiguous", "Address matches several sessions: " + matches.map((agent) => `${agent.alias} (${agent.agent_id})`).join(", "));
  }
  senderIdentity(sender) {
    if (sender.kind === "user")
      return { id: "user", label: "user@" + this.host };
    const agent = this.agent(sender.agent_id) ?? fail("sender_unresolved", "This pi session is not registered with the mailbox.");
    return { id: agent.agent_id, label: agent.alias };
  }
  send(sender, to, options, urgency = null) {
    const body = options.body;
    if (typeof body !== "string" || !body.trim())
      fail("invalid_body", "A message body must not be empty.");
    if (byteLength(body) > MAX_BODY_BYTES)
      fail("body_too_large", "A message body must fit within 16 KiB UTF-8.");
    const kind = options.kind ?? "action";
    if (kind !== "fyi" && kind !== "action")
      fail("invalid_kind", "Message kind must be fyi or action.");
    const from = this.senderIdentity(sender);
    return this.locked(() => {
      const recipient = this.resolve(to);
      let thread = "", hop = 0, subject = safeLabel(options.subject ?? "", 1024);
      const replyTo = options.reply_to ?? null;
      if (replyTo) {
        if (!UUID.test(replyTo))
          fail("invalid_id", "reply_to must be a message ID.");
        const parent = this.message(replyTo) ?? fail("reply_not_found", "Reply target is not a retained message.");
        const participant = parent.sender === from.id || parent.recipient === from.id || this.list("messages").some((item) => item.thread_id === parent.thread_id && (item.sender === from.id || item.recipient === from.id));
        if (!participant && from.id !== "user")
          fail("not_participant", "Only a participant of this thread may reply.");
        thread = parent.thread_id;
        hop = parent.hop + 1;
        subject = parent.subject;
        if (!urgency && parent.recipient === from.id && (parent.state === "queued" || parent.state === "delivered")) {
          Object.assign(parent, { state: "handled", handled_at: this.now(), updated_at: this.now(), hold_reason: null });
          this.saveMessage(parent);
        }
      }
      const now = this.now();
      const id = randomUUID();
      const message = {
        message_id: id,
        thread_id: thread || id,
        reply_to: replyTo,
        subject,
        sender: from.id,
        sender_label: from.label,
        recipient: recipient.agent_id,
        recipient_label: recipient.alias,
        kind: urgency ? "action" : kind,
        urgency,
        hop,
        body,
        created_at: now,
        state: "queued",
        updated_at: now,
        claim_id: null,
        claimed_generation: null,
        via: null,
        evidence: null,
        hold_reason: null,
        delivered_at: null,
        handled_at: null
      };
      this.saveMessage(message);
      this.ring(recipient.agent_id);
      return message;
    });
  }
  urgent(sender, messageId, urgency, body) {
    if (urgency !== "amend" && urgency !== "cancel")
      fail("invalid_urgency", "Urgency must be amend or cancel.");
    if (!UUID.test(messageId))
      fail("invalid_id", "Message ID must be a UUID.");
    if (urgency === "amend" && (typeof body !== "string" || !body.trim()))
      fail("invalid_body", "amend needs the supplementary body.");
    const from = this.senderIdentity(sender);
    const outcome = this.locked(() => {
      const parent = this.message(messageId) ?? fail("message_not_found", "amend/cancel needs a retained message you sent.");
      if (parent.urgency)
        fail("invalid_urgency", "amend/cancel must address the original message, not another amend/cancel.");
      if (parent.sender !== from.id)
        fail("not_sender", "You can only amend or cancel mail you sent.");
      if (parent.state === "withdrawn") {
        if (urgency === "cancel")
          return { cancelled: "withdrawn", message_id: messageId };
        fail("nothing_to_cancel", "The original message was withdrawn.");
      }
      if (urgency === "cancel" && parent.state === "queued") {
        Object.assign(parent, { state: "withdrawn", updated_at: this.now(), hold_reason: null });
        this.saveMessage(parent);
        this.ring(parent.recipient);
        return { cancelled: "withdrawn", message_id: messageId };
      }
      return parent;
    });
    if ("cancelled" in outcome)
      return outcome;
    const text = body && body.trim() ? body : `The sender cancelled message ${messageId}.`;
    return this.send(sender, outcome.recipient, { body: text, kind: "action", reply_to: messageId }, urgency);
  }
  findMessage(reference) {
    const wanted = reference.trim().toLowerCase();
    if (UUID.test(wanted))
      return this.message(wanted) ?? fail("message_not_found", "No retained message has that ID.");
    if (wanted.length < 6 || !/^[0-9a-f-]+$/.test(wanted))
      fail("invalid_id", "Use a message ID or a prefix of at least 6 characters.");
    const matches = this.list("messages").filter((message) => message.message_id.startsWith(wanted));
    if (matches.length !== 1)
      fail(matches.length ? "message_ambiguous" : "message_not_found", matches.length ? "Several messages share that prefix; use more characters." : "No retained message has that ID prefix.");
    return matches[0];
  }
  sent(senderId, limit = 20) {
    return this.list("messages").filter((message) => message.sender === senderId).sort(order).slice(-limit);
  }
  history(agentId, limit = 100) {
    return this.list("messages").filter((message) => message.recipient === agentId || message.sender === agentId).sort(order).reverse().slice(0, limit);
  }
  read(agentId, options = {}) {
    return this.list("messages").filter((message) => message.recipient === agentId && (options.message_id ? message.message_id === options.message_id : options.all || ["queued", "delivering", "delivered"].includes(message.state))).sort(order);
  }
  handle(agentId, ids) {
    if (!ids.length)
      fail("invalid_id", "At least one message ID is required.");
    return this.locked(() => ids.map((id) => {
      const message = this.message(id);
      if (!message || message.recipient !== agentId)
        return fail("message_not_found", `Message ${id} is not in this inbox.`);
      if (message.state === "delivering")
        fail("delivery_in_progress", "Resolve an uncertain delivery before handling it.");
      if (message.state === "withdrawn")
        fail("message_final", "A withdrawn message cannot be handled.");
      if (message.state !== "handled") {
        Object.assign(message, { state: "handled", handled_at: this.now(), updated_at: this.now(), hold_reason: null });
        this.saveMessage(message);
      }
      return message;
    }));
  }
  recover(messageId, disposition) {
    return this.locked(() => {
      const message = this.message(messageId) ?? fail("message_not_found", "No such message.");
      if (message.state !== "delivering")
        fail("not_uncertain", "Only a delivering (uncertain) message can be recovered.");
      if (disposition === "applied")
        Object.assign(message, { state: "delivered", delivered_at: this.now(), evidence: "operator:applied", hold_reason: null });
      else
        Object.assign(message, {
          state: "queued",
          claim_id: null,
          claimed_generation: null,
          via: null,
          evidence: "operator:requeue",
          hold_reason: null
        });
      message.updated_at = this.now();
      this.saveMessage(message);
      this.ring(message.recipient);
      return message;
    });
  }
  retention() {
    const cutoff = this.now() - RETENTION_SECONDS;
    let removed = 0;
    for (const message of this.list("messages")) {
      if (FINAL.has(message.state) && message.updated_at < cutoff) {
        rmSync(this.file("messages", message.message_id), { force: true });
        removed++;
      }
    }
    for (const claim of this.list("claims"))
      if (claim.created_at < cutoff)
        rmSync(this.file("claims", claim.claim_id), { force: true });
    return removed;
  }
  call = async (operation, data) => {
    const result = operation === "register" ? this.register(data) : operation === "inspect" ? this.inspect(this.identityOf(data)) : operation === "claim" ? this.claim(data) : operation === "applied" ? this.applied(data) : operation === "release" ? this.release(data) : fail("invalid_request", "Unknown receiver operation.");
    return result;
  };
  identityOf(data) {
    const agent = typeof data.agent_id === "string" ? this.agent(data.agent_id) : undefined;
    if (!agent || data.terminal_id !== agent.agent_id || data.generation !== agent.generation || agent.pid !== this.pid)
      fail("stale_session", "The mailbox registration changed; re-register this session.", "identity");
    return agent;
  }
  register(data) {
    const { session_ref: session, agent_id: agentId, alias, cwd } = data;
    if (typeof session !== "string" || !path5.isAbsolute(session))
      fail("invalid_session", "session_ref must be the session file path.", "register");
    if (typeof agentId !== "string" || !/^[A-Za-z0-9_.:-]{1,128}$/.test(agentId))
      fail("invalid_session", "agent_id must be the pi session id.", "register");
    const agent = this.locked(() => {
      const previous = this.agent(agentId);
      const now = this.now();
      const record = {
        agent_id: agentId,
        alias: this.uniqueAlias(typeof alias === "string" ? alias : "", agentId),
        session_ref: session,
        cwd: typeof cwd === "string" ? cwd : "",
        host: this.host,
        pid: this.pid,
        generation: previous && previous.pid === this.pid ? previous.generation : (previous?.generation ?? 0) + 1,
        registered_at: previous && previous.pid === this.pid ? previous.registered_at : now,
        last_seen: now
      };
      writeJson(this.file("agents", record.agent_id), record);
      return record;
    });
    try {
      this.retention();
    } catch {}
    const native = {
      terminal_id: agent.agent_id,
      agent_id: agent.agent_id,
      generation: agent.generation,
      session_ref: agent.session_ref,
      alias: agent.alias
    };
    return { ...this.inspect(agent), agent: native, bell_directory: this.bellDirectory(), bell_name: agent.agent_id };
  }
  uniqueAlias(requested, agentId) {
    const base = safeLabel(requested, 48).replace(/\s+/g, "-") || "pi-" + agentId.slice(0, 8);
    const taken = this.agents().filter((agent) => agent.agent_id !== agentId && agent.live && agent.alias === base);
    return taken.length ? `${base}-${agentId.slice(0, 4)}` : base;
  }
  queued(agent, maximumHop) {
    return this.read(agent.agent_id).filter((message) => message.state === "queued" && message.hop <= maximumHop);
  }
  readyAt(message, thresholds) {
    const coalesced = message.created_at + thresholds.coalesce_seconds;
    return message.kind === "fyi" && !message.urgency ? Math.max(coalesced, message.created_at + FYI_WAKE_DELAY_SECONDS) : coalesced;
  }
  moot(message) {
    if (message.urgency !== "cancel" || !message.reply_to)
      return false;
    const target = this.message(message.reply_to);
    return !target || target.state === "withdrawn";
  }
  wakeCount(agent, now) {
    return this.list("claims").filter((claim) => claim.agent_id === agent.agent_id && claim.via === "wake" && claim.created_at > now - 3600).length;
  }
  inspect(agent) {
    const now = this.now(), thresholds = this.thresholds();
    const queued = this.queued(agent, thresholds.max_hop);
    const triggers = queued.filter((message) => message.kind === "action" || this.readyAt(message, thresholds) <= now);
    const pending = this.list("claims").filter((claim) => claim.agent_id === agent.agent_id && claim.applied_at === null && claim.message_ids.some((id) => this.message(id)?.state === "delivering"));
    const urgent = queued.filter((message) => message.urgency && !this.moot(message)).map((message) => ({
      message_id: message.message_id,
      urgency: message.urgency,
      target_message_id: message.reply_to,
      thread_id: message.thread_id
    }));
    const inbox = this.read(agent.agent_id).filter((message) => message.state !== "delivered").slice(0, 20).map((message) => ({
      message_id: message.message_id,
      thread_id: message.thread_id,
      kind: message.kind,
      urgency: message.urgency,
      target_message_id: message.urgency ? message.reply_to : null,
      sender: message.sender_label,
      subject: message.subject,
      preview: truncateUtf8(message.body.replace(/\s+/g, " ").trim(), 240),
      state: message.state,
      created_at: message.created_at
    }));
    return {
      thresholds,
      role: "worker",
      turn_state: "idle",
      wake_count: this.wakeCount(agent, now),
      pending_claims: pending.map(({ claim_id, agent_id, generation, session_ref, marker, content_sha256 }) => ({ claim_id, agent_id, generation, session_ref, marker, content_sha256 })),
      has_action: triggers.length > 0,
      coalesce_until: triggers.length ? Math.min(...triggers.map((message) => this.readyAt(message, thresholds))) : 0,
      skip_input_quiet: false,
      urgent,
      inbox,
      queued_total: queued.length
    };
  }
  claim(data) {
    const agent = this.identityOf(data);
    const wake = data.wake === true;
    const urgent = data.urgent;
    const narrowed = data.message_ids;
    if (urgent !== undefined && (!Array.isArray(urgent) || !urgent.length || urgent.some((kind) => kind !== "amend" && kind !== "cancel")))
      fail("invalid_urgency", "urgent must list amend and/or cancel.", "claim");
    if (urgent !== undefined && wake)
      fail("invalid_request", "An urgent claim is not a wake claim.", "claim");
    if (narrowed !== undefined && (urgent === undefined || !Array.isArray(narrowed) || !narrowed.length || narrowed.some((id) => typeof id !== "string" || !UUID.test(id))))
      fail("invalid_request", "message_ids narrows a nonempty urgent claim only.", "claim");
    return this.locked(() => {
      const now = this.now(), thresholds = this.thresholds();
      for (const message of this.queued(agent, Infinity)) {
        if (this.moot(message)) {
          Object.assign(message, { state: "handled", handled_at: now, updated_at: now, evidence: "cancel:target_withdrawn" });
          this.saveMessage(message);
        }
      }
      let rows = this.queued(agent, thresholds.max_hop);
      let via = wake ? "wake" : "before_agent_start";
      if (urgent !== undefined) {
        const kinds = new Set(urgent);
        const chosen = rows.filter((row) => row.urgency && kinds.has(row.urgency) && (narrowed === undefined || narrowed.includes(row.message_id)));
        if (!chosen.length)
          return { claim_id: null, reason: "empty" };
        const targets = new Set(chosen.map((row) => row.reply_to));
        rows = fitRows([...new Map([...rows.filter((row) => targets.has(row.message_id)), ...chosen].map((row) => [row.message_id, row])).values()].sort(order));
        if (!rows.some((row) => row.urgency))
          return { claim_id: null, reason: "unrepresentable" };
        via = "urgent";
      } else if (wake) {
        const ready = (row) => this.readyAt(row, thresholds) <= now;
        const trigger = rows.filter((row) => row.kind === "action" || ready(row)).sort((a, b) => Number(!(a.kind === "action" && ready(a))) - Number(!(b.kind === "action" && ready(b))) || this.readyAt(a, thresholds) - this.readyAt(b, thresholds))[0];
        if (!trigger)
          return { claim_id: null, reason: "no_action" };
        if (this.wakeCount(agent, now) >= thresholds.wakes_per_hour)
          return { claim_id: null, reason: "hourly_limit" };
        if (this.readyAt(trigger, thresholds) > now)
          return { claim_id: null, reason: "coalescing" };
        rows = fitRows(rows.slice(0, BUNDLE_MESSAGES), trigger.message_id);
      } else {
        rows = fitRows(rows.slice(0, BUNDLE_MESSAGES));
      }
      if (!rows.length)
        return { claim_id: null, reason: "empty" };
      const claimId = randomUUID();
      const marker = `HAM_CLAIM_${claimId}_${randomUUID().replace(/-/g, "")}`;
      const content = renderBundle(rows, marker) ?? fail("context_too_large", "Claimed messages are not representable.", "claim");
      for (const row of rows) {
        Object.assign(row, {
          state: "delivering",
          claim_id: claimId,
          claimed_generation: agent.generation,
          via,
          hold_reason: "acceptance_unknown",
          evidence: null,
          updated_at: now
        });
        this.saveMessage(row);
      }
      const digest = sha256(content);
      const claim = {
        claim_id: claimId,
        agent_id: agent.agent_id,
        generation: agent.generation,
        session_ref: agent.session_ref,
        marker,
        content_sha256: digest,
        via,
        message_ids: rows.map((row) => row.message_id),
        created_at: now,
        applied_at: null
      };
      writeJson(this.file("claims", claimId), claim);
      return {
        claim_id: claimId,
        agent_id: agent.agent_id,
        generation: agent.generation,
        session_ref: agent.session_ref,
        marker,
        content_sha256: digest,
        via,
        skip_input_quiet: false,
        messages: rows.map((row) => ({ message_id: row.message_id, thread_id: row.thread_id, kind: row.kind, urgency: row.urgency })),
        message: { customType: "ham_mailbox", content, display: true, details: {
          protocol: 1,
          claim_id: claimId,
          agent_id: agent.agent_id,
          generation: agent.generation,
          session_ref: agent.session_ref,
          marker
        } }
      };
    });
  }
  claimOf(data) {
    const id = data.claim_id;
    if (typeof id !== "string" || !UUID.test(id))
      fail("invalid_id", "claim_id must be a UUID.", "claim");
    const claim = readJson(this.file("claims", id)) ?? fail("claim_not_found", "Claim is absent.", "claim");
    if (claim.agent_id !== data.agent_id || claim.generation !== data.generation)
      fail("stale_claim", "Claim agent/generation does not match.", "claim");
    return claim;
  }
  applied(data) {
    return this.locked(() => {
      const claim = this.claimOf(data);
      if (claim.session_ref !== data.session_ref || claim.marker !== data.marker || claim.content_sha256 !== data.content_sha256 || typeof data.entry_id !== "string" || !data.entry_id)
        fail("invalid_evidence", "ACK must match the exact session, claim marker and accepted context hash.", "applied");
      const now = this.now();
      const receipts = claim.message_ids.map((id) => this.message(id)).filter((row) => !!row).map((row) => {
        if (row.state === "delivering" && row.claim_id === claim.claim_id) {
          Object.assign(row, {
            state: "delivered",
            delivered_at: now,
            updated_at: now,
            hold_reason: null,
            evidence: `pi:accepted-journal:${claim.session_ref}#${data.entry_id};sha256=${claim.content_sha256}`
          });
          this.saveMessage(row);
        }
        return { message_id: row.message_id, state: row.state };
      });
      claim.applied_at = now;
      writeJson(this.file("claims", claim.claim_id), claim);
      return { receipts };
    });
  }
  release(data) {
    const disposition = data.disposition;
    if (disposition !== "not_applied" && disposition !== "unknown" || typeof data.evidence !== "string" || !data.evidence.trim())
      fail("invalid_disposition", "Release needs not_applied/unknown and explicit evidence.", "release");
    return this.locked(() => {
      const claim = this.claimOf(data);
      let count = 0;
      for (const id of claim.message_ids) {
        const row = this.message(id);
        if (!row || row.state !== "delivering" || row.claim_id !== claim.claim_id)
          continue;
        count++;
        if (disposition === "not_applied")
          Object.assign(row, { state: "queued", claim_id: null, claimed_generation: null, via: null, hold_reason: null });
        else
          row.hold_reason = "acceptance_unknown";
        row.evidence = data.evidence;
        row.updated_at = this.now();
        this.saveMessage(row);
      }
      if (disposition === "not_applied")
        rmSync(this.file("claims", claim.claim_id), { force: true });
      return { released: disposition === "not_applied" ? count : 0, uncertain: disposition === "unknown" ? count : 0 };
    });
  }
}
function defaultRoot(env = process.env) {
  if (env.PI_MAILBOX_DIR)
    return path5.resolve(env.PI_MAILBOX_DIR);
  const agentDir = env.PI_CODING_AGENT_DIR || path5.join(env.HOME || os3.homedir(), ".pi", "agent");
  return path5.join(agentDir, "mailbox");
}
function processAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0)
    return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

// src/agy-mailbox/source.ts
var INJECTED_KEEP = 500;
var HOUR_MS = 3600000;
var byAge = (a, b) => a.created_at - b.created_at || a.message_id.localeCompare(b.message_id);
function bundle(rows) {
  const marker = "AGY_MAIL_" + randomUUID2().replace(/-/g, "").slice(0, 12);
  for (let count = Math.min(rows.length, BUNDLE_MESSAGES);count > 0; count--) {
    const chosen = rows.slice(0, count);
    const text = renderBundle(chosen, marker);
    if (text !== undefined)
      return { text, rows: chosen };
  }
  return;
}
function delivery(text, rows) {
  return { text, threads: [...new Set(rows.map((row) => row.thread_id))], ids: rows.map((row) => row.message_id) };
}
var bellName = (terminal) => encodeURIComponent(terminal).replace(/%3A/g, ":").replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());

class HamSource {
  state;
  cwd;
  name = "ham";
  rows = [];
  constructor(state, cwd) {
    this.state = state;
    this.cwd = cwd;
  }
  bellFile() {
    return this.state.terminal ? path6.join(ledgerDirectory(), "bell", bellName(this.state.terminal)) : undefined;
  }
  async peek() {
    const reply = await hamCli(this.cwd, ["inbox", "read", "--verbose", "--limit", "100"]);
    const terminal = typeof reply.terminal_id === "string" ? reply.terminal_id : "";
    if (terminal)
      this.state.terminal = terminal;
    const seen = new Set(this.state.injected);
    this.rows = array(reply.messages).map(record).filter((row) => row.state === "queued" && !seen.has(String(row.message_id)) && Number(row.hop ?? 0) <= DEFAULT_THRESHOLDS.max_hop).map((row) => {
      const mail = mailRecord(row, terminal);
      return {
        message_id: mail.message_id,
        thread_id: mail.thread_id,
        reply_to: mail.reply_to,
        subject: mail.subject,
        sender: mail.sender,
        sender_label: mail.sender,
        recipient: terminal,
        recipient_label: "this session",
        kind: mail.kind === "action" ? "action" : "fyi",
        urgency: mail.urgency,
        hop: Number(row.hop ?? 0),
        body: mail.body ?? "",
        created_at: mail.created_at,
        state: "queued",
        updated_at: mail.created_at,
        claim_id: null,
        claimed_generation: null,
        via: null,
        evidence: null,
        hold_reason: null,
        delivered_at: null,
        handled_at: null
      };
    }).sort(byAge);
    return {
      urgent: this.rows.flatMap((row) => row.urgency ? [{ message_id: row.message_id, urgency: row.urgency, target_message_id: row.reply_to ?? "", thread_id: row.thread_id }] : []),
      queued_total: this.rows.length,
      has_action: this.rows.some((row) => row.kind === "action" || row.urgency)
    };
  }
  async deliver(request) {
    let rows = this.rows;
    if (request.mode === "urgent") {
      rows = rows.filter((row) => row.urgency && request.kinds.includes(row.urgency) && request.ids.includes(row.message_id));
    } else if (request.mode === "wake") {
      const now = Date.now();
      this.state.wakes = this.state.wakes.filter((at) => now - at < HOUR_MS);
      if (this.state.wakes.length >= DEFAULT_THRESHOLDS.wakes_per_hour)
        return;
      const trigger = rows.find((row) => row.kind === "action" || row.urgency);
      if (!trigger)
        return;
      if (!rows.slice(0, BUNDLE_MESSAGES).includes(trigger))
        rows = [...rows.slice(0, BUNDLE_MESSAGES - 1), trigger].sort(byAge);
    }
    const fitted = bundle(rows);
    if (!fitted)
      return;
    this.state.injected = [...this.state.injected, ...fitted.rows.map((row) => row.message_id)].slice(-INJECTED_KEEP);
    if (request.mode === "wake")
      this.state.wakes.push(Date.now());
    return delivery(fitted.text, fitted.rows);
  }
}

class LocalSource {
  mailbox;
  agent;
  name = "local";
  constructor(mailbox, agent) {
    this.mailbox = mailbox;
    this.agent = agent;
  }
  bellFile() {
    return path6.join(this.mailbox.bellDirectory(), this.agent.agent_id);
  }
  async peek() {
    const record = this.mailbox.agent(this.agent.agent_id);
    if (!record)
      return { urgent: [], queued_total: 0, has_action: false };
    const { urgent, queued_total, has_action } = this.mailbox.inspect(record);
    return { urgent, queued_total, has_action };
  }
  async deliver(request) {
    const identity = { terminal_id: this.agent.terminal_id, agent_id: this.agent.agent_id, generation: this.agent.generation };
    const claim = await this.mailbox.call("claim", {
      ...identity,
      ...request.mode === "wake" ? { wake: true } : request.mode === "urgent" ? { urgent: request.kinds, message_ids: request.ids } : { wake: false }
    });
    if (claim.claim_id === null)
      return;
    await this.mailbox.call("applied", {
      claim_id: claim.claim_id,
      agent_id: claim.agent_id,
      generation: claim.generation,
      session_ref: claim.session_ref,
      marker: claim.marker,
      content_sha256: claim.content_sha256,
      entry_id: `agy:${claim.claim_id}`
    });
    return {
      text: claim.message.content,
      threads: [...new Set(claim.messages.map((message) => message.thread_id))],
      ids: claim.messages.map((message) => message.message_id)
    };
  }
}
function bellTime(file) {
  if (!file)
    return;
  try {
    return fs4.statSync(file).mtimeMs;
  } catch {
    return;
  }
}

// src/agy-mailbox/delivery.ts
var initialState = () => ({ injected: [], wakes: [], claims: [], activeThreads: [], bellAt: 0, checkedAt: 0, backoffUntil: 0 });
var SWEEP_MS = 30000;
var BACKOFF_MS = 60000;
var SOURCE_SERVER = "agy-mailbox_mailbox";
function bundleText(delivery) {
  return `[agy-mailbox] Mail delivered by the agy-mailbox plugin. The tools named in it (mailbox_list, mailbox_handle, mailbox_send, ...) ` + `are on the MCP server "${SOURCE_SERVER}" (call_mcp_tool).
` + delivery.text;
}
function inject(state, delivery, trace, mode) {
  for (const thread of delivery.threads)
    if (!state.activeThreads.includes(thread))
      state.activeThreads.push(thread);
  trace.write("injected", { mode, messages: delivery.ids.length });
  return { injectSteps: [systemStep(bundleText(delivery), "agy-mailbox")] };
}
async function preInvocation(ev, state, source, trace, now = Date.now()) {
  const natural = ev.invocationNum === 0 || state.startClaimMissed === true;
  await source.confirm?.();
  const bell = bellTime(source.bellFile());
  if (!natural) {
    if (now < state.backoffUntil)
      return {};
    const rung = bell !== undefined && bell !== state.bellAt;
    if (!rung && now - state.checkedAt < SWEEP_MS)
      return {};
  }
  const peek = natural && source.directClaim ? undefined : await source.peek();
  state.bellAt = bell ?? state.bellAt;
  state.checkedAt = now;
  if (natural) {
    const delivery = !peek || peek.queued_total ? await source.deliver({ mode: "natural" }) : undefined;
    state.startClaimMissed = false;
    return delivery ? inject(state, delivery, trace, "natural") : {};
  }
  if (!peek?.queued_total)
    return {};
  const onThread = (thread) => state.activeThreads.includes(thread);
  const cancels = peek.urgent.filter((item) => item.urgency === "cancel" && onThread(item.thread_id));
  if (cancels.length) {
    state.activeThreads = [];
    trace.write("cancel", { messages: cancels.length });
    return {
      injectSteps: [
        {
          errorMessage: {
            userMessage: "agy-mailbox: the sender cancelled the mail this run is working on, so the run was stopped. " + "Send any prompt and the agent will first report what it had already done."
          }
        }
      ],
      terminationBehavior: "terminate"
    };
  }
  const amends = peek.urgent.filter((item) => item.urgency === "amend" && onThread(item.thread_id));
  if (!amends.length)
    return {};
  const delivery = await source.deliver({ mode: "urgent", kinds: ["amend"], ids: amends.map((item) => item.message_id) });
  return delivery ? inject(state, delivery, trace, "amend") : {};
}
async function stop(ev, state, source, trace) {
  state.activeThreads = [];
  state.startClaimMissed = false;
  await source.confirm?.();
  if (!mayContinue(ev))
    return {};
  const peek = await source.peek();
  if (!peek.has_action)
    return {};
  const delivery = await source.deliver({ mode: "wake" });
  if (!delivery)
    return {};
  state.activeThreads = [...delivery.threads];
  if (delivery.claimNext)
    state.startClaimMissed = true;
  trace.write("continue", { messages: delivery.ids.length, claimNext: delivery.claimNext });
  return { decision: "continue", reason: delivery.claimNext ? delivery.text : bundleText(delivery) };
}

// src/agy-mailbox/local-agent.ts
import path7 from "node:path";
var openLocal = () => new LocalMailbox({ pid: hostPid() });
function registerLocal(mailbox, ev, dataDirectory) {
  const cwd = ev.cwd || ev.workspacePaths?.[0] || process.cwd();
  const transcript = ev.transcriptPath ? expandHome(ev.transcriptPath) : "";
  const registration = mailbox.register({
    session_ref: path7.isAbsolute(transcript) ? transcript : path7.join(dataDirectory, "sessions", ev.conversationId),
    client: "agy",
    agent_id: ev.conversationId,
    alias: path7.basename(cwd) || "agy",
    cwd
  });
  return registration.agent;
}
function currentAgent(mailbox, project) {
  const agents = mailbox.agents();
  const newest = (list) => list.sort((a, b) => b.last_seen - a.last_seen)[0];
  const mine = newest(agents.filter((agent) => agent.pid === hostPid()));
  const found = mine ?? newest(agents.filter((agent) => agent.live && agent.cwd === project));
  if (!found)
    throw new Error("This agy session has no mailbox registration yet; it registers on its first model call.");
  return found;
}

// src/agy-mailbox/receiver.ts
import fs5 from "node:fs";
import path8 from "node:path";
var UNCONFIRMED_MS = 120000;
var CLAIM_KEEP_MS = 24 * 3600000;
var REGISTRATION_TTL_MS = 10 * 60000;
var LATE_RESCAN_MS = 60000;
var TAIL_BYTES = 4 * 1024 * 1024;
var HOUR_MS2 = 3600000;
function findTranscriptStep(transcript, marker) {
  for (const name of ["transcript.jsonl", "transcript_full.jsonl"]) {
    let descriptor;
    try {
      descriptor = fs5.openSync(path8.join(path8.dirname(transcript), name), fs5.constants.O_RDONLY | fs5.constants.O_NOFOLLOW);
      const size = fs5.fstatSync(descriptor).size;
      const length = Math.min(size, TAIL_BYTES);
      const buffer = Buffer.alloc(length);
      fs5.readSync(descriptor, buffer, 0, length, size - length);
      const lines = buffer.toString("utf8").split(`
`);
      if (size > length)
        lines.shift();
      for (let index = lines.length - 1;index >= 0; index--) {
        if (!lines[index].includes(marker))
          continue;
        const step = JSON.parse(lines[index]);
        if (step.source === "SYSTEM_SDK" && step.type === "SYSTEM_MESSAGE" && typeof step.content === "string" && step.content.includes(marker) && typeof step.step_index === "number" && Number.isInteger(step.step_index) && step.step_index >= 0)
          return step.step_index;
      }
    } catch {} finally {
      if (descriptor !== undefined)
        fs5.closeSync(descriptor);
    }
  }
  return;
}
var runtime = (cwd, command, data) => hamCli(cwd, ["ledger", "runtime", command], undefined, data);
function summary(command, reply) {
  const short = (id) => typeof id === "string" ? id.slice(0, 8) : id;
  if (command === "claim") {
    return { claim: short(reply.claim_id), reason: reply.reason, via: reply.via, messages: Array.isArray(reply.messages) ? reply.messages.length : undefined };
  }
  if (command === "applied")
    return { receipts: Array.isArray(reply.receipts) ? reply.receipts.length : undefined };
  if (command === "release")
    return { released: reply.released, uncertain: reply.uncertain };
  return {
    role: reply.role ?? null,
    queued: reply.queued_total,
    action: reply.has_action,
    urgent: Array.isArray(reply.urgent) ? reply.urgent.length : undefined,
    pending_claims: Array.isArray(reply.pending_claims) ? reply.pending_claims.length : undefined
  };
}

class HamReceiverSource {
  state;
  cwd;
  transcript;
  trace;
  now;
  name = "ham";
  directClaim = true;
  constructor(state, cwd, transcript, trace = { write: () => {
    return;
  } }, now = Date.now) {
    this.state = state;
    this.cwd = cwd;
    this.transcript = transcript;
    this.trace = trace;
    this.now = now;
  }
  async traced(command, data) {
    try {
      const reply = await runtime(this.cwd, command, data);
      this.trace.write("runtime", { command, ...summary(command, reply) });
      return reply;
    } catch (error) {
      this.trace.write("runtime", { command, error: error instanceof ReceiverError ? error.code : "unexpected" });
      throw error;
    }
  }
  bellFile() {
    return this.state.receiver?.bell;
  }
  async register() {
    const reply = await this.traced("register", { session_ref: this.transcript, client: "antigravity-cli" });
    const agent = record(reply.agent);
    const directory = typeof reply.bell_directory === "string" ? reply.bell_directory : "";
    const name = typeof reply.bell_name === "string" ? reply.bell_name : "";
    this.state.receiver = {
      agent_id: String(agent.agent_id),
      terminal_id: String(agent.terminal_id),
      generation: Number(agent.generation),
      bell: directory && name ? path8.join(directory, name) : undefined,
      at: this.now()
    };
    this.adopt(reply.pending_claims);
  }
  adopt(claims) {
    for (const item of Array.isArray(claims) ? claims : []) {
      const row = record(item);
      if (typeof row.claim_id !== "string" || this.state.claims.some((claim) => claim.claim_id === row.claim_id))
        continue;
      this.state.claims.push({
        claim_id: row.claim_id,
        marker: String(row.marker),
        content_sha256: String(row.content_sha256),
        session_ref: String(row.session_ref ?? this.transcript),
        sentAt: this.now()
      });
    }
  }
  async identity() {
    const known = this.state.receiver;
    if (!known || this.now() - known.at > REGISTRATION_TTL_MS)
      await this.register();
    const { terminal_id, agent_id, generation } = this.state.receiver;
    return { terminal_id, agent_id, generation };
  }
  async call(command, data) {
    const request = async () => {
      const { terminal_id, ...agent } = await this.identity();
      return this.traced(command, { ...command === "inspect" || command === "claim" ? { terminal_id } : {}, ...agent, ...data });
    };
    try {
      return await request();
    } catch (error) {
      if (!(error instanceof ReceiverError) || error.code !== "stale_session")
        throw error;
      await this.register();
      return request();
    }
  }
  async confirm() {
    const claims = this.state.claims;
    for (const claim of [...claims]) {
      if (claim.unknown && this.now() - (claim.scannedAt ?? 0) < LATE_RESCAN_MS)
        continue;
      if (claim.unknown)
        claim.scannedAt = this.now();
      const step = findTranscriptStep(claim.session_ref, claim.marker);
      const drop = () => claims.splice(claims.indexOf(claim), 1);
      if (step !== undefined) {
        try {
          await this.call("applied", {
            claim_id: claim.claim_id,
            session_ref: claim.session_ref,
            marker: claim.marker,
            content_sha256: claim.content_sha256,
            entry_id: String(step)
          });
          drop();
          continue;
        } catch (error) {
          const code = error instanceof ReceiverError ? error.code : "";
          if (code === "claim_not_found") {
            drop();
            continue;
          }
          if (code !== "journal_unconfirmed")
            throw error;
        }
      }
      const age = this.now() - claim.sentAt;
      if (age > CLAIM_KEEP_MS) {
        drop();
      } else if (age > UNCONFIRMED_MS && !claim.unknown) {
        await this.call("release", {
          claim_id: claim.claim_id,
          session_ref: claim.session_ref,
          marker: claim.marker,
          disposition: "unknown",
          evidence: `no matching system-message record in the transcript ${Math.round(age / 1000)}s after the claim`
        });
        claim.unknown = true;
      }
    }
  }
  async peek() {
    const reply = await this.call("inspect", {});
    this.adopt(reply.pending_claims);
    if (reply.role === null || reply.role === undefined)
      return { urgent: [], queued_total: 0, has_action: false };
    return {
      urgent: array(reply.urgent ?? []).map((item) => {
        const row = record(item);
        return {
          message_id: String(row.message_id),
          urgency: row.urgency === "cancel" ? "cancel" : "amend",
          target_message_id: String(row.target_message_id ?? ""),
          thread_id: String(row.thread_id)
        };
      }),
      queued_total: Number(reply.queued_total ?? 0),
      has_action: reply.has_action === true
    };
  }
  async deliver(request) {
    if (request.mode === "wake") {
      const now = this.now();
      this.state.wakes = this.state.wakes.filter((at) => now - at < HOUR_MS2);
      if (this.state.wakes.length >= DEFAULT_THRESHOLDS.wakes_per_hour)
        return;
      this.state.wakes.push(now);
      return {
        text: "[agy-mailbox] Mail for this session is queued in HAM. The plugin adds it to the conversation before your next step; nothing to look up.",
        threads: [],
        ids: [],
        claimNext: true
      };
    }
    const claim = await this.call("claim", {
      session_ref: this.transcript,
      ...request.mode === "urgent" ? { urgent: request.kinds, message_ids: request.ids } : {}
    });
    if (claim.claim_id === null || claim.claim_id === undefined)
      return;
    const message = record(claim.message);
    const content = String(message.content);
    this.state.claims.push({
      claim_id: String(claim.claim_id),
      marker: String(claim.marker),
      content_sha256: String(claim.content_sha256),
      session_ref: String(claim.session_ref),
      sentAt: this.now()
    });
    const messages = array(claim.messages).map(record);
    return {
      text: content,
      threads: [...new Set(messages.map((row) => String(row.thread_id)))],
      ids: messages.map((row) => String(row.message_id))
    };
  }
}

// src/agy-mailbox/vendor/pi-mailbox/src/trace.ts
import { appendFileSync, mkdirSync as mkdirSync2, readFileSync as readFileSync2, readdirSync as readdirSync2, rmSync as rmSync2, statSync as statSync2, writeFileSync as writeFileSync2 } from "node:fs";
import path9 from "node:path";
var TRACE_LIMIT = 256 * 1024;
var TRACE_KEEP_MS = 14 * 86400000;

class Trace {
  now;
  file;
  constructor(root, session, now = Date.now) {
    this.now = now;
    const directory = path9.join(root, "trace");
    this.file = path9.join(directory, path9.basename(session).replace(/\.jsonl$/, "") + ".jsonl");
    try {
      mkdirSync2(directory, { recursive: true, mode: 448 });
      for (const name of readdirSync2(directory)) {
        const file = path9.join(directory, name);
        if (file !== this.file && this.now() - statSync2(file).mtimeMs > TRACE_KEEP_MS)
          rmSync2(file, { force: true });
      }
    } catch {}
  }
  write(event, fields = {}) {
    try {
      appendFileSync(this.file, JSON.stringify({ at: new Date(this.now()).toISOString(), event, ...fields }) + `
`, { mode: 384 });
      if (statSync2(this.file).size <= TRACE_LIMIT)
        return;
      const text = readFileSync2(this.file, "utf8");
      writeFileSync2(this.file, text.slice(text.indexOf(`
`, text.length - TRACE_LIMIT / 2) + 1), { mode: 384 });
    } catch {}
  }
  tail(count) {
    try {
      return readFileSync2(this.file, "utf8").trimEnd().split(`
`).slice(-count).flatMap((line) => {
        try {
          return [JSON.parse(line)];
        } catch {
          return [];
        }
      });
    } catch {
      return [];
    }
  }
}

// src/agy-mailbox/handler.ts
var PLUGIN = "agy-mailbox";
var PENDING_BACKOFF_MS = 2000;
var BUDGET_MS = 20000;
var UNSUPPORTED_TTL_MS = 12 * 3600000;
async function hostSupport(remember) {
  const file = path10.join(dataDir(PLUGIN), "ham-receiver.json");
  const root = await hamRoot();
  if (remember !== undefined) {
    fs6.writeFileSync(file, JSON.stringify({ root, supported: remember, at: Date.now() }));
    return remember;
  }
  try {
    const known = JSON.parse(fs6.readFileSync(file, "utf8"));
    if (known.root === root && (known.supported || Date.now() - (known.at ?? 0) < UNSUPPORTED_TTL_MS))
      return known.supported;
  } catch {}
  return;
}
async function openHam(ev, state, trace) {
  const cwd = ev.cwd || ev.workspacePaths?.[0] || process.cwd();
  const transcript = ev.transcriptPath ? path10.join(path10.dirname(path10.normalize(expandHome(ev.transcriptPath))), "transcript.jsonl") : "";
  const pull = () => {
    state.mode = "pull";
    return new HamSource(state, cwd);
  };
  if (state.mode === "pull")
    return pull();
  const receiver = new HamReceiverSource(state, cwd, transcript, trace);
  if (state.mode === "receiver")
    return receiver;
  const forced = process.env.AGY_MAILBOX_HAM;
  if (forced === "pull" || forced !== "receiver" && await hostSupport() === false)
    return pull();
  try {
    await receiver.register();
  } catch (error) {
    if (!(error instanceof ReceiverError) || error.code !== "unsupported_client" || !await paneIsAgy())
      throw error;
    await hostSupport(false);
    return pull();
  }
  state.mode = "receiver";
  await hostSupport(true);
  return receiver;
}
async function openSource(ev, state, trace) {
  state.backend ??= await chooseBackend();
  if (state.backend === "ham")
    return openHam(ev, state, trace);
  const mailbox = openLocal();
  return new LocalSource(mailbox, registerLocal(mailbox, ev, dataDir(PLUGIN)));
}
function writeStatus(ev, state) {
  const status = JSON.stringify({
    conversationId: ev.conversationId,
    backend: state.backend,
    mode: state.mode,
    terminal: state.terminal,
    unconfirmed: state.claims.length || undefined,
    error: state.error
  });
  const file = path10.join(dataDir(PLUGIN), "status.json");
  try {
    if (fs6.readFileSync(file, "utf8") === status)
      return;
  } catch {}
  fs6.writeFileSync(file, status);
}
async function handleEvent(ev) {
  if (ev.hookEventName !== "SessionStart" && ev.hookEventName !== "PreInvocation" && ev.hookEventName !== "Stop")
    return {};
  if (ev.rootConversationId && ev.rootConversationId !== ev.conversationId)
    return {};
  setHookBudget(BUDGET_MS);
  adoptHerdrEnv();
  const conversation = new ConversationState(PLUGIN, ev.conversationId, initialState);
  const state = conversation.load();
  if (ev.hookEventName === "PreInvocation" && ev.invocationNum > 0 && Date.now() < state.backoffUntil)
    return {};
  const before = JSON.stringify(state);
  const trace = new Trace(dataDir(PLUGIN), ev.conversationId);
  let out = {};
  try {
    const source = await openSource(ev, state, trace);
    if (ev.hookEventName === "SessionStart") {
      pruneState(PLUGIN);
      await source.confirm?.();
    } else if (ev.hookEventName === "PreInvocation")
      out = await preInvocation(ev, state, source, trace);
    else if (ev.hookEventName === "Stop")
      out = await stop(ev, state, source, trace);
    state.error = undefined;
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    state.error = { text: text.slice(0, 400), at: Date.now() };
    const pending = error instanceof ReceiverError && error.code === "native_session_pending";
    state.backoffUntil = Date.now() + (pending ? PENDING_BACKOFF_MS : BACKOFF_MS);
    if (ev.hookEventName === "PreInvocation" && (ev.invocationNum === 0 || state.startClaimMissed))
      state.startClaimMissed = true;
    trace.write("error", { event: ev.hookEventName, text: text.slice(0, 400) });
  }
  if (JSON.stringify(state) !== before)
    conversation.save(state);
  writeStatus(ev, state);
  return out;
}

// src/agy-mailbox/entries/hook.ts
await runHook(PLUGIN, handleEvent);
