// Minimal MCP server over stdio (newline-delimited JSON-RPC 2.0), no dependencies.
// Plugins are installed by copying their folder, so nothing can be `npm install`ed at runtime.
import readline from "node:readline";

export type JsonSchema = Record<string, unknown>;

export interface ToolResult {
	text: string;
	isError?: boolean;
}

export interface Tool {
	name: string;
	description: string;
	inputSchema: JsonSchema;
	/** Return text, or `{ text, isError }`. A thrown error becomes an `isError` result. */
	handler(args: Record<string, unknown>, signal: AbortSignal): Promise<string | ToolResult> | string | ToolResult;
}

export interface ServerOptions {
	name: string;
	version: string;
	instructions?: string;
	tools: Tool[];
	/** Called once after the client's `notifications/initialized`. */
	onInitialized?(server: McpServer): void;
	/** Client notifications other than `initialized` and `cancelled` (e.g. `notifications/roots/list_changed`). */
	onNotification?(method: string, params: Record<string, unknown>, server: McpServer): void;
}

export interface McpServer {
	/** Server-to-client request (e.g. `roots/list`). Rejects on a JSON-RPC error or after `timeoutMs`. */
	request(method: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<unknown>;
	/** Capabilities the client sent in `initialize`; undefined before that. agy advertises `roots: { listChanged: true }`. */
	readonly clientCapabilities: Record<string, unknown> | undefined;
}

interface Message {
	jsonrpc: "2.0";
	id?: string | number | null;
	method?: string;
	params?: Record<string, unknown>;
	result?: unknown;
	error?: { code: number; message: string };
}

const DEFAULT_PROTOCOL = "2025-06-18";

export function serveMcp(opts: ServerOptions): McpServer {
	const byName = new Map(opts.tools.map((t) => [t.name, t]));
	const inflight = new Map<string | number, AbortController>();
	const pending = new Map<string, { resolve(v: unknown): void; reject(e: Error): void; timer: NodeJS.Timeout }>();
	let nextId = 0;
	let clientCapabilities: Record<string, unknown> | undefined;
	const send = (msg: unknown): void => {
		process.stdout.write(JSON.stringify(msg) + "\n");
	};
	const reply = (id: string | number, result: unknown) => send({ jsonrpc: "2.0", id, result });
	const fail = (id: string | number, code: number, message: string) => send({ jsonrpc: "2.0", id, error: { code, message } });

	const server: McpServer = {
		request(method, params, timeoutMs = 5000) {
			const id = `srv-${++nextId}`;
			const { promise, resolve, reject } = Promise.withResolvers<unknown>();
			const timer = setTimeout(() => {
				pending.delete(id);
				reject(new Error(`${method}: no response within ${timeoutMs} ms`));
			}, timeoutMs);
			pending.set(id, { resolve, reject, timer });
			send({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) });
			return promise;
		},
		get clientCapabilities() {
			return clientCapabilities;
		},
	};

	const handle = async (msg: Message): Promise<void> => {
		const { id, method, params = {} } = msg;
		if (method === undefined) {
			// Response to one of our server-to-client requests.
			const waiter = id === undefined || id === null ? undefined : pending.get(String(id));
			if (!waiter) return;
			pending.delete(String(id));
			clearTimeout(waiter.timer);
			if (msg.error) waiter.reject(new Error(`${msg.error.code}: ${msg.error.message}`));
			else waiter.resolve(msg.result);
			return;
		}
		if (id === undefined || id === null) {
			if (method === "notifications/cancelled") {
				const target = params.requestId as string | number | undefined;
				if (target !== undefined) inflight.get(target)?.abort();
			} else if (method === "notifications/initialized") {
				opts.onInitialized?.(server);
			} else {
				opts.onNotification?.(method, params, server);
			}
			return;
		}
		switch (method) {
			case "initialize":
				clientCapabilities = (params.capabilities as Record<string, unknown> | undefined) ?? {};
				return reply(id, {
					protocolVersion: typeof params.protocolVersion === "string" ? params.protocolVersion : DEFAULT_PROTOCOL,
					capabilities: { tools: {} },
					serverInfo: { name: opts.name, version: opts.version },
					...(opts.instructions ? { instructions: opts.instructions } : {}),
				});
			case "ping":
				return reply(id, {});
			case "tools/list":
				return reply(id, {
					tools: opts.tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
				});
			case "tools/call": {
				const tool = byName.get(String(params.name));
				if (!tool) return fail(id, -32602, `unknown tool: ${String(params.name)}`);
				const ac = new AbortController();
				inflight.set(id, ac);
				try {
					const out = await tool.handler((params.arguments as Record<string, unknown>) ?? {}, ac.signal);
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
		if (!line.trim()) return;
		let msg: Message;
		try {
			msg = JSON.parse(line) as Message;
		} catch {
			return send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } });
		}
		void handle(msg);
	});
	rl.on("close", () => process.exit(0));
	return server;
}
