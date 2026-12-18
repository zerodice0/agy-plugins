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

// src/agy-session-search/entries/hook.ts
await runHook(PLUGIN_NAME, (ev) => {
  if (ev.hookEventName !== "SessionStart")
    return;
  const paths = resolvePaths(dataDir(PLUGIN_NAME));
  const workspaces = workspacePaths(ev.workspacePaths?.length ? ev.workspacePaths : ev.cwd ? [ev.cwd] : []);
  if (ev.conversationId)
    recordConversation(paths.hookRecords, ev.conversationId, workspaces);
  kickWorker(undefined, 0);
});
