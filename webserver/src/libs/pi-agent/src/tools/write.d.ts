import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { ReadCache } from "../cache.ts";
export interface WriteParams {
    path: string;
    content: string;
}
export declare function createWriteTool(cwd: string, cache?: ReadCache): AgentTool<WriteParams>;
