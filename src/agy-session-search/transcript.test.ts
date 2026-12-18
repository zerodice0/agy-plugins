import { describe, expect, test } from "bun:test";
import { arg, step } from "./fixtures.ts";
import { callSummary, TranscriptParser, userPrompt } from "./transcript.ts";

function parse(id: string, steps: unknown[]) {
	const p = new TranscriptParser(id);
	for (const s of steps) p.feed(JSON.stringify(s));
	return p.finish().chunks;
}

describe("transcript extraction", () => {
	test("indexes real prompts and model text, not injected messages, system steps or thinking", () => {
		step.reset();
		const chunks = parse("c1", [
			step.user("Why does the quartz scheduler skip runs?"),
			step.system("Stop hook blocked termination: injected-secret-reminder", "SYSTEM_SDK"),
			step.user("hook-injected-user-message zebra", "SYSTEM_SDK"),
			step.model("The scheduler skips runs when the clock jumps.", undefined, "private-thinking-text"),
			step.system("system-note-should-not-appear"),
		]);
		expect(chunks).toHaveLength(1);
		const text = chunks[0].text;
		expect(text).toContain("사용자: Why does the quartz scheduler skip runs?");
		expect(text).toContain("어시스턴트: The scheduler skips runs when the clock jumps.");
		for (const leaked of ["injected-secret-reminder", "zebra", "private-thinking-text", "system-note", "ADDITIONAL_METADATA", "USER_REQUEST"]) expect(text).not.toContain(leaked);
		expect(chunks[0]).toMatchObject({ entry: "0", hasDialogue: true, kind: "turn" });
	});

	test("a turn per prompt; tool calls become name, key argument and first result line", () => {
		step.reset();
		const chunks = parse("c1", [
			step.user("first question about the config"),
			step.model(undefined, [{ name: "run_command", args: { CommandLine: arg("grep -rn timeout src/") } }, { name: "read_file", args: { Path: arg("/work/app/config.toml") } }]),
			step.result("src/net.ts:12: const timeout = 30"),
			step.result("[server]\nport = 8080"),
			step.model("Found it."),
			step.user("second question"),
			step.model("Second answer."),
		]);
		expect(chunks.map((c) => c.entry)).toEqual(["0", "5"]);
		expect(chunks[0].text).toContain("[run_command] grep -rn timeout src/\n→ src/net.ts:12: const timeout = 30");
		expect(chunks[0].text).toContain("[read_file] /work/app/config.toml\n→ [server]");
		expect(chunks[0].text).not.toContain("Created At");
		expect(chunks[0].text).not.toContain("port = 8080");
		expect(chunks[1].text).not.toContain("grep");
	});

	test("same text in two conversations stays two chunks; tool-only turns are not embeddable", () => {
		step.reset();
		const steps = [step.user("identical question text"), step.model("identical answer text")];
		expect(parse("a", steps)[0].id).not.toBe(parse("b", steps)[0].id);
		step.reset();
		const toolOnly = parse("a", [step.system("x"), step.model(undefined, [{ name: "run_command", args: { CommandLine: arg("ls /nowhere-special") } }])]);
		expect(toolOnly).toHaveLength(0);
	});

	test("skips a half-written last line and keeps the rest", () => {
		step.reset();
		const p = new TranscriptParser("c");
		p.feed(JSON.stringify(step.user("complete question here")));
		p.feed('{"step_index":1,"source":"MODEL","type":"PLANNER_RESP');
		expect(p.finish().chunks[0].text).toContain("complete question here");
	});

	test("helpers", () => {
		expect(userPrompt("<USER_REQUEST>\nhello\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nx\n</ADDITIONAL_METADATA>")).toBe("hello");
		expect(userPrompt("plain text\n<USER_SETTINGS_CHANGE>changed</USER_SETTINGS_CHANGE>")).toBe("plain text");
		expect(callSummary("call_mcp_tool", { ServerName: arg("my-server"), ToolName: arg("do_it") })).toBe("my-server do_it");
	});
});
