import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";
import { TrustStore } from "../../other/foundation/trust.ts";

/** 会改动系统状态、需要信任放行的工具名 */
const MUTATING = new Set(["write", "edit", "bash"]);
const TRANSIENT_TOOL_ERR_RE = /\b(EAGAIN|EBUSY|EMFILE|ENFILE|ETIMEDOUT|ECONNRESET|EPIPE|temporarily unavailable)\b/i;

export interface ToolRunnerOptions {
	cwd: string;
	trust: TrustStore;
	confirm: (msg: string) => Promise<boolean>;
	/** 单个工具执行超时（毫秒），默认 60s；bash 由自身参数控制 */
	defaultTimeoutMs?: number;
	/** 可选工具执行记录回调（用于任务检查点与 AI 执行日志） */
	onToolDone?: (toolName: string, params: Record<string, unknown>, ok: boolean, errorText?: string) => void;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
	return new Promise((resolve) => {
		if (signal?.aborted) {
			resolve();
			return;
		}
		const t = setTimeout(resolve, ms);
		signal?.addEventListener(
			"abort",
			() => {
				clearTimeout(t);
				resolve();
			},
			{ once: true },
		);
	});
}

function extractResultText(res: AgentToolResult<any>): string {
	return (res.content ?? [])
		.filter((b: any) => b?.type === "text" && typeof b.text === "string")
		.map((b: any) => b.text)
		.join("\n");
}

/** 给工具包一层：信任闸门 + 执行超时控制 + 瞬态异常容错恢复 */
export function wrapTool(tool: AgentTool<any>, opts: ToolRunnerOptions): AgentTool<any> {
	const timeoutMs = opts.defaultTimeoutMs ?? 60_000;
	const mutating = MUTATING.has(tool.name);
	const maxTransientRetries = mutating ? 0 : 2;

	return {
		...tool,
		async execute(toolCallId, params, signal, onUpdate): Promise<AgentToolResult> {
			if (mutating) {
				const allowed = await opts.trust.ensureTrusted(opts.cwd, opts.confirm);
				if (!allowed) {
					const errMsg = `目录未被信任，工具 ${tool.name} 已被拦截。`;
					opts.onToolDone?.(tool.name, params ?? {}, false, errMsg);
					return {
						content: [{ type: "text", text: errMsg }],
						details: { blocked: true, recoverable: false },
						isError: true,
					};
				}
			}

			let attempt = 0;
			while (true) {
				const ac = new AbortController();
				const timeout = setTimeout(
					() => ac.abort(new Error(`工具 ${tool.name} 执行超时（${timeoutMs}ms）`)),
					timeoutMs,
				);
				const onAbort = () => ac.abort(signal?.reason);
				signal?.addEventListener("abort", onAbort, { once: true });

				try {
					const res = await tool.execute(toolCallId, params, ac.signal, onUpdate);
					const isErr = Boolean((res as any)?.isError);
					const errText = isErr ? extractResultText(res) : undefined;
					if (isErr && !signal?.aborted && attempt < maxTransientRetries && TRANSIENT_TOOL_ERR_RE.test(errText || "")) {
						attempt += 1;
						await sleep(250 * attempt, signal);
						continue;
					}
					opts.onToolDone?.(tool.name, params ?? {}, !isErr, errText);
					return res;
				} catch (err) {
					if (signal?.aborted) {
						throw err;
					}
					const msg = err instanceof Error ? err.message : String(err);
					if (attempt < maxTransientRetries && TRANSIENT_TOOL_ERR_RE.test(msg)) {
						attempt += 1;
						await sleep(250 * attempt, signal);
						continue;
					}
					opts.onToolDone?.(tool.name, params ?? {}, false, msg);
					return {
						content: [
							{
								type: "text",
								text: `工具 ${tool.name} 执行异常（可恢复）：${msg}。请检查参数或换用其他方法继续推进任务。`,
							},
						],
						details: { recoverable: true, toolName: tool.name, error: msg },
						isError: true,
					};
				} finally {
					clearTimeout(timeout);
					signal?.removeEventListener("abort", onAbort);
				}
			}
		},
	};
}
