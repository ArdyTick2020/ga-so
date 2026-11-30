import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { ReadCache } from "../cache.ts";
export interface ReadParams {
    path: string;
    offset?: number;
    limit?: number;
}
/** 与源码语义一致：带行号返回，便于 edit 精准定位 */
export declare function createReadTool(cwd: string, cache?: ReadCache): AgentTool<ReadParams>;
