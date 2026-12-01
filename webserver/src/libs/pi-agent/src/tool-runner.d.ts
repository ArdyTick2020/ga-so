import type { AgentTool } from "@earendil-works/pi-agent-core";
import { TrustStore } from "./trust.ts";
export interface ToolRunnerOptions {
    cwd: string;
    trust: TrustStore;
    confirm: (msg: string) => Promise<boolean>;
    /** 单个工具执行超时（毫秒），默认 60s；bash 由自身参数控制 */
    defaultTimeoutMs?: number;
    /** 可选工具执行记录回调（用于任务检查点与 AI 执行日志） */
    onToolDone?: (toolName: string, params: Record<string, unknown>, ok: boolean, errorText?: string) => void;
}
/** 给工具包一层：信任闸门 + 执行超时控制 + 瞬态异常容错恢复 */
export declare function wrapTool(tool: AgentTool<any>, opts: ToolRunnerOptions): AgentTool<any>;
