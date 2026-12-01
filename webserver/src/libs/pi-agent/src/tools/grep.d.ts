import type { AgentTool } from "@earendil-works/pi-agent-core";
export interface GrepParams {
    pattern: string;
    path?: string;
    glob?: string;
    ignoreCase?: boolean;
    context?: number;
    maxResults?: number;
}
/** 在工作区文件内按正则或关键词检索，返回带相对路径与精确行号的结果 */
export declare function createGrepTool(cwd: string): AgentTool<GrepParams>;
