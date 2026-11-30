import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { ReadCache } from "../cache.ts";
export interface EditParams {
    path: string;
    oldText: string;
    newText: string;
    replaceAll?: boolean;
}
/** 精确字符串替换；默认要求唯一匹配，避免误改 */
export declare function createEditTool(cwd: string, cache?: ReadCache): AgentTool<EditParams>;
