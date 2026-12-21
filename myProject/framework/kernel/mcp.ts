import { spawn, type ChildProcess } from "node:child_process";
import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";

export interface McpServerConfig {
	name: string;
	command: string;
	args?: string[];
	env?: Record<string, string>;
}

interface JsonRpcMessage {
	id?: number;
	method?: string;
	params?: any;
	result?: any;
	error?: { message: string };
}

/**
 * 最小 MCP stdio 客户端：initialize → tools/list → tools/call。
 * 只接入工具能力，不实现 resources / prompts。
 */
export class McpClient {
	private proc: ChildProcess;
	private nextId = 1;
	private pending = new Map<number, (msg: JsonRpcMessage) => void>();
	private buffer = "";
	private readonly name: string;

	private constructor(server: McpServerConfig) {
		this.name = server.name;
		this.proc = spawn(server.command, server.args ?? [], {
			stdio: ["pipe", "pipe", "inherit"],
			env: { ...process.env, ...(server.env ?? {}) },
		});
		this.proc.stdout.setEncoding("utf8");
		this.proc.stdout.on("data", (chunk: string) => this.onData(chunk));
	}

	static async connect(server: McpServerConfig): Promise<McpClient> {
		const client = new McpClient(server);
		await client.call("initialize", {
			protocolVersion: "2024-11-05",
			capabilities: {},
			clientInfo: { name: "mini-pi", version: "1.0.0" },
		});
		client.notify("notifications/initialized", {});
		return client;
	}

	private onData(chunk: string): void {
		this.buffer += chunk;
		const lines = this.buffer.split("\n");
		this.buffer = lines.pop() ?? "";
		for (const line of lines) {
			const trimmed = line.trim();
			if (!trimmed) continue;
			try {
				const msg = JSON.parse(trimmed) as JsonRpcMessage;
				if (msg.id !== undefined && this.pending.has(msg.id)) {
					this.pending.get(msg.id)!(msg);
					this.pending.delete(msg.id);
				}
			} catch {
				// 非 JSON 行忽略
			}
		}
	}

	private call(method: string, params: any): Promise<any> {
		const id = this.nextId++;
		return new Promise((resolve, reject) => {
			this.pending.set(id, (msg) => (msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result)));
			this.proc.stdin.write(JSON.stringify({ id, method, params }) + "\n");
		});
	}

	private notify(method: string, params: any): void {
		this.proc.stdin.write(JSON.stringify({ method, params }) + "\n");
	}

	async listTools(): Promise<AgentTool[]> {
		const res = await this.call("tools/list", {});
		const client = this;
		const tools = (res?.tools ?? []) as Array<{ name: string; description?: string; inputSchema?: any }>;
		return tools.map((t) => {
			const remoteName = t.name;
			return {
				name: `mcp_${client.name}_${remoteName}`,
				label: `MCP ${client.name}/${remoteName}`,
				description: `[MCP:${client.name}] ${t.description ?? remoteName}`,
				parameters: t.inputSchema ?? { type: "object", properties: {} },
				async execute(_id, params): Promise<AgentToolResult> {
					const result = await client.call("tools/call", { name: remoteName, arguments: params });
					const content = (result?.content ?? [])
						.filter((c: any) => c.type === "text")
						.map((c: any) => ({ type: "text" as const, text: c.text }));
					return {
						content: content.length ? content : [{ type: "text", text: JSON.stringify(result ?? {}) }],
						details: { mcp: client.name, tool: remoteName, isError: result?.isError === true },
						isError: result?.isError === true,
					};
				},
			} satisfies AgentTool<any>;
		});
	}

	close(): void {
		this.proc.kill();
	}
}

/** 批量连接多个 MCP server，汇总工具；连接失败的 server 跳过并告警 */
export async function connectMcpServers(servers: McpServerConfig[] = []): Promise<{ tools: AgentTool[]; errors: string[] }> {
	const tools: AgentTool[] = [];
	const errors: string[] = [];
	for (const server of servers) {
		try {
			const client = await McpClient.connect(server);
			tools.push(...(await client.listTools()));
		} catch (err) {
			errors.push(`${server.name}: ${(err as Error).message}`);
		}
	}
	return { tools, errors };
}
