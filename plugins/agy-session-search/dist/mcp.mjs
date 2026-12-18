// src/agy-session-search/entries/mcp.ts
import * as path11 from "node:path";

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

// src/shared/hook.ts
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
function dataDir(pluginName) {
  const dir = process.env.PLUGIN_DATA || path.join(os.homedir(), ".gemini", "antigravity-cli", "plugin_data", pluginName);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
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

// src/agy-session-search/config.ts
import * as fs4 from "node:fs";
import * as os3 from "node:os";
import * as path5 from "node:path";

// src/shared/pi-shim.ts
import os2 from "node:os";
import path2 from "node:path";
function getAgentDir() {
  const env = process.env.PI_CODING_AGENT_DIR;
  if (env)
    return env.startsWith("~") ? path2.join(os2.homedir(), env.slice(1)) : path2.resolve(env);
  return path2.join(os2.homedir(), ".pi", "agent");
}

// src/agy-session-search/vendor/pi-session-search/store.ts
import { randomUUID as randomUUID2 } from "node:crypto";
import * as fs3 from "node:fs";
import { endianness } from "node:os";
import * as path4 from "node:path";

// src/agy-session-search/vendor/pi-session-search/lexical.ts
var HANGUL = "\\u3131-\\u318e\\uac00-\\ud7a3";
var WORD = /[\p{L}\p{N}_]+(?:[.\-/:@#\\][\p{L}\p{N}_]+)*/gu;
var PUNCT = /[.\-/:@#\\]/;
var RUN = new RegExp(`[${HANGUL}]+|[^${HANGUL}]+`, "gu");
var IS_HANGUL = new RegExp(`^[${HANGUL}]`, "u");
var MAX_TOKEN = 80;
function tokenize(text) {
  const out = [];
  const push = (t) => {
    if (t.length > 0 && t.length <= MAX_TOKEN)
      out.push(t);
  };
  for (const m of text.normalize("NFKC").toLowerCase().matchAll(WORD)) {
    const word = m[0];
    const parts = word.split(PUNCT);
    if (parts.length > 1)
      push(word);
    for (const part of parts) {
      for (const run of part.match(RUN) ?? []) {
        if (IS_HANGUL.test(run)) {
          if (run.length === 1)
            push(run);
          for (let i = 0;i + 2 <= run.length; i++)
            push(run.slice(i, i + 2));
          continue;
        }
        if (run.includes("_")) {
          push(run);
          for (const piece of run.split("_"))
            if (piece.length > 1 || /\d/.test(piece))
              push(piece);
        } else if (run.length > 1 || /\d/.test(run))
          push(run);
      }
    }
  }
  return out;
}
function isIdentifierLike(token) {
  if (token.length < 3 || IS_HANGUL.test(token))
    return false;
  if (/[./:\-@#\\_]/.test(token) && /[\p{L}\p{N}]/u.test(token))
    return true;
  if (/\d/.test(token))
    return true;
  return false;
}
var isHexPrefix = (t) => /^[0-9a-f]{7,64}$/.test(t) && /\d/.test(t) && /[a-f]/.test(t);

// src/agy-session-search/vendor/pi-session-search/session-roots.ts
import { createHash, randomUUID } from "node:crypto";
import * as fs2 from "node:fs";
import * as path3 from "node:path";
var ARTIFACTS_DIR = "subagent-artifacts";
function relativeParts(root, entry) {
  const relative2 = path3.relative(root, entry);
  if (!relative2)
    return [];
  const parts = relative2.split(path3.sep);
  return path3.isAbsolute(relative2) || parts[0] === ".." ? undefined : parts;
}
function isTeamSessionPath(agentDir, entry) {
  const parts = relativeParts(path3.join(agentDir, "teams"), entry);
  return !!parts && parts[0] !== ARTIFACTS_DIR && parts[1] === "sessions";
}
function dirents(dir) {
  try {
    return fs2.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}
var inbox = (dir) => path3.join(dir, "session-roots.pending");
var isRequest = (entry) => entry.isFile() && /^[a-f0-9]{64}\.root$/.test(entry.name);
function* sessionRootRequests(dir) {
  const pending = inbox(dir);
  for (const entry of dirents(pending)) {
    if (!isRequest(entry))
      continue;
    const file = path3.join(pending, entry.name);
    try {
      const { size, mtimeMs } = fs2.statSync(file);
      yield { file, size, mtimeMs };
    } catch {}
  }
}
var requestName = (root) => `${createHash("sha256").update(root).digest("hex")}.root`;
function importSessionRoots(dir, requests) {
  const entries = [];
  const remove = (state) => {
    try {
      fs2.rmSync(state.file, { force: true });
    } catch {
      requests.markFailed(state);
      return;
    }
    requests.clearFailed(state);
  };
  for (const state of sessionRootRequests(dir)) {
    if (requests.failed(state))
      continue;
    let root;
    try {
      root = fs2.readFileSync(state.file, "utf8");
    } catch {}
    if (root !== undefined && path3.isAbsolute(root) && requestName(root) === path3.basename(state.file))
      entries.push({ state, root });
    else
      remove(state);
  }
  if (!entries.length)
    return;
  requests.remember(entries.map(({ root }) => root));
  for (const { state } of entries)
    remove(state);
}

// src/agy-session-search/vendor/pi-session-search/store.ts
var STORE_VERSION = 3;
var RETAIN_PASSES = 500;
var PASS_SCHEMA = `CREATE TABLE IF NOT EXISTS index_passes (
	id INTEGER PRIMARY KEY,
	started_at_ms INTEGER NOT NULL,
	duration_ms REAL NOT NULL,
	files_processed INTEGER NOT NULL,
	chunks_added INTEGER NOT NULL,
	vectors_added INTEGER NOT NULL,
	end_reason TEXT NOT NULL,
	max_loop_delay_ms REAL NOT NULL,
	rss_start_bytes INTEGER NOT NULL,
	rss_end_bytes INTEGER NOT NULL,
	rss_peak_bytes INTEGER NOT NULL,
	child_max_loop_delay_ms REAL,
	child_rss_start_bytes INTEGER,
	child_rss_end_bytes INTEGER,
	child_rss_peak_bytes INTEGER,
	db_bytes INTEGER NOT NULL
)`;
var SESSION_ROOTS_SCHEMA = "CREATE TABLE session_roots (dir TEXT PRIMARY KEY) WITHOUT ROWID";
var FAILURE_SCHEMA = `CREATE TABLE IF NOT EXISTS index_failures (
	kind TEXT NOT NULL, file TEXT NOT NULL, size INTEGER NOT NULL, mtime_ms REAL NOT NULL, failed_at_ms REAL NOT NULL,
	PRIMARY KEY (kind, file)
) WITHOUT ROWID`;
var FAILURE_RETRY_MS = 60 * 60 * 1000;
var MATCH_FAILURE = "SELECT 1 FROM index_failures WHERE kind = ? AND file = ? AND size = ? AND mtime_ms = ? AND failed_at_ms > ?";
var failuresLackClock = (db) => {
  const columns = db.prepare("PRAGMA table_info(index_failures)").all().map((row) => row.name);
  return columns.length > 0 && !columns.includes("failed_at_ms");
};
var BUSY_TIMEOUT_MS = 5000;
var SEARCH_IDLE_MS = 2 * 60 * 1000;
var VECTOR_BLOCK_BYTES = 4 * 1024 * 1024;
var YIELD_AFTER_MS = 20;
var LITTLE_ENDIAN = endianness() === "LE";
var DB_FILE = "index.sqlite";
var LEGACY_FILES = ["chunks.jsonl", "vectors.bin", "meta.json", "state.json"];
var indexDir = (agentDir) => path4.join(agentDir, "cache", "session-search");
var databaseFile = (dir) => path4.join(dir, DB_FILE);
var writerLockFile = (dir) => path4.join(dir, "writer.lock");
var CHUNK_COLUMNS = "id, file, entry, ts, cwd, kind, part, parts, head, text";
var SCHEMA = `
	CREATE TABLE metadata (
		singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
		identity TEXT NOT NULL,
		epoch INTEGER NOT NULL DEFAULT 0,
		model TEXT,
		dim INTEGER,
		doc_format TEXT
	);
	CREATE TABLE files (file TEXT PRIMARY KEY, size INTEGER NOT NULL, mtime_ms REAL NOT NULL) WITHOUT ROWID;
	${SESSION_ROOTS_SCHEMA};
	${PASS_SCHEMA};
	${FAILURE_SCHEMA};
	CREATE TABLE chunks (
		seq INTEGER PRIMARY KEY,
		id TEXT NOT NULL UNIQUE,
		file TEXT NOT NULL,
		entry TEXT NOT NULL,
		ts TEXT NOT NULL,
		cwd TEXT NOT NULL,
		kind TEXT NOT NULL,
		part INTEGER NOT NULL,
		parts INTEGER NOT NULL,
		head TEXT NOT NULL,
		text TEXT NOT NULL,
		time_ms INTEGER NOT NULL,
		embeddable INTEGER NOT NULL
	);
	CREATE INDEX chunks_to_embed ON chunks(time_ms DESC, seq DESC) WHERE embeddable = 1;
	CREATE VIRTUAL TABLE chunks_fts USING fts5(terms, content = '');
	CREATE TABLE vectors (
		row INTEGER PRIMARY KEY,
		seq INTEGER NOT NULL UNIQUE REFERENCES chunks(seq),
		vector BLOB NOT NULL
	);
	PRAGMA user_version = ${STORE_VERSION};
`;
var Database;
function connect(file, readOnly) {
  if (!Database) {
    const emitWarning = process.emitWarning;
    process.emitWarning = (...args) => {
      const [warning, type] = args;
      if (warning === "SQLite is an experimental feature and might change at any time" && (type === "ExperimentalWarning" || type && typeof type === "object" && ("type" in type) && type.type === "ExperimentalWarning"))
        return;
      Reflect.apply(emitWarning, process, args);
    };
    try {
      Database = process.getBuiltinModule("node:sqlite").DatabaseSync;
    } finally {
      process.emitWarning = emitWarning;
    }
  }
  const db = new Database(file, { readOnly });
  try {
    db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
    return db;
  } catch (err) {
    db.close();
    throw err;
  }
}
var schemaVersion = (db) => Number(db.prepare("PRAGMA user_version").get()?.user_version);
function transaction(db, work) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = work();
    db.exec("COMMIT");
    return result;
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {}
    throw err;
  }
}
function endRead(db) {
  try {
    db.exec("ROLLBACK");
  } finally {
    db.close();
  }
}
function vectorMeta(db) {
  const m = db.prepare("SELECT identity, epoch, model, dim, doc_format FROM metadata WHERE singleton = 1").get();
  return {
    identity: m.identity,
    epoch: m.epoch,
    info: m.model === null ? undefined : { model: m.model, dim: m.dim, docFormat: m.doc_format }
  };
}
var ftsToken = (token) => `t${Buffer.from(token).toString("hex")}`;
function openForWrite(dir) {
  fs3.mkdirSync(dir, { recursive: true });
  for (const file of LEGACY_FILES)
    fs3.rmSync(path4.join(dir, file), { force: true });
  const file = databaseFile(dir);
  try {
    fs3.closeSync(fs3.openSync(file, "wx", 384));
  } catch (err) {
    if (err.code !== "EEXIST")
      throw err;
  }
  const db = connect(file, false);
  try {
    if (db.prepare("PRAGMA journal_mode = WAL").get()?.journal_mode !== "wal") {
      throw new Error("Session-search SQLite index requires WAL mode");
    }
    const version = schemaVersion(db);
    if (version === 0) {
      transaction(db, () => {
        db.exec(SCHEMA);
        db.prepare("INSERT INTO metadata(singleton, identity) VALUES (1, ?)").run(randomUUID2());
      });
    } else if (version === 1 || version === 2) {
      transaction(db, () => {
        if (version === 1)
          db.exec("DELETE FROM files");
        db.exec(SESSION_ROOTS_SCHEMA);
        db.exec(`${PASS_SCHEMA}; PRAGMA user_version = ${STORE_VERSION}`);
      });
    } else if (version !== STORE_VERSION) {
      throw new Error(`Unsupported session-search SQLite schema version: ${version}`);
    }
    return new StoreWriter(db, dir);
  } catch (err) {
    db.close();
    throw err;
  }
}
function withIndexState(dir, check) {
  const file = databaseFile(dir);
  if (!fs3.existsSync(file))
    return check();
  const db = connect(file, true);
  try {
    const version = schemaVersion(db);
    if (version === 0 || version === 1)
      return check();
    if (version > STORE_VERSION)
      throw new Error(`Unsupported session-search SQLite schema version: ${version}`);
    const fileState = db.prepare("SELECT 1 FROM files WHERE file = ? AND size = ? AND mtime_ms = ?");
    const failures = db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'index_failures'").get() && !failuresLackClock(db) ? db.prepare(MATCH_FAILURE) : undefined;
    return check({
      failed: (kind, { file, size, mtimeMs }) => !!failures?.get(kind, file, size, mtimeMs, Date.now() - FAILURE_RETRY_MS),
      roots: version >= 3 ? db.prepare("SELECT dir FROM session_roots").all().map((row) => row.dir) : [],
      indexed: (file, size, mtimeMs) => !!fileState.get(file, size, mtimeMs),
      hasPendingVectors: () => !!db.prepare(`SELECT 1 FROM chunks WHERE embeddable = 1
				AND NOT EXISTS (SELECT 1 FROM vectors WHERE vectors.seq = chunks.seq) LIMIT 1`).get(),
      modelInfo: () => vectorMeta(db).info
    });
  } finally {
    db.close();
  }
}

class StoreWriter {
  db;
  dir;
  fileState;
  matchFailure;
  putFailure;
  deleteFailure;
  putFileState;
  putChunk;
  markEmbeddable;
  putFTS;
  missingVectors;
  getChunk;
  putVector;
  closed = false;
  constructor(db, dir) {
    this.db = db;
    this.dir = dir;
    if (failuresLackClock(db))
      db.exec("DROP TABLE index_failures");
    db.exec(FAILURE_SCHEMA);
    this.matchFailure = db.prepare(MATCH_FAILURE);
    this.putFailure = db.prepare(`INSERT INTO index_failures VALUES (?, ?, ?, ?, ?)
			ON CONFLICT(kind, file) DO UPDATE SET size = excluded.size, mtime_ms = excluded.mtime_ms, failed_at_ms = excluded.failed_at_ms`);
    this.deleteFailure = db.prepare("DELETE FROM index_failures WHERE kind = ? AND file = ?");
    this.fileState = db.prepare("SELECT 1 FROM files WHERE file = ? AND size = ? AND mtime_ms = ?");
    this.putFileState = db.prepare(`INSERT INTO files VALUES (?, ?, ?) ON CONFLICT(file) DO UPDATE SET size = excluded.size, mtime_ms = excluded.mtime_ms`);
    this.putChunk = db.prepare(`INSERT INTO chunks (${CHUNK_COLUMNS}, time_ms, embeddable) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING RETURNING seq`);
    this.markEmbeddable = db.prepare("UPDATE chunks SET embeddable = 1 WHERE id = ? AND embeddable = 0");
    this.putFTS = db.prepare("INSERT INTO chunks_fts(rowid, terms) VALUES (?, ?)");
    this.missingVectors = db.prepare(`
			SELECT seq FROM chunks
			WHERE embeddable = 1 AND NOT EXISTS (SELECT 1 FROM vectors WHERE vectors.seq = chunks.seq)
			ORDER BY time_ms DESC, seq DESC LIMIT ?
		`);
    this.getChunk = db.prepare(`SELECT ${CHUNK_COLUMNS} FROM chunks WHERE seq = ?`);
    this.putVector = db.prepare(`
			INSERT INTO vectors(seq, vector)
			SELECT seq, ? FROM chunks WHERE seq = ? AND embeddable = 1
			ON CONFLICT(seq) DO NOTHING
		`);
  }
  indexed(file, size, mtimeMs) {
    return !!this.fileState.get(file, size, mtimeMs);
  }
  failed(kind, { file, size, mtimeMs }) {
    return !!this.matchFailure.get(kind, file, size, mtimeMs, Date.now() - FAILURE_RETRY_MS);
  }
  markFailed(kind, { file, size, mtimeMs }) {
    this.putFailure.run(kind, file, size, mtimeMs, Date.now());
  }
  additionalSessionRoots() {
    importSessionRoots(this.dir, {
      failed: (state) => this.failed("root", state),
      markFailed: (state) => this.markFailed("root", state),
      clearFailed: ({ file }) => {
        this.deleteFailure.run("root", file);
      },
      remember: (roots) => {
        const put = this.db.prepare("INSERT OR IGNORE INTO session_roots (dir) VALUES (?)");
        transaction(this.db, () => {
          for (const dir of roots)
            put.run(dir);
        });
      }
    });
    return this.db.prepare("SELECT dir FROM session_roots ORDER BY dir").all().map((row) => row.dir);
  }
  async saveSession(file, size, mtimeMs, records, opts = {}) {
    let added = 0;
    let i = 0;
    while (!opts.stop?.()) {
      const until = performance.now() + YIELD_AFTER_MS;
      transaction(this.db, () => {
        while (i < records.length) {
          const r = records[i++];
          const embeddable = r.kind !== "turn" || r.hasDialogue;
          const row = this.putChunk.get(r.id, r.file, r.entry, r.ts, r.cwd, r.kind, r.part, r.parts, r.head, r.text, Date.parse(r.ts) || 0, Number(embeddable));
          if (row) {
            this.putFTS.run(row.seq, tokenize(r.text).map(ftsToken).join(" "));
            added++;
          } else if (embeddable) {
            this.markEmbeddable.run(r.id);
          }
          if (performance.now() >= until)
            break;
        }
        if (i === records.length) {
          this.putFileState.run(file, size, mtimeMs);
          this.deleteFailure.run("session", file);
        }
      });
      if (i === records.length)
        return { added, complete: true };
      await (opts.pause ?? tick)();
    }
    return { added, complete: false };
  }
  pending(limit) {
    return this.missingVectors.all(limit).map((row) => row.seq);
  }
  readRecord(seq) {
    return this.getChunk.get(seq);
  }
  get modelInfo() {
    return vectorMeta(this.db).info;
  }
  saveVectors(info, rows) {
    return transaction(this.db, () => {
      const old = this.modelInfo;
      const changed = old?.model !== info.model || old?.dim !== info.dim || old?.docFormat !== info.docFormat;
      let reset = false;
      if (changed) {
        reset = Number(this.db.prepare("DELETE FROM vectors").run().changes) > 0;
        this.db.prepare("UPDATE metadata SET epoch = epoch + 1, model = ?, dim = ?, doc_format = ? WHERE singleton = 1").run(info.model, info.dim, info.docFormat);
      }
      let added = 0;
      for (const { seq, vector } of rows) {
        if (vector.length !== info.dim)
          continue;
        const bytes = Buffer.allocUnsafe(info.dim * 4);
        const scale = normalization(vector);
        for (let j = 0;j < info.dim; j++)
          bytes.writeFloatLE(vector[j] * scale, j * 4);
        added += Number(this.putVector.run(bytes, seq).changes);
      }
      return { added, reset };
    });
  }
  recordPass(m) {
    transaction(this.db, () => {
      this.db.exec(PASS_SCHEMA);
      this.db.prepare(`INSERT INTO index_passes (
				started_at_ms, duration_ms, files_processed, chunks_added, vectors_added, end_reason,
				max_loop_delay_ms, rss_start_bytes, rss_end_bytes, rss_peak_bytes,
				child_max_loop_delay_ms, child_rss_start_bytes, child_rss_end_bytes, child_rss_peak_bytes, db_bytes
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`).run(m.startedAtMs, m.durationMs, m.filesProcessed, m.chunksAdded, m.vectorsAdded, m.endReason, m.maxLoopDelayMs, m.rssStartBytes, m.rssEndBytes, m.rssPeakBytes, m.child?.maxLoopDelayMs ?? null, m.child?.rssStartBytes ?? null, m.child?.rssEndBytes ?? null, m.child?.rssPeakBytes ?? null);
      this.db.prepare(`DELETE FROM index_passes WHERE id <= (
				SELECT id FROM index_passes ORDER BY id DESC LIMIT 1 OFFSET ?
			)`).run(RETAIN_PASSES);
      this.db.exec(`UPDATE index_passes SET db_bytes =
				(SELECT page_count FROM pragma_page_count) * (SELECT page_size FROM pragma_page_size)
				WHERE id = last_insert_rowid()`);
    });
  }
  close() {
    if (this.closed)
      return;
    this.closed = true;
    try {
      this.db.exec("PRAGMA wal_checkpoint(PASSIVE); PRAGMA busy_timeout = 0; PRAGMA wal_checkpoint(TRUNCATE)");
    } finally {
      this.db.close();
    }
  }
}
var vectorBlockRows = (dim) => Math.max(1, Math.floor(VECTOR_BLOCK_BYTES / (dim * Float32Array.BYTES_PER_ELEMENT)));
var releasableBuffer = (bytes) => new ArrayBuffer(bytes, { maxByteLength: bytes });
var tick = () => new Promise((resolve) => setImmediate(resolve));
var normalization = (vector) => {
  let sum = 0;
  for (const v of vector)
    sum += v * v;
  return sum > 0 ? 1 / Math.sqrt(sum) : 1;
};

class StoreReader {
  db;
  store;
  closed = false;
  meta;
  chunks;
  embeddable;
  vectors;
  constructor(store, db) {
    this.db = db;
    this.store = store;
  }
  get chunkCount() {
    return this.db ? this.chunks ??= Number(this.db.prepare("SELECT count(*) AS n FROM chunks").get().n) : 0;
  }
  get embeddableCount() {
    return this.db ? this.embeddable ??= Number(this.db.prepare("SELECT count(*) AS n FROM chunks WHERE embeddable = 1").get().n) : 0;
  }
  get vectorCount() {
    return this.db ? this.vectors ??= Number(this.db.prepare("SELECT count(*) AS n FROM vectors").get().n) : 0;
  }
  get modelInfo() {
    if (this.db)
      this.meta ??= vectorMeta(this.db);
    return this.meta?.info;
  }
  readRecords(seqs) {
    const out = new Map;
    if (!this.db || !seqs.length)
      return out;
    const get = this.db.prepare(`SELECT ${CHUNK_COLUMNS} FROM chunks WHERE seq = ?`);
    for (const seq of seqs) {
      const row = get.get(seq);
      if (row)
        out.set(seq, row);
    }
    return out;
  }
  lexical(queryTokens, k) {
    if (!this.db || !queryTokens.length || k <= 0)
      return [];
    const match = [...new Set(queryTokens)].map((t) => `"${ftsToken(t)}"${isHexPrefix(t) ? "*" : ""}`).join(" OR ");
    return this.db.prepare("SELECT rowid AS doc, -bm25(chunks_fts) AS score FROM chunks_fts WHERE chunks_fts MATCH ? ORDER BY score DESC, doc LIMIT ?").all(match, k);
  }
  async semantic(query, k, onVectorLoad) {
    const dim = this.modelInfo?.dim;
    if (!this.db || !dim || query.length !== dim || k <= 0)
      return [];
    const count = this.vectorCount;
    if (!count)
      return [];
    const matrix = await this.store.matrix(this.db, this.meta, dim, count, onVectorLoad);
    const scale = normalization(query);
    const q = query.map((v) => v * scale);
    const top = [];
    let floor = -Infinity;
    let remaining = count;
    let since = Date.now();
    const scratch = this.store.scratchFor(Math.min(count, vectorBlockRows(dim)) * dim);
    for (const { rows, seqs } of matrix.blocks) {
      const take = Math.min(seqs.length, remaining);
      scratch.set(take === seqs.length ? rows : rows.subarray(0, take * dim));
      for (let row = 0;row < take; row++) {
        let dot = 0;
        const base = row * dim;
        for (let j = 0;j < dim; j++)
          dot += q[j] * scratch[base + j];
        const doc = seqs[row];
        if (top.length < k || dot > floor || dot === floor && doc < top[k - 1].doc) {
          top.push({ doc, score: dot });
          top.sort((a, b) => b.score - a.score || a.doc - b.doc);
          if (top.length > k)
            top.pop();
          floor = top.length === k ? top[k - 1].score : -Infinity;
        }
      }
      remaining -= seqs.length;
      if (remaining <= 0)
        break;
      if (Date.now() - since >= YIELD_AFTER_MS) {
        await tick();
        since = Date.now();
      }
    }
    return top;
  }
  close() {
    if (this.closed)
      return;
    this.closed = true;
    try {
      if (this.db)
        endRead(this.db);
    } finally {
      this.db = undefined;
      this.store.readerClosed();
    }
  }
}

class Store {
  dir;
  cached;
  scratch;
  idle;
  readers = 0;
  loading = Promise.resolve();
  constructor(dir) {
    this.dir = dir;
  }
  read() {
    const file = databaseFile(this.dir);
    let db;
    if (fs3.existsSync(file)) {
      db = connect(file, true);
      let begun = false;
      let version;
      try {
        db.exec("BEGIN");
        begun = true;
        version = schemaVersion(db);
      } catch (err) {
        if (begun)
          endRead(db);
        else
          db.close();
        throw err;
      }
      if (version < 1 || version > STORE_VERSION) {
        endRead(db);
        db = undefined;
      }
    }
    clearTimeout(this.idle);
    this.idle = undefined;
    this.readers++;
    return new StoreReader(this, db);
  }
  readerClosed() {
    const cached = this.cached;
    if (--this.readers > 0 || !cached)
      return;
    this.idle = setTimeout(() => {
      for (const { rows, seqs } of cached.blocks) {
        rows.buffer.resize(0);
        seqs.buffer.resize(0);
      }
      this.cached = undefined;
      this.scratch = undefined;
      this.idle = undefined;
    }, SEARCH_IDLE_MS);
    this.idle.unref?.();
  }
  scratchFor(size) {
    if (!this.scratch || this.scratch.length < size)
      this.scratch = new Float32Array(size);
    return this.scratch;
  }
  matrix(db, meta, dim, count, onVectorLoad) {
    const next = this.loading.then(() => this.loadMatrix(db, meta, dim, count, onVectorLoad));
    this.loading = next.then(() => {}, () => {});
    return next;
  }
  async loadMatrix(db, meta, dim, count, onVectorLoad) {
    const cached = this.cached;
    const same = cached?.identity === meta.identity && cached.epoch === meta.epoch;
    if (same && cached.count >= count)
      return cached;
    const started = performance.now();
    const matrix = {
      identity: meta.identity,
      epoch: meta.epoch,
      lastRow: same ? cached.lastRow : 0,
      count: same ? cached.count : 0,
      blocks: same ? [...cached.blocks] : []
    };
    const select = db.prepare("SELECT row, seq, vector FROM vectors WHERE row > ? ORDER BY row LIMIT ?");
    const blockRows = vectorBlockRows(dim);
    let since = Date.now();
    while (matrix.count < count) {
      const n = Math.min(count - matrix.count, blockRows);
      const rows = new Float32Array(releasableBuffer(n * dim * Float32Array.BYTES_PER_ELEMENT), 0, n * dim);
      const seqs = new Float64Array(releasableBuffer(n * Float64Array.BYTES_PER_ELEMENT), 0, n);
      let i = 0;
      for (const row of select.iterate(matrix.lastRow, n)) {
        const bytes = row.vector;
        if (LITTLE_ENDIAN && bytes.byteOffset % 4 === 0) {
          rows.set(new Float32Array(bytes.buffer, bytes.byteOffset, dim), i * dim);
        } else {
          const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
          for (let j = 0;j < dim; j++)
            rows[i * dim + j] = view.getFloat32(j * 4, true);
        }
        matrix.lastRow = row.row;
        seqs[i++] = row.seq;
      }
      if (i !== n)
        throw new Error("Session-search vector count changed within a read snapshot");
      matrix.count += n;
      matrix.blocks.push({ rows, seqs });
      if (Date.now() - since >= YIELD_AFTER_MS) {
        await tick();
        since = Date.now();
      }
    }
    this.cached = matrix;
    onVectorLoad?.(performance.now() - started);
    return matrix;
  }
}
var stores = new Map;
function storeFor(dir) {
  let store = stores.get(dir);
  if (!store)
    stores.set(dir, store = new Store(dir));
  return store;
}

// src/agy-session-search/config.ts
var PLUGIN_NAME = "agy-session-search";
var expand = (p) => p === "~" || p.startsWith("~/") ? path5.join(os3.homedir(), p.slice(1)) : path5.resolve(p);
function agyHome() {
  const env = process.env.AGY_SESSION_SEARCH_AGY_DIR;
  return env ? expand(env) : path5.join(os3.homedir(), ".gemini", "antigravity-cli");
}
function resolvePaths(data = dataDir(PLUGIN_NAME), agy = agyHome()) {
  return {
    data,
    index: path5.join(data, "index"),
    hookRecords: path5.join(data, "conversations"),
    agy,
    brain: path5.join(agy, "brain"),
    summariesDb: path5.join(agy, "conversation_summaries.db")
  };
}
function loadConfig(data) {
  const config = { includePi: false, piAgentDir: getAgentDir() };
  const file = path5.join(data, "config.json");
  let text;
  try {
    text = fs4.readFileSync(file, "utf8");
  } catch (e) {
    if (e.code === "ENOENT")
      return config;
    return { ...config, invalid: `${file} could not be read: ${e.message}` };
  }
  try {
    const raw = JSON.parse(text);
    if (!raw || typeof raw !== "object" || Array.isArray(raw))
      return { ...config, invalid: `${file} is not a JSON object` };
    if (raw.includePi !== undefined) {
      if (typeof raw.includePi !== "boolean")
        return { ...config, invalid: "includePi must be true or false" };
      config.includePi = raw.includePi;
    }
    if (raw.piAgentDir !== undefined) {
      if (typeof raw.piAgentDir !== "string" || !raw.piAgentDir.trim())
        return { ...config, invalid: "piAgentDir must be a path" };
      config.piAgentDir = expand(raw.piAgentDir.trim());
    }
    return config;
  } catch (e) {
    return { ...config, invalid: `${file} is not valid JSON: ${e.message}` };
  }
}
var piIndexPath = (config) => indexDir(config.piAgentDir);
function embeddingConfigDir(data, piAgentDir) {
  if (fs4.existsSync(path5.join(data, "embedding.json")))
    return data;
  return fs4.existsSync(path5.join(piAgentDir, "embedding.json")) ? piAgentDir : data;
}

// src/agy-session-search/conversations.ts
import * as fs5 from "node:fs";
import * as path6 from "node:path";
import { fileURLToPath } from "node:url";

// src/agy-session-search/sqlite.ts
var Database2;
function openReadOnly(file) {
  if (!Database2) {
    const emitWarning = process.emitWarning;
    process.emitWarning = (...args) => {
      const [warning, type] = args;
      if (warning === "SQLite is an experimental feature and might change at any time" && (type === "ExperimentalWarning" || type && typeof type === "object" && ("type" in type) && type.type === "ExperimentalWarning"))
        return;
      Reflect.apply(emitWarning, process, args);
    };
    try {
      Database2 = process.getBuiltinModule("node:sqlite").DatabaseSync;
    } finally {
      process.emitWarning = emitWarning;
    }
  }
  const db = new Database2(file, { readOnly: true });
  try {
    db.exec("PRAGMA busy_timeout = 2000");
    return db;
  } catch (err) {
    db.close();
    throw err;
  }
}

// src/agy-session-search/conversations.ts
var MAX_IDS_PER_QUERY = 500;
function uriToPath(uri) {
  if (typeof uri !== "string")
    return;
  if (!uri.startsWith("file://"))
    return path6.isAbsolute(uri) ? uri : undefined;
  try {
    return fileURLToPath(uri);
  } catch {
    return;
  }
}
function workspacePaths(values) {
  return Array.isArray(values) ? values.map(uriToPath).filter((p) => !!p).map((p) => path6.resolve(p)) : [];
}
function readSummaries(dbFile, ids) {
  const out = new Map;
  if (!fs5.existsSync(dbFile))
    return out;
  let db;
  try {
    db = openReadOnly(dbFile);
  } catch {
    return out;
  }
  try {
    const rows = [];
    if (ids) {
      for (let i = 0;i < ids.length; i += MAX_IDS_PER_QUERY) {
        const part = ids.slice(i, i + MAX_IDS_PER_QUERY);
        rows.push(...db.prepare(`SELECT conversation_id, title, workspace_uris FROM conversation_summaries WHERE conversation_id IN (${part.map(() => "?").join(",")})`).all(...part));
      }
    } else
      rows.push(...db.prepare("SELECT conversation_id, title, workspace_uris FROM conversation_summaries").all());
    for (const row of rows) {
      let workspaces = [];
      try {
        workspaces = workspacePaths(JSON.parse(String(row.workspace_uris ?? "[]")));
      } catch {}
      out.set(String(row.conversation_id), { workspaces, title: String(row.title ?? "").trim() });
    }
  } catch {} finally {
    db.close();
  }
  return out;
}
var safeName = (id) => id.replace(/[^A-Za-z0-9_-]/g, "_");
function recordConversation(dir, id, workspaces) {
  if (!workspaces.length)
    return;
  fs5.mkdirSync(dir, { recursive: true });
  const file = path6.join(dir, `${safeName(id)}.json`);
  const tmp = `${file}.${process.pid}.tmp`;
  fs5.writeFileSync(tmp, JSON.stringify({ workspaces }));
  fs5.renameSync(tmp, file);
}
function readRecord(dir, id) {
  try {
    return workspacePaths(JSON.parse(fs5.readFileSync(path6.join(dir, `${safeName(id)}.json`), "utf8")).workspaces);
  } catch {
    return [];
  }
}
function lookupConversations(opts, ids) {
  const found = readSummaries(opts.summariesDb, ids);
  for (const id of ids ?? []) {
    const have = found.get(id);
    if (have?.workspaces.length)
      continue;
    const workspaces = readRecord(opts.hookRecords, id);
    if (workspaces.length)
      found.set(id, { workspaces, title: have?.title ?? "" });
  }
  return found;
}
var conversationOf = (transcript) => path6.basename(path6.resolve(transcript, "..", "..", ".."));
function inProject(workspaces, projects) {
  const within = (a, b) => a === b || a.startsWith(b.endsWith(path6.sep) ? b : b + path6.sep);
  return workspaces.some((w) => !!w && projects.some((p) => !!p && (within(w, p) || within(p, w))));
}

// src/agy-session-search/vendor/pi-embedding-gemma2/config.ts
import * as fs6 from "node:fs";
import * as path7 from "node:path";
var DEFAULT_TIMEOUT_MS = 2000;
var isObj = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
var defaults = () => ({ mode: "on", url: "", timeoutMs: DEFAULT_TIMEOUT_MS });
function embeddingConfigPath(agentDir) {
  return path7.join(agentDir, "embedding.json");
}
function normalizeServerUrl(input) {
  const s = input.trim();
  if (!s)
    return;
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : `http://${s}`);
    if (u.protocol !== "http:" && u.protocol !== "https:" || !u.hostname)
      return;
    return `${u.protocol}//${u.host}`;
  } catch {
    return;
  }
}
function parseEmbeddingConfig(raw) {
  const config = defaults();
  const bad = (reason) => ({ config: { ...defaults(), mode: "off" }, invalid: reason });
  if (raw.mode !== undefined) {
    if (raw.mode !== "on" && raw.mode !== "off")
      return bad(`mode는 "on" 또는 "off"여야 합니다`);
    config.mode = raw.mode;
  }
  if (raw.url !== undefined) {
    if (typeof raw.url !== "string")
      return bad("url은 문자열이어야 합니다");
    if (raw.url.trim()) {
      const url = normalizeServerUrl(raw.url);
      if (!url)
        return bad(`url "${raw.url}"은(는) http(s) 주소가 아닙니다`);
      config.url = url;
    }
  }
  if (raw.timeoutMs !== undefined) {
    if (typeof raw.timeoutMs !== "number" || !Number.isFinite(raw.timeoutMs) || raw.timeoutMs < 100 || raw.timeoutMs > 120000)
      return bad("timeoutMs는 100~120000 사이의 숫자여야 합니다");
    config.timeoutMs = Math.round(raw.timeoutMs);
  }
  if (raw.snoozeUntil !== undefined) {
    if (typeof raw.snoozeUntil !== "number" || !Number.isFinite(raw.snoozeUntil))
      return bad("snoozeUntil은 숫자여야 합니다");
    config.snoozeUntil = raw.snoozeUntil;
  }
  return { config };
}
function readRaw(file) {
  let text;
  try {
    text = fs6.readFileSync(file, "utf8");
  } catch (e) {
    if (e?.code === "ENOENT")
      return { raw: {} };
    return { raw: {}, invalid: `${file}을(를) 읽을 수 없음: ${e?.message ?? e}` };
  }
  try {
    const raw = JSON.parse(text);
    if (!isObj(raw))
      return { raw: {}, invalid: `${file}은(는) JSON 객체가 아닙니다` };
    return { raw };
  } catch (e) {
    return { raw: {}, invalid: `${file}이(가) 올바른 JSON이 아닙니다: ${e?.message ?? e}` };
  }
}
function loadEmbeddingConfig(agentDir) {
  try {
    const { raw, invalid } = readRaw(embeddingConfigPath(typeof agentDir === "function" ? agentDir() : agentDir));
    if (invalid)
      return { config: { ...defaults(), mode: "off" }, invalid };
    return parseEmbeddingConfig(raw);
  } catch (e) {
    let invalid;
    try {
      invalid = String(e?.message ?? e);
    } catch {
      invalid = "설정 파일 경로를 찾을 수 없음";
    }
    return { config: { ...defaults(), mode: "off" }, invalid };
  }
}

// src/agy-session-search/vendor/pi-embedding-gemma2/client.ts
var isObj2 = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
var EMBEDDING_DIM = 768;
var MAX_BATCH = 64;
var UNREACHABLE_BACKOFF_MS = 5 * 60 * 1000;
var DOC_RETRY_MS = 30 * 1000;
var DEFAULT_RETRY_SEC = 5;
var INFO_TTL_MS = 10 * 60 * 1000;
var SERVER_NAME = "eg-embed";
var CUT_SLACK_MS = 100;
var TEST_MIN_TIMEOUT_MS = 5000;
function embeddingStatusLine(st) {
  const wait = st.retryAt ? Math.max(1, Math.ceil((st.retryAt - Date.now()) / 1000)) : 0;
  const later = !wait ? "" : wait >= 90 ? ` (${Math.round(wait / 60)}분 뒤 다시 시도)` : ` (${wait}초 뒤 다시 시도)`;
  switch (st.state) {
    case "off":
      return "꺼짐";
    case "unset":
      return "서버 주소가 설정되지 않음";
    case "unchecked":
      return `${st.url} · 아직 확인하지 않음`;
    case "ok": {
      const slow = st.docRetryAt ? ` · 문서 임베딩이 느려 ${Math.max(1, Math.ceil((st.docRetryAt - Date.now()) / 1000))}초 뒤 다시 시도` : "";
      return `연결됨 (${st.url}${st.info ? ` · ${st.info.model} ${st.info.dim}차원` : ""}${st.latencyMs !== undefined ? ` · ${Math.round(st.latencyMs)}ms` : ""})${slow}`;
    }
    case "loading":
      return `서버가 모델을 읽는 중${later}`;
    case "unreachable":
      return `연결할 수 없음: ${st.error ?? "알 수 없는 오류"}${later}`;
    case "invalid":
      return `사용할 수 없음: ${st.error ?? "알 수 없는 오류"}${later}`;
  }
}

class Fail extends Error {
  state;
  retrySec;
  timeout;
  exhausted = false;
  constructor(state, message, retrySec, timeout = false) {
    super(message);
    this.state = state;
    this.retrySec = retrySec;
    this.timeout = timeout;
  }
}

class Budget {
  end;
  clamped = false;
  constructor(totalMs) {
    this.end = totalMs === undefined ? Number.POSITIVE_INFINITY : Date.now() + totalMs;
  }
  next(perRequest) {
    const left = this.end - Date.now();
    this.clamped = left <= perRequest;
    if (left < 1) {
      const f = new Fail("unreachable", "제한 시간 안에 끝내지 못함", undefined, true);
      f.exhausted = true;
      throw f;
    }
    return Math.min(perRequest, left);
  }
}
async function call(url, route, timeoutMs, body) {
  let res;
  try {
    res = await fetch(`${url}${route}`, {
      method: body === undefined ? "GET" : "POST",
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
      redirect: "error"
    });
  } catch (e) {
    const timedOut = e?.name === "TimeoutError" || e?.name === "AbortError";
    const code = e?.cause?.code ?? e?.code;
    throw new Fail("unreachable", timedOut ? `${Math.round(timeoutMs / 100) / 10}초 안에 답하지 않음` : `연결 실패${code ? ` (${code})` : `: ${e?.message ?? e}`}`, undefined, timedOut);
  }
  let json;
  try {
    json = await res.json();
  } catch (e) {
    if (e?.name === "TimeoutError" || e?.name === "AbortError")
      throw new Fail("unreachable", `${Math.round(timeoutMs / 100) / 10}초 안에 답하지 않음`, undefined, true);
    json = undefined;
  }
  return { status: res.status, json };
}
function readInfo(h) {
  if (!isObj2(h))
    throw new Fail("invalid", "서버가 /health에 JSON 객체로 답하지 않음");
  if (h.name !== SERVER_NAME)
    throw new Fail("invalid", `${SERVER_NAME} 서버가 아님 (name: ${JSON.stringify(h.name)})`);
  if (h.dim !== EMBEDDING_DIM)
    throw new Fail("invalid", `벡터 차원이 ${EMBEDDING_DIM}이(가) 아님 (dim: ${JSON.stringify(h.dim)})`);
  if (typeof h.doc_format !== "string" || !h.doc_format)
    throw new Fail("invalid", "서버가 doc_format을 알려 주지 않음");
  if (typeof h.query_prompt !== "string" || !h.query_prompt)
    throw new Fail("invalid", "서버가 query_prompt를 알려 주지 않음");
  const info = {
    model: typeof h.model === "string" && h.model ? h.model : "unknown",
    dim: EMBEDDING_DIM,
    docFormat: h.doc_format,
    queryPrompt: h.query_prompt
  };
  if (typeof h.version === "string")
    info.version = h.version;
  if (typeof h.device === "string")
    info.device = h.device;
  if (h.ready === false) {
    if (typeof h.error === "string" && h.error)
      throw new Fail("unreachable", `서버가 모델을 읽지 못함: ${h.error}`);
    throw new Fail("loading", "서버가 모델을 읽는 중", DEFAULT_RETRY_SEC);
  }
  return info;
}
async function fetchInfo(url, timeoutMs) {
  const { status, json } = await call(url, "/health", timeoutMs);
  if (status !== 200)
    throw new Fail(status === 404 ? "invalid" : "unreachable", `/health가 HTTP ${status}로 답함`);
  return readInfo(json);
}
function decodeVector(b64, dim) {
  if (typeof b64 !== "string")
    throw new Fail("invalid", "벡터가 base64 문자열이 아님");
  const buf = Buffer.from(b64, "base64");
  if (buf.length !== dim * 4)
    throw new Fail("invalid", `벡터 길이가 ${dim * 4}바이트가 아님 (${buf.length})`);
  const view = new DataView(buf.buffer, buf.byteOffset, buf.length);
  const out = new Float32Array(dim);
  for (let i = 0;i < dim; i++) {
    const v = view.getFloat32(i * 4, true);
    if (!Number.isFinite(v))
      throw new Fail("invalid", "벡터에 NaN이나 무한대 값이 있음");
    out[i] = v;
  }
  return out;
}
function positive(v) {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : undefined;
}
function batchSize(batch) {
  const b = positive(batch);
  return b === undefined ? MAX_BATCH : Math.min(MAX_BATCH, Math.max(1, Math.floor(b)));
}
async function embedRequest(url, body, count, timeoutMs) {
  const t0 = Date.now();
  const { status, json } = await call(url, "/embed", timeoutMs, body);
  const ms = Date.now() - t0;
  if (status === 503)
    throw new Fail("loading", "서버가 모델을 읽는 중", Number.isFinite(json?.retry_after_sec) ? Math.max(1, Number(json.retry_after_sec)) : DEFAULT_RETRY_SEC);
  if (status !== 200)
    throw new Fail("unreachable", `/embed가 HTTP ${status}로 답함${typeof json?.error === "string" ? `: ${json.error}` : ""}`);
  if (!isObj2(json) || json.encoding !== "f32-b64")
    throw new Fail("invalid", "서버가 f32-b64 형식으로 답하지 않음");
  if (json.dim !== EMBEDDING_DIM)
    throw new Fail("invalid", `벡터 차원이 ${EMBEDDING_DIM}이(가) 아님 (dim: ${JSON.stringify(json.dim)})`);
  if (!Array.isArray(json.vectors) || json.vectors.length !== count)
    throw new Fail("invalid", "서버가 요청한 개수만큼 벡터를 돌려주지 않음");
  return { vectors: json.vectors.map((v) => decodeVector(v, EMBEDDING_DIM)), model: typeof json.model === "string" ? json.model : "unknown", ms };
}
function chunks(items, size) {
  const out = [];
  for (let i = 0;i < items.length; i += size)
    out.push(items.slice(i, i + size));
  return out;
}
function cosine(a, b) {
  const n = Math.min(a.length, b.length);
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0;i < n; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}
function topK(query, vectors, k) {
  return vectors.map((v, index) => ({ index, score: cosine(query, v) })).sort((x, y) => y.score - x.score || x.index - y.index).slice(0, Math.max(0, k));
}
function createEmbeddingClient(agentDir) {
  const s = { last: {}, backoff: {}, docBackoff: {}, info: {} };
  function resetEmbeddingState(url) {
    if (url === undefined) {
      s.last = {};
      s.backoff = {};
      s.docBackoff = {};
      s.info = {};
      return;
    }
    delete s.last[url];
    delete s.backoff[url];
    delete s.docBackoff[url];
    delete s.info[url];
  }
  function record(url, state, o = {}) {
    s.last[url] = { state, error: o.error, latencyMs: o.latencyMs };
    if (state === "ok")
      delete s.backoff[url];
    else
      s.backoff[url] = { until: Date.now() + (state === "loading" ? (o.retrySec ?? DEFAULT_RETRY_SEC) * 1000 : UNREACHABLE_BACKOFF_MS) };
  }
  function embeddingStatus() {
    const { config, invalid } = loadEmbeddingConfig(agentDir);
    if (invalid)
      return { state: "invalid", error: invalid };
    if (config.mode === "off")
      return { state: "off" };
    if (!config.url)
      return { state: "unset" };
    const last = s.last[config.url];
    const cached = s.info[config.url]?.info;
    const info = cached && { ...cached };
    if (!last)
      return { state: "unchecked", url: config.url, info };
    const until = s.backoff[config.url]?.until;
    const docUntil = s.docBackoff[config.url]?.until;
    return {
      state: last.state,
      error: last.error,
      latencyMs: last.latencyMs,
      retryAt: until && until > Date.now() ? until : undefined,
      docRetryAt: docUntil && docUntil > Date.now() ? docUntil : undefined,
      info,
      url: config.url
    };
  }
  async function checkHealth(url, timeoutMs = TEST_MIN_TIMEOUT_MS) {
    const target = normalizeServerUrl(url) ?? url;
    const budget = new Budget(timeoutMs);
    try {
      const info = await fetchInfo(target, budget.next(timeoutMs));
      const r = await embedRequest(target, { kind: "query", texts: ["health check"] }, 1, budget.next(timeoutMs));
      const full = { ...info, model: r.model !== "unknown" ? r.model : info.model };
      s.info[target] = { info: full, at: Date.now() };
      record(target, "ok", { latencyMs: r.ms });
      return { ok: true, info: { ...full }, latencyMs: r.ms, state: "ok" };
    } catch (e) {
      const f = e instanceof Fail ? e : new Fail("unreachable", String(e?.message ?? e));
      record(target, f.state, { error: f.message, retrySec: f.retrySec });
      return { ok: false, error: f.message, state: f.state };
    }
  }
  function usable(kind) {
    const { config, invalid } = loadEmbeddingConfig(agentDir);
    if (invalid || config.mode !== "on" || !config.url)
      return;
    const wait = s.backoff[config.url];
    if (wait && wait.until > Date.now())
      return;
    const docWait = s.docBackoff[config.url];
    if (kind === "document" && docWait && docWait.until > Date.now())
      return;
    return { url: config.url, timeoutMs: config.timeoutMs };
  }
  async function serverInfo(url, perRequest, budget) {
    const cached = s.info[url];
    if (cached && Date.now() - cached.at < INFO_TTL_MS)
      return cached.info;
    const info = await fetchInfo(url, budget.next(perRequest));
    s.info[url] = { info, at: Date.now() };
    return info;
  }
  function callerDeadline(deadlineMs) {
    if (typeof deadlineMs !== "number" || !Number.isFinite(deadlineMs))
      return;
    return deadlineMs > 0 ? deadlineMs : 0;
  }
  function cutByCaller(f, deadline, perRequest) {
    return f.timeout && deadline !== undefined && (f.exhausted || deadline < perRequest - CUT_SLACK_MS);
  }
  async function embedWith(kind, build, opts) {
    const use = usable(kind);
    if (!use)
      return;
    const perRequest = positive(opts.timeoutMs) ?? use.timeoutMs;
    const deadline = callerDeadline(opts.deadlineMs);
    if (deadline === 0)
      return;
    const budget = new Budget(deadline ?? (kind === "query" ? use.timeoutMs : undefined));
    let phase = "health";
    try {
      let info = await serverInfo(use.url, perRequest, budget);
      phase = "embed";
      const vectors = [];
      let ms = 0;
      for (const req of build(info).requests) {
        const r = await embedRequest(use.url, req.body, req.count, budget.next(perRequest));
        if (r.model !== info.model) {
          info = { ...info, model: r.model };
          delete s.info[use.url];
        }
        vectors.push(...r.vectors);
        ms += r.ms;
      }
      record(use.url, "ok", { latencyMs: ms });
      if (kind === "document")
        delete s.docBackoff[use.url];
      return { vectors, info: { ...info }, ms };
    } catch (e) {
      const f = e instanceof Fail ? e : new Fail("unreachable", String(e?.message ?? e));
      if (kind === "document" ? f.timeout && deadline !== undefined && budget.clamped : cutByCaller(f, deadline, perRequest))
        return;
      if (kind === "document" && f.timeout) {
        if (phase === "embed") {
          s.docBackoff[use.url] = { until: Date.now() + DOC_RETRY_MS, error: f.message };
          return;
        }
      }
      record(use.url, f.state, { error: f.message, retrySec: f.retrySec });
      return;
    }
  }
  function embedQueries(texts, opts = {}) {
    if (!texts.length)
      return Promise.resolve(undefined);
    const batch = batchSize(opts.batch);
    return embedWith("query", () => ({ requests: chunks(texts, batch).map((t) => ({ body: { kind: "query", texts: t }, count: t.length })) }), opts);
  }
  function embedDocuments(docs, opts = {}) {
    if (!docs.length)
      return Promise.resolve(undefined);
    const batch = batchSize(opts.batch);
    return embedWith("document", () => ({ requests: chunks(docs, batch).map((d) => ({ body: { kind: "document", docs: d }, count: d.length })) }), opts);
  }
  async function currentServerInfo(opts = {}) {
    const use = usable("query");
    if (!use)
      return;
    const deadline = callerDeadline(opts.deadlineMs);
    if (deadline === 0)
      return;
    const budget = new Budget(deadline ?? use.timeoutMs);
    const cached = s.info[use.url];
    try {
      const info = await serverInfo(use.url, use.timeoutMs, budget);
      if (s.info[use.url] !== cached)
        record(use.url, "ok", { latencyMs: s.last[use.url]?.latencyMs });
      return { ...info };
    } catch (e) {
      const f = e instanceof Fail ? e : new Fail("unreachable", String(e?.message ?? e));
      if (cutByCaller(f, deadline, use.timeoutMs))
        return;
      record(use.url, f.state, { error: f.message, retrySec: f.retrySec });
      return;
    }
  }
  async function probeEmbedding() {
    const use = usable("query");
    if (use)
      await checkHealth(use.url, Math.max(use.timeoutMs, TEST_MIN_TIMEOUT_MS));
    return embeddingStatus();
  }
  return {
    resetEmbeddingState,
    record,
    checkHealth,
    embeddingStatus,
    embeddingStatusLine: (status = embeddingStatus()) => embeddingStatusLine(status),
    embedQueries,
    embedDocuments,
    probeEmbedding,
    currentServerInfo
  };
}

// src/agy-session-search/vendor/pi-embedding-gemma2/link/embedding-link.ts
var EMBEDDING_API_VERSION = 1;

// src/agy-session-search/embedding.ts
function createEmbeddingApi(configDir) {
  const client = createEmbeddingClient(configDir);
  return {
    version: EMBEDDING_API_VERSION,
    provider: "agy-session-search",
    dim: EMBEDDING_DIM,
    maxBatch: MAX_BATCH,
    settings() {
      const { config: { mode, url, timeoutMs }, invalid } = loadEmbeddingConfig(configDir);
      return invalid === undefined ? { mode, url, timeoutMs } : { mode, url, timeoutMs, invalid };
    },
    status: client.embeddingStatus,
    statusLine(status) {
      try {
        return client.embeddingStatusLine(status);
      } catch {
        return client.embeddingStatusLine();
      }
    },
    async probe() {
      try {
        return await client.probeEmbedding();
      } catch {
        return client.embeddingStatus();
      }
    },
    async serverInfo(opts) {
      try {
        return await client.currentServerInfo(opts);
      } catch {
        return;
      }
    },
    async embedQueries(texts, opts) {
      try {
        return await client.embedQueries(texts, opts);
      } catch {
        return;
      }
    },
    async embedDocuments(docs, opts) {
      try {
        return await client.embedDocuments(docs, opts);
      } catch {
        return;
      }
    },
    cosine,
    topK
  };
}

// src/agy-session-search/project.ts
import * as os4 from "node:os";
import * as path8 from "node:path";
function isUninformative(cwd) {
  const root = process.env.PLUGIN_ROOT;
  const data = process.env.PLUGIN_DATA;
  return cwd === path8.parse(cwd).root || !!root && path8.resolve(root) === cwd || !!data && path8.resolve(data) === cwd || cwd === path8.join(os4.homedir(), ".gemini") || cwd.startsWith(path8.join(os4.homedir(), ".gemini") + path8.sep);
}
function cwdProject(cwd = process.cwd()) {
  const resolved = path8.resolve(cwd);
  return isUninformative(resolved) ? [] : [resolved];
}
function createProjectResolver() {
  let roots;
  let loading;
  let supported = true;
  const load = (server) => {
    loading = (async () => {
      try {
        if (!server.clientCapabilities?.roots)
          throw new Error("no roots capability");
        const res = await server.request("roots/list");
        roots = workspacePaths((res.roots ?? []).map((r) => r.uri));
      } catch {
        supported = false;
        roots = undefined;
      }
    })();
  };
  return {
    onInitialized: load,
    onNotification(method, server) {
      if (method === "notifications/roots/list_changed")
        load(server);
    },
    async resolve() {
      await loading;
      if (supported && roots?.length)
        return roots;
      return cwdProject();
    }
  };
}

// src/agy-session-search/search.ts
import * as path10 from "node:path";

// src/agy-session-search/vendor/pi-session-search/extract.ts
import { createHash as createHash2 } from "node:crypto";
var MAX_CHUNK_CHARS = 1600;
var MAX_ARG_CHARS = 300;
var MIN_TAIL_CHARS = 300;
var collapse = (s) => s.replace(/\s+/g, " ").trim();
var clip = (s, n) => s.length > n ? `${s.slice(0, n)}…` : s;
function chunkId(kind, text) {
  return createHash2("sha256").update(`${kind}\x00${collapse(text).toLowerCase()}`).digest("hex").slice(0, 16);
}
var ARG_KEYS = ["command", "pattern", "query", "url", "task", "message", "path", "file_path", "name", "action"];
function toolSummary(args) {
  if (!args || typeof args !== "object")
    return "";
  const a = args;
  let value;
  for (const k of ARG_KEYS) {
    if (typeof a[k] === "string" && a[k]) {
      value = a[k];
      break;
    }
  }
  value ??= Object.values(a).find((v) => typeof v === "string" && v.length > 0);
  if (value === undefined)
    return "";
  const extra = typeof a.path === "string" && a.path && value !== a.path && (a.pattern === value || a.query === value) ? ` ${a.path}` : "";
  return clip(collapse(value), MAX_ARG_CHARS) + extra;
}
function splitBlocks(blocks, max = MAX_CHUNK_CHARS) {
  const units = [];
  for (const { text, hasDialogue } of blocks) {
    let rest = text;
    while (rest.length > max) {
      let cut = rest.lastIndexOf(`

`, max);
      if (cut < max / 2)
        cut = rest.lastIndexOf(`
`, max);
      if (cut < max / 2)
        cut = rest.lastIndexOf(" ", max);
      if (cut < max / 2)
        cut = max;
      units.push({ text: rest.slice(0, cut).trim(), hasDialogue });
      rest = rest.slice(cut).trim();
    }
    if (rest)
      units.push({ text: rest, hasDialogue });
  }
  const join = (a, b) => ({ text: `${a.text}
${b.text}`, hasDialogue: a.hasDialogue || b.hasDialogue });
  const pieces = [];
  let cur;
  for (const u of units) {
    if (cur?.text && cur.text.length + 1 + u.text.length > max) {
      pieces.push(cur);
      cur = u;
    } else
      cur = cur?.text ? join(cur, u) : u;
  }
  if (cur?.text) {
    const prev = pieces.at(-1);
    if (prev && cur.text.length < MIN_TAIL_CHARS && prev.text.length + 1 + cur.text.length <= max * 1.25)
      pieces[pieces.length - 1] = join(prev, cur);
    else
      pieces.push(cur);
  }
  return pieces;
}

// src/agy-session-search/vendor/pi-session-search/writer-lock.ts
import * as fs8 from "node:fs";

// src/agy-session-search/vendor/pi-session-search/lockfile.ts
import { randomBytes } from "node:crypto";
import * as fs7 from "node:fs";
import * as path9 from "node:path";
function tryLockFile(lockFile, isStale) {
  fs7.mkdirSync(path9.dirname(lockFile), { recursive: true });
  const content = `${process.pid}
${randomBytes(12).toString("hex")}
`;
  for (let attempt = 0;attempt < 3; attempt++) {
    try {
      const fd = fs7.openSync(lockFile, "wx", 384);
      try {
        fs7.writeSync(fd, content);
      } finally {
        fs7.closeSync(fd);
      }
      const mine = () => {
        try {
          return fs7.readFileSync(lockFile, "utf8") === content;
        } catch {
          return false;
        }
      };
      return {
        touch: () => {
          if (!mine())
            return;
          try {
            const now = new Date;
            fs7.utimesSync(lockFile, now, now);
          } catch {}
        },
        release: () => {
          if (mine())
            fs7.rmSync(lockFile, { force: true });
        }
      };
    } catch (e) {
      if (e?.code !== "EEXIST")
        throw e;
    }
    let seen;
    let ageMs;
    try {
      seen = fs7.readFileSync(lockFile, "utf8");
      ageMs = Date.now() - fs7.statSync(lockFile).mtimeMs;
    } catch {
      continue;
    }
    const pid = Number.parseInt(seen, 10);
    if (!isStale({ pid: Number.isInteger(pid) ? pid : undefined, ageMs }))
      return;
    const aside = `${lockFile}.stale.${process.pid}.${randomBytes(4).toString("hex")}`;
    try {
      fs7.renameSync(lockFile, aside);
    } catch {
      continue;
    }
    let moved;
    try {
      moved = fs7.readFileSync(aside, "utf8");
    } catch {}
    if (moved === seen)
      fs7.rmSync(aside, { force: true });
    else {
      try {
        fs7.linkSync(aside, lockFile);
      } catch {}
      fs7.rmSync(aside, { force: true });
      return;
    }
  }
  return;
}

// src/agy-session-search/vendor/pi-session-search/writer-lock.ts
var childLockFile = (dir) => `${writerLockFile(dir)}.child`;
var owner = (file) => {
  try {
    return fs8.readFileSync(file, "utf8");
  } catch {
    return;
  }
};
var alive = (pid) => {
  if (pid <= 0)
    return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
};
var STALE_MS = 2 * 60000;
var HEARTBEAT_MS = 1e4;
var take = (file) => tryLockFile(file, ({ pid, ageMs }) => pid === undefined ? ageMs > 5000 : ageMs >= STALE_MS || !alive(pid));
function watchWriterLock(lock) {
  let lost = false;
  let last = performance.now();
  const refresh = () => {
    if (lost)
      return;
    last = performance.now();
    if (lock.owns())
      lock.touch();
    else
      lost = true;
  };
  const timer = setInterval(refresh, HEARTBEAT_MS);
  timer.unref();
  return {
    lost: () => {
      if (performance.now() - last >= HEARTBEAT_MS)
        refresh();
      return lost;
    },
    stop: () => clearInterval(timer)
  };
}
function tryWriterLock(dir) {
  let lock;
  try {
    const file = writerLockFile(dir);
    lock = take(file);
    if (!lock)
      return;
    const guard = take(childLockFile(dir));
    const token = owner(file);
    guard?.release();
    if (guard && token !== undefined)
      return { ...lock, owner: token, owns: () => owner(file) === token };
  } catch {}
  try {
    lock?.release();
  } catch {}
  return;
}

// src/agy-session-search/vendor/pi-session-search/indexer.ts
var EMBED_BATCH = 2;
var EMBED_TIMEOUT_MS = 30000;
var SETTLE_MS = 2 * 60 * 1000;
var PAUSE_BETWEEN_EMBEDS_MS = 40;
var PENDING_PAGE = 400;
var sleep = (ms) => new Promise((r) => setTimeout(r, ms));
class Throttle {
  since = Date.now();
  duty;
  constructor(duty) {
    this.duty = duty;
  }
  async maybePause(sliceMs = 40) {
    if (Date.now() - this.since >= sliceMs)
      await this.pause();
  }
  async pause() {
    const busy = Date.now() - this.since;
    if (this.duty < 1)
      await sleep(Math.min(2000, busy * (1 - this.duty) / this.duty));
    else
      await new Promise((r) => setImmediate(r));
    this.since = Date.now();
  }
}
function resolveEmbedding(source) {
  try {
    return typeof source === "function" ? source() : source;
  } catch {
    return;
  }
}
async function untilAbort(work, signal) {
  if (!signal)
    return work;
  if (signal.aborted)
    return;
  let abort = () => {};
  const cancelled = new Promise((resolve) => {
    abort = () => resolve(undefined);
    signal.addEventListener("abort", abort, { once: true });
  });
  try {
    return await Promise.race([work, cancelled]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}
var oneLine = (s, n) => s.replace(/\s+/g, " ").trim().slice(0, n);
async function embedPending(store, opts = {}) {
  const deadline = Date.now() + (opts.budgetMs ?? 60000);
  const throttle = new Throttle(opts.duty ?? 0.3);
  let embedded = 0;
  for (;; ) {
    if (opts.stop?.())
      return { embedded, stopped: "stopped", more: true };
    let todo = store.pending(PENDING_PAGE);
    if (!todo.length) {
      const have = store.modelInfo;
      const status = have && resolveEmbedding(opts.embedding)?.status();
      const info = status?.state === "ok" ? status.info : undefined;
      if (have && info && (have.model !== info.model || have.dim !== info.dim || have.docFormat !== info.docFormat)) {
        store.saveVectors(info, []);
        todo = store.pending(PENDING_PAGE);
      }
      if (!todo.length)
        return { embedded, more: false };
    }
    let reset = false;
    for (let i = 0;i < todo.length; i += EMBED_BATCH) {
      if (opts.stop?.())
        return { embedded, stopped: "stopped", more: true };
      if (Date.now() > deadline)
        return { embedded, more: true };
      const api = resolveEmbedding(opts.embedding);
      if (!api)
        return { embedded, stopped: "embedding extension not found", more: true };
      const seqs = todo.slice(i, i + EMBED_BATCH);
      const docs = seqs.map((seq) => {
        const r = store.readRecord(seq);
        return { title: oneLine(r.head || (r.kind === "turn" ? r.text : "요약"), 80), text: r.text };
      });
      const r = await untilAbort(api.embedDocuments(docs, { timeoutMs: EMBED_TIMEOUT_MS, batch: EMBED_BATCH }).catch(() => {
        return;
      }), opts.signal);
      if (opts.stop?.())
        return { embedded, stopped: "stopped", more: true };
      if (!r || r.vectors.length !== docs.length || r.vectors.some((v) => v.length !== r.info.dim)) {
        return { embedded, stopped: "embedding server unavailable", more: true };
      }
      const saved = store.saveVectors(r.info, seqs.map((seq, j) => ({ seq, vector: r.vectors[j] })));
      embedded += saved.added;
      opts.touch?.();
      await sleep(PAUSE_BETWEEN_EMBEDS_MS);
      await throttle.maybePause(500);
      if (reset = saved.reset)
        break;
    }
    if (!reset && todo.length < PENDING_PAGE)
      return { embedded, more: false };
  }
}

// src/agy-session-search/vendor/pi-session-search/search.ts
var DEFAULT_LIMIT = 5;
var MAX_LIMIT = 20;
var RRF_K = 60;
var EXACT_WORD_WEIGHT = 2.5;
var SNIPPET_CHARS = 420;
function searchLimit(v) {
  const n = typeof v === "number" ? v : typeof v === "string" && /^\d+$/.test(v.trim()) ? Number(v) : NaN;
  return Number.isFinite(n) && n >= 1 ? Math.min(MAX_LIMIT, Math.floor(n)) : DEFAULT_LIMIT;
}
function fuse(lexical, semantic, lexicalWeight, semanticWeight = 1) {
  const byDoc = new Map;
  const add = (list, weight, key) => list.forEach((h, i) => {
    const r = byDoc.get(h.doc) ?? { seq: h.doc, score: 0 };
    r.score += weight / (RRF_K + i + 1);
    r[key] = i + 1;
    byDoc.set(h.doc, r);
  });
  add(lexical, lexicalWeight, "lexicalRank");
  add(semantic, semanticWeight, "semanticRank");
  return [...byDoc.values()].sort((a, b) => b.score - a.score || a.seq - b.seq);
}
function snippet(text, terms, max = SNIPPET_CHARS) {
  const lower = text.toLowerCase();
  const wanted = [...new Set(terms.filter((t) => t.length >= 2))].slice(0, 40);
  const hits = [];
  for (const t of wanted) {
    let from = 0;
    for (let n = 0;n < 6; n++) {
      const pos = lower.indexOf(t, from);
      if (pos < 0)
        break;
      hits.push({ pos, end: pos + t.length, w: t.length });
      from = pos + t.length;
    }
  }
  if (!hits.length || text.length <= max)
    return text.length <= max ? text : `${text.slice(0, max)}…`;
  let best = 0;
  let bestStart = 0;
  for (const h of hits) {
    const start = Math.max(0, h.pos - 60);
    const seen = new Map;
    for (const o of hits)
      if (o.pos >= start && o.end <= start + max)
        seen.set(o.pos, Math.max(seen.get(o.pos) ?? 0, o.w));
    const score = [...seen.values()].reduce((a, b) => a + b, 0);
    if (score > best) {
      best = score;
      bestStart = start;
    }
  }
  let start = bestStart;
  if (start > 0) {
    const space = text.indexOf(" ", start);
    if (space >= 0 && space - start < 20)
      start = space + 1;
  }
  const end = Math.min(text.length, start + max);
  return `${start > 0 ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`;
}

// src/agy-session-search/search.ts
var CANDIDATES = 60;
var PROJECT_CANDIDATES = 600;
var MAX_OUTPUT_CHARS = 24000;
var when = (ts) => {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime()))
    return ts || "시각 미상";
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};
function whyNoEmbedding(api) {
  const { mode, url, invalid } = api.settings();
  if (invalid)
    return `임베딩 설정 파일을 쓸 수 없음: ${invalid}`;
  if (mode !== "on")
    return "임베딩 검색이 꺼져 있음";
  if (!url)
    return "임베딩 서버 주소가 설정되지 않음";
  return `임베딩 서버를 쓸 수 없음: ${api.statusLine()}`;
}
var workspacesOf = (rec) => rec.cwd.split(`
`).filter(Boolean);
async function searchSessions(q, opts) {
  const none = (text, reason) => ({ text, returned: 0, mode: "lexical", reason, byOrigin: { agy: 0, pi: 0 } });
  const query = (q.query ?? "").trim();
  const limit = searchLimit(q.limit);
  if (!query)
    return none("검색어가 비어 있습니다.", "검색어 없음");
  const api = resolveEmbedding(opts.embedding);
  const embedding = api ? api.embedQueries([query], { deadlineMs: api.settings().timeoutMs }).catch(() => {
    return;
  }) : Promise.resolve(undefined);
  const tokens = tokenize(query);
  const k = opts.projects ? PROJECT_CANDIDATES : CANDIDATES;
  const readers = [];
  try {
    for (const s of opts.sources) {
      try {
        readers.push({ origin: s.origin, reader: storeFor(s.dir).read() });
      } catch {}
    }
    const lexical = readers.map(({ reader }) => reader.lexical(tokens, k));
    const embedded = await embedding;
    const total = readers.reduce((n, { reader }) => n + reader.chunkCount, 0);
    if (!total)
      return none("아직 색인된 세션이 없습니다. 백그라운드 색인이 끝나면 검색됩니다.", "색인이 비어 있음");
    let reason = embedded ? undefined : api ? whyNoEmbedding(api) : "임베딩 설정을 읽을 수 없음";
    const exact = tokens.some(isIdentifierLike);
    const pool = [];
    const sourceNotes = [];
    for (const [i, { origin, reader }] of readers.entries()) {
      let semantic = [];
      if (embedded && !reason) {
        const have = reader.modelInfo;
        if (!reader.embeddableCount)
          sourceNotes.push(`${origin}: 임베딩할 조각이 없음`);
        else if (!have || !reader.vectorCount)
          sourceNotes.push(`${origin}: 문서 벡터가 아직 없음`);
        else if (have.model !== embedded.info.model || have.dim !== embedded.info.dim || have.docFormat !== embedded.info.docFormat)
          sourceNotes.push(`${origin}: 저장된 벡터가 지금 서버의 모델과 다름`);
        else
          semantic = await reader.semantic(embedded.vectors[0], k);
      }
      const seqs = [...new Set([...lexical[i], ...semantic].map((h) => h.doc))];
      const records = reader.readRecords(seqs);
      const keep = (h) => {
        const rec = records.get(h.doc);
        return !!rec && (!opts.projects || inProject(workspacesOf(rec), opts.projects));
      };
      for (const r of fuse(lexical[i].filter(keep), semantic.filter(keep), reason ? 1 : exact ? EXACT_WORD_WEIGHT : 1)) {
        const rec = records.get(r.seq);
        if (rec)
          pool.push({ origin, r, rec });
      }
    }
    if (embedded && !reason && readers.length && sourceNotes.length === readers.length)
      reason = sourceNotes.join(", ");
    pool.sort((a, b) => b.r.score - a.r.score || (a.origin === b.origin ? a.r.seq - b.r.seq : a.origin === "agy" ? -1 : 1));
    const picked = [];
    const turns = new Set;
    for (const c of pool) {
      const key = `${c.origin}\x00${c.rec.file}\x00${c.rec.entry}`;
      if (turns.has(key))
        continue;
      turns.add(key);
      picked.push(c);
      if (picked.length >= limit)
        break;
    }
    const byOrigin = { agy: 0, pi: 0 };
    for (const c of picked)
      byOrigin[c.origin]++;
    const mode = reason ? "단어 검색" : `의미 검색 + 단어 검색 (${embedded.info.model})`;
    const scope = opts.projects ? `프로젝트 ${opts.projects.join(", ")}` : "전체 프로젝트";
    const origins = readers.map((r) => r.origin).join("+");
    const vectors = readers.reduce((n, { reader }) => n + reader.vectorCount, 0);
    const embeddable = readers.reduce((n, { reader }) => n + reader.embeddableCount, 0);
    const coverage = !reason && vectors < embeddable ? ` · 의미 벡터 ${vectors}/${embeddable}개` : "";
    let head = `검색 방식: ${mode} · 조각 ${total}개 중 ${picked.length}개 표시${coverage}
범위: ${scope} · 출처: ${origins}`;
    if (reason)
      head += `
(이유: ${reason})`;
    else if (sourceNotes.length)
      head += `
(단어 검색만 쓴 출처: ${sourceNotes.join(", ")})`;
    if (opts.note)
      head += `
(${opts.note})`;
    const returnMode = reason ? "lexical" : "hybrid";
    if (!picked.length)
      return { text: `${head}

일치하는 항목이 없습니다.`, returned: 0, mode: returnMode, reason, byOrigin };
    const titles = opts.conversations?.([...new Set(picked.filter((c) => c.origin === "agy").map((c) => conversationOf(c.rec.file)))]);
    const terms = [...new Set([...tokens, ...query.toLowerCase().split(/[\s,;()"'`]+/)])];
    const blocks = picked.map(({ origin, r, rec }, i) => {
      const via = [r.semanticRank ? `의미 #${r.semanticRank}` : "", r.lexicalRank ? `단어 #${r.lexicalRank}` : ""].filter(Boolean).join(" · ");
      const what = rec.kind === "turn" ? "사용자 질문과 응답" : rec.kind === "compaction" ? "압축 요약" : "분기 요약";
      const piSource = origin === "pi" ? opts.piAgentDir && isTeamSessionPath(opts.piAgentDir, rec.file) ? " · pi-team 구성원 실행" : path10.basename(rec.file) === "session.jsonl" ? " · 하위 에이전트 실행" : "" : "";
      const dirs = workspacesOf(rec);
      const cwd = dirs.length ? `${dirs[0]}${dirs.length > 1 ? ` 외 ${dirs.length - 1}곳` : ""}` : "cwd 미상";
      const lines = [`[${i + 1}] [${origin}] ${when(rec.ts)} · ${cwd}`];
      if (origin === "agy") {
        const id = conversationOf(rec.file);
        const title = titles?.get(id)?.title;
        lines.push(`대화 id: ${id}${title ? ` · 제목: ${title}` : ""}`);
      }
      lines.push(`세션 파일: ${rec.file}`, `항목 id: ${rec.entry} (${origin === "agy" ? "step_index; " : ""}${what}${rec.parts > 1 ? `, 조각 ${rec.part + 1}/${rec.parts}` : ""}${piSource})`, `점수: ${r.score.toFixed(4)}${via ? ` (${via})` : ""}`);
      if (rec.head)
        lines.push(`질문: ${rec.head}`);
      lines.push(`일치한 부분:
${snippet(rec.text, terms)}`);
      return lines.join(`
`);
    });
    let text = `${head}

${blocks.join(`

`)}`;
    if (text.length > MAX_OUTPUT_CHARS)
      text = `${text.slice(0, MAX_OUTPUT_CHARS)}
…(출력이 잘렸습니다)`;
    return { text, returned: picked.length, mode: returnMode, reason, byOrigin };
  } finally {
    for (const { reader } of readers)
      reader.close();
  }
}

// src/agy-session-search/worker-launch.ts
import { spawn } from "node:child_process";
import { fileURLToPath as fileURLToPath2 } from "node:url";
var WORKER_PATH = fileURLToPath2(new URL("./index-worker.mjs", import.meta.url));
var MIN_GAP_MS = 60000;
var lastKick = 0;
function kickWorker(worker = WORKER_PATH, minGapMs = MIN_GAP_MS) {
  if (Date.now() - lastKick < minGapMs)
    return false;
  lastKick = Date.now();
  try {
    const child = spawn(process.execPath, [worker], { stdio: "ignore", detached: true, env: process.env });
    child.on("error", () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}

// src/agy-session-search/entries/mcp.ts
var DESCRIPTION = `Search the conversations of earlier Antigravity CLI sessions on this machine by meaning and by word.
Finds user prompts, assistant text, and for tool calls the command or path and the first line of the result. Each turn (a prompt and the answer to it) is one unit; long turns are cut into pieces.
Meaning search and word search are combined, so both a description ("why we stopped starting the server on every machine") and an exact string (a file name, port number, error code, commit hash) work. When no embedding server is configured or it does not answer in time, word search alone answers, and the result says so.
By default every project is searched. Pass \`project\` "current" to limit it to the current workspace, or a folder path to limit it to another project. If "current" cannot be determined, every project is searched and the first lines say so.
Returns up to ${MAX_LIMIT} results (default ${DEFAULT_LIMIT}); each has its source (agy, or pi when the user enabled it), the transcript file path, the step number, the time, the workspace and the part that matched. Read the transcript file around that step for the full conversation.
Conversations are indexed in the background, so the newest ones (the last couple of minutes) and, right after installation, older ones may be missing.
Omit \`limit\` and \`project\` when you do not set them; never pass the text "null".`;
var paths = resolvePaths(dataDir(PLUGIN_NAME));
var project = createProjectResolver();
var api;
var apiPiDir = "";
function createApi(piAgentDir) {
  if (!api || apiPiDir !== piAgentDir) {
    apiPiDir = piAgentDir;
    api = createEmbeddingApi(() => embeddingConfigDir(paths.data, piAgentDir));
  }
  return api;
}
serveMcp({
  name: PLUGIN_NAME,
  version: "0.1.0",
  tools: [
    {
      name: "session_search",
      description: DESCRIPTION,
      inputSchema: {
        type: "object",
        properties: {
          query: { type: "string", description: "what to look for: a description in natural language, or an exact string such as a file name, port, error code or hash" },
          limit: { type: "number", description: `max results (default ${DEFAULT_LIMIT}, max ${MAX_LIMIT}); omit for the default` },
          project: { type: "string", description: 'omit to search every project; "current" for the current workspace only, or an absolute folder path for one project' }
        },
        required: ["query"]
      },
      async handler(args) {
        kickWorker();
        const config = loadConfig(paths.data);
        const sources = [{ origin: "agy", dir: paths.index }];
        if (config.includePi)
          sources.push({ origin: "pi", dir: piIndexPath(config) });
        const wanted = typeof args.project === "string" && args.project.trim() && args.project.trim() !== "null" ? args.project.trim() : undefined;
        let projects;
        let note = config.invalid ? `설정 파일을 쓸 수 없어 기본값을 씀: ${config.invalid}` : undefined;
        if (wanted === "current") {
          const current = await project.resolve();
          if (current.length)
            projects = current;
          else
            note = [note, "현재 프로젝트를 알 수 없어 전체 프로젝트에서 검색함"].filter(Boolean).join("; ");
        } else if (wanted && wanted !== "all")
          projects = [path11.resolve(wanted)];
        const embedding = createApi(config.piAgentDir);
        const answer = await searchSessions({ query: String(args.query ?? ""), limit: args.limit }, {
          sources,
          embedding,
          projects,
          note,
          piAgentDir: config.piAgentDir,
          conversations: (ids) => lookupConversations(paths, ids)
        });
        return answer.text;
      }
    }
  ],
  onInitialized: (s) => project.onInitialized(s),
  onNotification: (method, _params, s) => project.onNotification(method, s)
});
setTimeout(() => kickWorker(), 5000).unref();
setInterval(() => kickWorker(), 2 * 60000).unref();
