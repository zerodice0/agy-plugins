// A stand-in HAM plugin root for tests: `python3 -m ham --cwd X cli ...` answers from a JSON file, so the
// real adapters (findRoot, hamCli) run end to end without a Herdr server or a real ledger.
import fs from "node:fs";
import path from "node:path";

export interface FakeRow {
	message_id: string;
	thread_id: string;
	kind: "fyi" | "action";
	body: string;
	state?: string;
	urgency?: "amend" | "cancel" | null;
	reply_to?: string | null;
	hop?: number;
	created_at?: number;
}
export interface FakeHam {
	root: string;
	db: string;
	log: string;
	rows(): FakeRow[];
	add(...rows: FakeRow[]): void;
	set(update: Record<string, unknown>): void;
	/** Argument vectors of the mutating calls received (send, amend, cancel, handle). */
	calls(): string[][];
	/** `ledger runtime` requests received, as [command, data]. */
	runtime(): [string, Record<string, unknown>][];
	state(): Record<string, any>;
}

const MAIN = `
import hashlib, json, os, sys, uuid
db = os.environ["FAKE_HAM_DB"]
args = sys.argv[1:]
assert args[:1] == ["--cwd"] and args[2] == "cli", args
rest = args[3:]
state = json.load(open(db))
def save(): json.dump(state, open(db, "w"))
def out(payload, code=0):
    print(json.dumps(payload)); sys.exit(code)
if state.get("fail"):
    out({"error": {"code": state["fail"], "message": "fake failure"}}, 1)
def flag(name, default=None):
    return rest[rest.index(name) + 1] if name in rest else default
def flags(name):
    return [rest[i + 1] for i, v in enumerate(rest) if v == name]
def error(code, message="fake failure"):
    out({"error": {"code": code, "message": message}}, 1)
def transcript_step(claim, path):
    """Step index of a SYSTEM_SDK/SYSTEM_MESSAGE record holding the claim's exact bytes, as HAM's own check does."""
    for name in ("transcript.jsonl", "transcript_full.jsonl"):
        try:
            lines = open(os.path.join(os.path.dirname(path), name)).read().splitlines()
        except OSError:
            continue
        for line in reversed(lines):
            record = json.loads(line)
            if (record.get("source") == "SYSTEM_SDK" and record.get("type") == "SYSTEM_MESSAGE"
                    and claim["content"] in record.get("content", "")):
                return record["step_index"]
    return None
if rest[:2] == ["ledger", "runtime"]:
    command, data = rest[2], json.load(sys.stdin)
    open(db + ".runtime", "a").write(json.dumps([command, data]) + "\\n")
    if not state.get("receiver"):
        error("unsupported_client", "Receiver registration requires the live OMP or pi agent slot.")
    allowed = {"inspect": {"terminal_id", "agent_id", "generation"}, "claim": {"terminal_id", "agent_id", "generation", "session_ref", "urgent", "message_ids", "wake"},
               "applied": {"claim_id", "agent_id", "generation", "session_ref", "marker", "content_sha256", "entry_id"},
               "release": {"claim_id", "agent_id", "generation", "session_ref", "marker", "disposition", "evidence"},
               "register": {"session_ref", "client"}}
    if command in allowed and set(data) - allowed[command]: error("invalid_request", "unexpected keyword argument")
    me = {"terminal_id": "term_fake", "agent_id": "agent_fake", "generation": state.get("generation", 1)}
    queued = [m for m in state["messages"] if m.get("state", "queued") == "queued"]
    claims = state.setdefault("claims", [])
    def inspection():
        return {"thresholds": {"idle_minutes": 0, "coalesce_seconds": 0, "wakes_per_hour": 4, "max_hop": 10},
                "role": state.get("role", "main"), "turn_state": "working", "wake_count": 0, "capabilities": [],
                "pending_claims": [{k: c[k] for k in ("claim_id", "agent_id", "generation", "session_ref", "marker", "content_sha256")}
                                   for c in claims if c["state"] == "pending"],
                "urgent": [{"message_id": m["message_id"], "urgency": m["urgency"], "target_message_id": m.get("reply_to"),
                            "thread_id": m["thread_id"]} for m in queued if m.get("urgency")],
                "queued_total": len(queued), "has_action": any(m["kind"] == "action" or m.get("urgency") for m in queued)}
    if command == "register":
        if state.get("session") == "pending": error("native_session_pending")
        if state.get("session") == "invalid" or not str(data.get("session_ref", "")).endswith("/transcript.jsonl"): error("invalid_session")
        out({**inspection(), "agent": {**me, "session_ref": "fake-conversation"}, "bell_directory": os.environ["FAKE_HAM_BELLS"],
             "bell_name": "term_fake"})
    for key in ("agent_id", "generation"):
        if data.get(key) != me[key]: error("stale_session")
    if command == "inspect":
        out(inspection())
    if command == "claim":
        if data.get("wake"): error("wake_unsupported")
        if state.get("role", "main") is None: out({"claim_id": None, "reason": "not_participating", "messages": []})
        rows = queued
        if data.get("urgent"):
            rows = [m for m in queued if m.get("urgency") in data["urgent"] and m["message_id"] in data["message_ids"]]
        if not rows: out({"claim_id": None, "reason": "empty", "messages": []})
        claim_id = str(uuid.uuid4()); marker = "HAM_CLAIM_" + claim_id + "_" + uuid.uuid4().hex
        content = marker + "\\nMailbox: fake bundle\\n" + "".join(
            "\\n--- " + m["message_id"] + " " + marker + " ---\\nFrom mac/blue-owl [" + m["kind"] + (" · " + m["urgency"] if m.get("urgency") else "") + "]\\n> " + m["body"]
            for m in rows)
        for m in rows: m["state"] = "delivering"
        claim = {"claim_id": claim_id, "agent_id": me["agent_id"], "generation": me["generation"], "session_ref": data["session_ref"],
                 "marker": marker, "content": content, "content_sha256": hashlib.sha256(content.encode()).hexdigest(),
                 "ids": [m["message_id"] for m in rows], "state": "pending"}
        claims.append(claim); save()
        out({k: claim[k] for k in ("claim_id", "agent_id", "generation", "session_ref", "marker", "content_sha256")}
            | {"via": "urgent" if data.get("urgent") else "before_agent_start",
               "messages": [{"message_id": m["message_id"], "thread_id": m["thread_id"], "kind": m["kind"], "urgency": m.get("urgency")} for m in rows],
               "message": {"customType": "ham_mailbox", "content": content, "display": True, "details": {"protocol": 1}}})
    claim = next((c for c in claims if c["claim_id"] == data.get("claim_id")), None)
    if claim is None or claim["state"] == "released": error("claim_not_found")
    step = transcript_step(claim, data["session_ref"])
    if command == "applied":
        if step is None: error("journal_unconfirmed")
        if str(step) != data.get("entry_id"): error("invalid_evidence")
        for m in state["messages"]:
            if m["message_id"] in claim["ids"]: m["state"] = "delivered"
        claim["state"] = "applied"; save(); out({"receipts": [{"message_id": i, "state": "delivered"} for i in claim["ids"]]})
    if command == "release":
        if data["disposition"] == "not_applied":
            if step is not None: error("journal_applied")
            for m in state["messages"]:
                if m["message_id"] in claim["ids"]: m["state"] = "queued"
            claim["state"] = "released"; save(); out({"released": len(claim["ids"]), "uncertain": 0})
        claim["unknown"] = True; save(); out({"released": 0, "uncertain": len(claim["ids"])})
    error("invalid_request")
if rest[:2] == ["inbox", "read"]:
    rows = state["messages"]
    if "--message" in rest:
        rows = [r for r in rows if r["message_id"] == flag("--message")]
    elif "--all" not in rest:
        rows = [r for r in rows if r.get("state", "queued") in ("queued", "delivering", "delivered")]
    full = [{"sender": "", "sender_label": "blue-owl", "sender_context": json.dumps({"host": "mac"}), "hop": 0,
             "created_at": 1000.0, "state": "queued", "recipient_terminal_id": "term_fake", **r} for r in rows]
    out({"terminal_id": "term_fake", "messages": full})
log = open(db + ".log", "a")
log.write(json.dumps(rest) + "\\n")
if rest[:2] == ["inbox", "handle"]:
    receipts = []
    for m in state["messages"]:
        if m["message_id"] in flags("--message"):
            m["state"] = "handled"; receipts.append({"message_id": m["message_id"], "state": "handled"})
    save(); out({"receipts": receipts})
if rest[:1] == ["list"]:
    out({"agents": [{"label": "blue-owl"}]})
out({"message_id": str(uuid.uuid4()), "state": "queued"})
`;

export function fakeHam(dir: string): FakeHam {
	const root = path.join(dir, "ham-root");
	fs.mkdirSync(path.join(root, "ham"), { recursive: true });
	fs.writeFileSync(path.join(root, "ham", "__init__.py"), "");
	fs.writeFileSync(path.join(root, "herdr-plugin.toml"), "");
	fs.writeFileSync(path.join(root, "ham", "__main__.py"), MAIN);
	const db = path.join(dir, "fake-ham.json");
	fs.writeFileSync(db, JSON.stringify({ messages: [] }));
	const load = () => JSON.parse(fs.readFileSync(db, "utf8")) as { messages: FakeRow[] } & Record<string, unknown>;
	return {
		root,
		db,
		log: db + ".log",
		rows: () => load().messages,
		add(...rows) {
			const data = load();
			data.messages.push(...rows);
			fs.writeFileSync(db, JSON.stringify(data));
		},
		set(update) {
			fs.writeFileSync(db, JSON.stringify({ ...load(), ...update }));
		},
		runtime: () => (fs.existsSync(db + ".runtime") ? fs.readFileSync(db + ".runtime", "utf8").trim().split("\n").map((line) => JSON.parse(line)) : []),
		state: load,
		calls: () => (fs.existsSync(db + ".log") ? fs.readFileSync(db + ".log", "utf8").trim().split("\n").map((line) => JSON.parse(line) as string[]) : []),
	};
}
