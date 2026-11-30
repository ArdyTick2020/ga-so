import type { AgentTool } from "@earendil-works/pi-agent-core";
export interface BashParams {
    command: string;
    timeout?: number;
    description?: string;
}
export interface BashDetails {
    exitCode: number | null;
    durationMs: number;
    stdout: string;
    stderr: string;
}
/** 执行 shell 命令，合并输出返回；超时或退出码非 0 视为错误 */
export declare function createBashTool(cwd: string): AgentTool<BashParams, BashDetails>;
