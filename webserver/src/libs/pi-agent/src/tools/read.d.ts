import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { ReadCache } from "../cache.ts";
export interface ReadParams {
    path: string;
    offset?: number;
    limit?: number;
}
export interface ReadToolOptions {
    /** 开启后在同一未裁剪上下文中拦截完全相同的重复读取，防止死循环爆窗 */
    dedupInContext?: boolean;
}
/** 与源码语义一致：带行号返回，便于 edit 精准定位 */
export declare function createReadTool(cwd: string, cache?: ReadCache, options?: ReadToolOptions): AgentTool<ReadParams>;
