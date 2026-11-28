import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { ReadCache } from "../cache.ts";
/** 最小工具集：read / write / edit / bash 四个 */
export declare function createCodingTools(cwd: string, cache?: ReadCache): AgentTool<any>[];
