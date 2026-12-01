import type { AgentTool } from "@earendil-works/pi-agent-core";
export interface LsParams {
    path?: string;
    depth?: number;
    showHidden?: boolean;
    limit?: number;
}
/** 列出目录结构：支持层级深度、隐藏文件过滤与条目上限，避免大目录刷屏 */
export declare function createLsTool(cwd: string): AgentTool<LsParams>;
