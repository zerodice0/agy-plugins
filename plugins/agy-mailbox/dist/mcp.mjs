// src/agy-mailbox/entries/mcp.ts
import { fileURLToPath } from "node:url";

// src/shared/mcp.ts
import readline from "node:readline";
var DEFAULT_PROTOCOL = "2025-06-18";
function serveMcp(opts) {
  const byName = new Map(opts.tools.map((t) => [t.name, t]));
  const inflight = new Map;
  const pending = new Map;
  let nextId = 0;
  let clientCapabilities;
  const send = (msg) => {
    process.stdout.write(JSON.stringify(msg) + `
`);
  };
  const reply = (id, result) => send({ jsonrpc: "2.0", id, result });
  const fail = (id, code, message) => send({ jsonrpc: "2.0", id, error: { code, message } });
  const server = {
    request(method, params, timeoutMs = 5000) {
      const id = `srv-${++nextId}`;
      const { promise, resolve, reject } = Promise.withResolvers();
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`${method}: no response within ${timeoutMs} ms`));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      send({ jsonrpc: "2.0", id, method, ...params ? { params } : {} });
      return promise;
    },
    get clientCapabilities() {
      return clientCapabilities;
    }
  };
  const handle = async (msg) => {
    const { id, method, params = {} } = msg;
    if (method === undefined) {
      const waiter = id === undefined || id === null ? undefined : pending.get(String(id));
      if (!waiter)
        return;
      pending.delete(String(id));
      clearTimeout(waiter.timer);
      if (msg.error)
        waiter.reject(new Error(`${msg.error.code}: ${msg.error.message}`));
      else
        waiter.resolve(msg.result);
      return;
    }
    if (id === undefined || id === null) {
      if (method === "notifications/cancelled") {
        const target = params.requestId;
        if (target !== undefined)
          inflight.get(target)?.abort();
      } else if (method === "notifications/initialized") {
        opts.onInitialized?.(server);
      } else {
        opts.onNotification?.(method, params, server);
      }
      return;
    }
    switch (method) {
      case "initialize":
        clientCapabilities = params.capabilities ?? {};
        return reply(id, {
          protocolVersion: typeof params.protocolVersion === "string" ? params.protocolVersion : DEFAULT_PROTOCOL,
          capabilities: { tools: {} },
          serverInfo: { name: opts.name, version: opts.version },
          ...opts.instructions ? { instructions: opts.instructions } : {}
        });
      case "ping":
        return reply(id, {});
      case "tools/list":
        return reply(id, {
          tools: opts.tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema }))
        });
      case "tools/call": {
        const tool = byName.get(String(params.name));
        if (!tool)
          return fail(id, -32602, `unknown tool: ${String(params.name)}`);
        const ac = new AbortController;
        inflight.set(id, ac);
        try {
          const out = await tool.handler(params.arguments ?? {}, ac.signal);
          const r = typeof out === "string" ? { text: out } : out;
          return reply(id, { content: [{ type: "text", text: r.text }], isError: r.isError === true });
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          return reply(id, { content: [{ type: "text", text: `${tool.name} failed: ${message}` }], isError: true });
        } finally {
          inflight.delete(id);
        }
      }
      default:
        return fail(id, -32601, `method not found: ${method}`);
    }
  };
  const rl = readline.createInterface({ input: process.stdin });
  rl.on("line", (line) => {
    if (!line.trim())
      return;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } });
    }
    handle(msg);
  });
  rl.on("close", () => process.exit(0));
  return server;
}

// src/agy-mailbox/env.ts
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path2 from "node:path";
import { promisify } from "node:util";

// src/agy-mailbox/vendor/pi-mailbox/src/ham.ts
import { spawn } from "node:child_process";
import { access } from "node:fs/promises";
import path from "node:path";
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
    if (!path.isAbsolute(explicit))
      throw new Error("HAM explicit root must be absolute");
    await access(path.join(explicit, "ham", "__init__.py"));
    await access(path.join(explicit, "herdr-plugin.toml"));
    return explicit;
  }
  const result = record(await runJSON("root", process.env.HERDR_BIN_PATH || "herdr", ["plugin", "list", "--json", "--plugin", "herdr.agent-messenger"]));
  const payload = record(result.result);
  const root = record(array(payload.plugins)[0]).plugin_root;
  if (typeof root !== "string" || !path.isAbsolute(root))
    throw new Error("HAM plugin_root unavailable");
  await access(path.join(root, "ham", "__init__.py"));
  await access(path.join(root, "herdr-plugin.toml"));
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
    const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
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
      for (const entry of fs.readFileSync(`/proc/${pid}/environ`, "utf8").split("\x00")) {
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
    return path2.resolve(env.HERDR_AGENT_LEDGER_DIR.replace(/^~(?=\/)/, os.homedir()));
  const home = env.HOME || os.homedir();
  return path2.join(env.XDG_STATE_HOME || path2.join(home, ".local", "state"), "herdr-agent-messenger", "ledger");
}
function expandHome(file) {
  return file.replace(/^~(?=\/)/, os.homedir());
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

// src/agy-mailbox/tools.ts
import fs4 from "node:fs";
import path7 from "node:path";

// src/agy-mailbox/ham-cli.ts
import { execFile as execFile2 } from "node:child_process";
import fs2 from "node:fs";
import path3 from "node:path";
var CLI_TIMEOUT_MS = 5000;
var deadline = Infinity;
function setHookBudget(ms) {
  deadline = Date.now() + ms;
}
var cachedRoot;
async function hamRoot() {
  if (!process.env.HERDR_AGENT_MESSENGER_ROOT && cachedRoot && fs2.existsSync(path3.join(cachedRoot, "ham", "__init__.py")))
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

// src/agy-mailbox/local-agent.ts
import path5 from "node:path";

// src/agy-mailbox/vendor/pi-mailbox/src/local.ts
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import os2 from "node:os";
import path4 from "node:path";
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
    this.host = options.host ?? (os2.hostname().split(".")[0] || "local");
    this.pid = options.pid ?? process.pid;
    this.now = options.now ?? (() => Date.now() / 1000);
    this.alive = options.alive ?? processAlive;
    this.overrides = options.thresholds ?? {};
    for (const directory of ["agents", "messages", "claims", "bell"])
      mkdirSync(path4.join(this.root, directory), { recursive: true, mode: 448 });
  }
  file(kind, id) {
    if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(id))
      fail("invalid_id", "Mailbox identifiers must be simple tokens.");
    return path4.join(this.root, kind, id + ".json");
  }
  list(kind) {
    const directory = path4.join(this.root, kind);
    return readdirSync(directory).filter((name) => name.endsWith(".json")).map((name) => readJson(path4.join(directory, name))).filter((value) => value !== undefined);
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
    return path4.join(this.root, "bell");
  }
  ring(agentId) {
    try {
      writeFileSync(path4.join(this.bellDirectory(), agentId), String(this.now()));
    } catch {}
  }
  thresholds() {
    const configured = readJson(path4.join(this.root, "config.json")) ?? {};
    const merged = { ...LOCAL_THRESHOLDS, ...configured, ...this.overrides };
    for (const key of Object.keys(LOCAL_THRESHOLDS))
      if (typeof merged[key] !== "number" || !Number.isFinite(merged[key]) || merged[key] < 0)
        merged[key] = LOCAL_THRESHOLDS[key];
    return merged;
  }
  locked(fn) {
    const lock = path4.join(this.root, "lock");
    const deadline = Date.now() + 5000;
    for (;; ) {
      try {
        mkdirSync(lock);
        writeFileSync(path4.join(lock, "owner"), JSON.stringify({ pid: this.pid, at: Date.now() }));
        break;
      } catch (error) {
        if (error.code !== "EEXIST")
          throw error;
        const owner = readJson(path4.join(lock, "owner"));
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
    if (typeof session !== "string" || !path4.isAbsolute(session))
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
    return path4.resolve(env.PI_MAILBOX_DIR);
  const agentDir = env.PI_CODING_AGENT_DIR || path4.join(env.HOME || os2.homedir(), ".pi", "agent");
  return path4.join(agentDir, "mailbox");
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

// src/agy-mailbox/local-agent.ts
var openLocal = () => new LocalMailbox({ pid: hostPid() });
function registerLocal(mailbox, ev, dataDirectory) {
  const cwd = ev.cwd || ev.workspacePaths?.[0] || process.cwd();
  const transcript = ev.transcriptPath ? expandHome(ev.transcriptPath) : "";
  const registration = mailbox.register({
    session_ref: path5.isAbsolute(transcript) ? transcript : path5.join(dataDirectory, "sessions", ev.conversationId),
    client: "agy",
    agent_id: ev.conversationId,
    alias: path5.basename(cwd) || "agy",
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

// src/shared/hook.ts
import fs3 from "node:fs";
import os3 from "node:os";
import path6 from "node:path";
var systemStep = (text, source) => ({
  systemMessage: { systemMessage: text, ...source ? { metadata: { source } } : {} }
});
function dataDir(pluginName) {
  const dir = process.env.PLUGIN_DATA || path6.join(os3.homedir(), ".gemini", "antigravity-cli", "plugin_data", pluginName);
  fs3.mkdirSync(dir, { recursive: true });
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
    const dir = path6.join(dataDir(pluginName), "state");
    fs3.mkdirSync(dir, { recursive: true });
    this.file = path6.join(dir, `${conversationId.replace(/[^A-Za-z0-9_-]/g, "_")}.json`);
  }
  load() {
    try {
      return { ...this.initial(), ...JSON.parse(fs3.readFileSync(this.file, "utf8")) };
    } catch {
      return this.initial();
    }
  }
  save(value) {
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs3.writeFileSync(tmp, JSON.stringify(value));
    fs3.renameSync(tmp, this.file);
  }
}
function pruneState(pluginName, maxAgeDays = 14) {
  const dir = path6.join(dataDir(pluginName), "state");
  const cutoff = Date.now() - maxAgeDays * 86400000;
  let names;
  try {
    names = fs3.readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) {
    const file = path6.join(dir, name);
    try {
      if (fs3.statSync(file).mtimeMs < cutoff)
        fs3.rmSync(file, { force: true });
    } catch {}
  }
}
function logError(pluginName, event, err) {
  try {
    const file = path6.join(dataDir(pluginName), "hook-errors.log");
    const text = err instanceof Error ? err.stack ?? err.message : String(err);
    fs3.appendFileSync(file, `${new Date().toISOString()} ${event} ${text}
`);
    if (fs3.statSync(file).size > 256 * 1024) {
      const tail = fs3.readFileSync(file, "utf8").slice(-64 * 1024);
      fs3.writeFileSync(file, tail);
    }
  } catch {}
}
async function runHook(pluginName, handler) {
  let ev;
  let out = {};
  try {
    const raw = fs3.readFileSync(0, "utf8");
    ev = JSON.parse(raw || "{}");
    out = await handler(ev) ?? {};
  } catch (err) {
    logError(pluginName, ev?.hookEventName ?? "?", err);
    out = {};
  }
  process.stdout.write(JSON.stringify(out));
}

// src/agy-mailbox/tools.ts
var PLUGIN = "agy-mailbox";
var text = (value) => typeof value === "string" ? value : JSON.stringify(value);
var str = (args, key) => typeof args[key] === "string" && args[key] ? args[key] : undefined;
var required = (args, key) => {
  const value = str(args, key);
  if (value === undefined)
    throw new Error(`${key} is required.`);
  return value;
};
var object = (properties, need = []) => ({ type: "object", properties, required: need });
var STRING = { type: "string" };
function row(message) {
  return {
    message_id: message.message_id,
    thread_id: message.thread_id,
    from: message.sender_label,
    kind: message.kind,
    urgency: message.urgency,
    reply_to: message.reply_to,
    state: message.state,
    subject: message.subject,
    body: message.body
  };
}
function localTools(context) {
  let mailbox;
  const open = () => mailbox ??= openLocal();
  const self = async () => currentAgent(open(), await context.project()).agent_id;
  return {
    async mailbox_send(args) {
      const message = open().send({ kind: "agent", agent_id: await self() }, required(args, "to"), {
        body: required(args, "body"),
        kind: args.kind === "fyi" ? "fyi" : "action",
        reply_to: str(args, "reply_to") ?? null,
        subject: str(args, "subject")
      });
      return { message_id: message.message_id, thread_id: message.thread_id, to: message.recipient_label, state: message.state };
    },
    async mailbox_list(args) {
      const me = await self(), wanted = str(args, "message_id");
      const messages = wanted ? [open().findMessage(wanted)].filter((message) => message.recipient === me) : open().read(me, { all: args.all === true });
      return messages.map(row);
    },
    async mailbox_handle(args) {
      const ids = array(args.message_ids).map(String);
      return open().handle(await self(), ids).map((message) => ({ message_id: message.message_id, state: message.state }));
    },
    async mailbox_agents() {
      return open().agents().map((agent) => ({ alias: agent.alias, agent_id: agent.agent_id, live: agent.live, cwd: agent.cwd }));
    },
    async mailbox_amend(args) {
      return open().urgent({ kind: "agent", agent_id: await self() }, required(args, "message_id"), "amend", required(args, "body"));
    },
    async mailbox_cancel(args) {
      return open().urgent({ kind: "agent", agent_id: await self() }, required(args, "message_id"), "cancel", str(args, "reason"));
    }
  };
}
function hamTools(context) {
  const cli = async (...args) => hamCli(await context.project(), args);
  return {
    async mailbox_send(args) {
      const kind = args.kind === "fyi" ? "fyi" : "action";
      const reply = str(args, "reply_to"), subject = str(args, "subject");
      return cli("mail", "send", "--to", required(args, "to"), "--kind", kind, ...reply ? ["--reply-to", reply] : [], ...subject ? ["--subject", subject] : [], "--body", required(args, "body"));
    },
    async mailbox_list(args) {
      const id = str(args, "message_id");
      const reply = await cli("inbox", "read", "--verbose", ...id ? ["--message", id] : args.all === true ? ["--all"] : []);
      const terminal = String(reply.terminal_id ?? "");
      return array(reply.messages).map((item) => {
        const mail = mailRecord(record(item), terminal);
        return {
          message_id: mail.message_id,
          thread_id: mail.thread_id,
          from: mail.sender,
          kind: mail.kind,
          urgency: mail.urgency,
          reply_to: mail.reply_to,
          state: mail.state,
          subject: mail.subject,
          body: mail.body
        };
      });
    },
    async mailbox_handle(args) {
      const ids = array(args.message_ids).map(String);
      const reply = await cli("inbox", "handle", ...ids.flatMap((id) => ["--message", id]));
      return array(reply.receipts ?? []).map((receipt) => ({ message_id: record(receipt).message_id, state: record(receipt).state }));
    },
    async mailbox_agents() {
      return cli("list", "--host", "local");
    },
    async mailbox_amend(args) {
      return cli("mail", "amend", "--message", required(args, "message_id"), "--body", required(args, "body"));
    },
    async mailbox_cancel(args) {
      const reason = str(args, "reason");
      return cli("mail", "cancel", "--message", required(args, "message_id"), ...reason ? ["--body", reason] : []);
    }
  };
}
function mailboxTools(context) {
  let impl;
  const backend = () => impl ??= chooseBackend().then((name) => ({ backend: name, run: name === "ham" ? hamTools(context) : localTools(context) }));
  const define = (name, description, schema) => ({
    name,
    description,
    inputSchema: schema,
    async handler(args) {
      return text(await (await backend()).run[name](args));
    }
  });
  return [
    define("mailbox_send", "Queue mail for another agent session (local mailbox: a session on this host; HAM: a HAM address such as local/blue-owl or main). " + "It is processed when that session is idle. Use reply_to with a received message ID to reply in its thread; kind action asks for work, fyi informs.", object({
      to: { ...STRING, description: "Recipient alias or session ID (see mailbox_agents); with HAM a HAM address." },
      body: STRING,
      kind: { type: "string", enum: ["action", "fyi"] },
      reply_to: STRING,
      subject: { ...STRING, maxLength: 256 }
    }, ["to", "body"])),
    define("mailbox_list", "View your mailbox without acknowledging anything (default: queued/delivering/delivered).", object({ message_id: STRING, all: { type: "boolean" } })),
    define("mailbox_handle", "Mark received messages handled once their work is done (a reply with reply_to already does this).", object({ message_ids: { type: "array", items: STRING, minItems: 1 } }, ["message_ids"])),
    define("mailbox_agents", "List agent sessions that can receive mail (local mailbox: ● live sessions on this host; HAM: its agent list).", object({})),
    define("mailbox_amend", "Urgently supplement mail YOU sent earlier; the recipient gets it injected into that work. Only for real corrections.", object({ message_id: STRING, body: STRING }, ["message_id", "body"])),
    define("mailbox_cancel", "Cancel mail YOU sent earlier. Still queued: withdrawn. Otherwise the recipient stops that work and reports back.", object({ message_id: STRING, reason: STRING }, ["message_id"])),
    {
      name: "mailbox_why",
      description: "Why mail is or is not being delivered to this session: backend, identity, what is waiting, and the last hook error. View only.",
      inputSchema: object({}),
      async handler() {
        const { backend: name } = await backend();
        const out = { backend: name, ...lastHookStatus() };
        try {
          const mail = await (await backend()).run.mailbox_list({});
          out.waiting = mail.filter((item) => item.state === "queued").length;
        } catch (error) {
          out.inbox_error = error instanceof Error ? error.message : String(error);
        }
        return text(out);
      }
    }
  ];
}
function lastHookStatus() {
  try {
    const { backend: _backend, ...rest } = JSON.parse(fs4.readFileSync(path7.join(dataDir(PLUGIN), "status.json"), "utf8"));
    return { hook: rest };
  } catch {
    return { hook: "no hook has run yet" };
  }
}

// src/agy-mailbox/entries/mcp.ts
adoptHerdrEnv();
var server;
var root;
var project = () => root ??= (async () => {
  try {
    if (!server?.clientCapabilities?.roots)
      return process.cwd();
    const reply = await server.request("roots/list");
    const uri = reply.roots?.find((item) => item.uri?.startsWith("file://"))?.uri;
    return uri ? fileURLToPath(uri) : process.cwd();
  } catch {
    return process.cwd();
  }
})();
server = serveMcp({
  name: "agy-mailbox",
  version: "0.1.0",
  instructions: "Mailbox tools for mail between agent sessions. Incoming mail is injected into the conversation by the plugin's hooks; use mailbox_list to read a message in full and mailbox_handle when its work is done.",
  tools: mailboxTools({ project })
});
