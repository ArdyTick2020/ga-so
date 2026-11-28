import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";
import { TrustStore } from "./trust.ts";

/** 会改动系统状态、需要信任放行的工具名 */
const MUTATING = new Set(["write", "edit", "bash"]);

export interface ToolRunnerOptions {
	cwd: string;
	trust: TrustStore;
	confirm: (msg: string) => Promise<boolean>;
	/** 单个工具执行超时（毫秒），默认 60s；bash 由自身参数控制 */
	defaultTimeoutMs?: number;
}

/** 给工具包一层：信任闸门 + 执行超时控制 */
export function wrapTool(tool: AgentTool<any>, opts: ToolRunnerOptions): AgentTool<any> {
	const timeoutMs = opts.defaultTimeoutMs ?? 60_000;
	const mutating = MUTATING.has(tool.name);

	return {
		...tool,
		async execute(toolCallId, params, signal, onUpdate): Promise<AgentToolResult> {
			if (mutating) {
				const allowed = await opts.trust.ensureTrusted(opts.cwd, opts.confirm);
				if (!allowed) {
					return {
						content: [{ type: "text", text: `目录未被信任，工具 ${tool.name} 已被拦截。` }],
						details: { blocked: true },
						isError: true,
					};
				}
			}

			const ac = new AbortController();
			const timeout = setTimeout(() => ac.abort(new Error(`工具 ${tool.name} 执行超时（${timeoutMs}ms）`)), timeoutMs);
			const onAbort = () => ac.abort();
			signal?.addEventListener("abort", onAbort);

			try {
				return await tool.execute(toolCallId, params, ac.signal, onUpdate);
			} finally {
				clearTimeout(timeout);
				signal?.removeEventListener("abort", onAbort);
			}
		},
	};
}
