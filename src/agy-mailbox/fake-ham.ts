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
}

const MAIN = `
import json, os, sys, uuid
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
		calls: () => (fs.existsSync(db + ".log") ? fs.readFileSync(db + ".log", "utf8").trim().split("\n").map((line) => JSON.parse(line) as string[]) : []),
	};
}
