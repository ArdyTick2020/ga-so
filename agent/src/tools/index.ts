import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { ReadCache } from "../cache.ts";
import { createReadTool } from "./read.ts";
import { createWriteTool } from "./write.ts";
import { createEditTool } from "./edit.ts";
import { createBashTool } from "./bash.ts";

/** 最小工具集：read / write / edit / bash 四个 */
export function createCodingTools(cwd: string, cache?: ReadCache): AgentTool<any>[] {
	return [
		createReadTool(cwd, cache) as AgentTool<any>,
		createWriteTool(cwd, cache) as AgentTool<any>,
		createEditTool(cwd, cache) as AgentTool<any>,
		createBashTool(cwd) as AgentTool<any>,
	];
}
