import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { ReadCache } from "../../../other/foundation/cache.ts";
import { createReadTool } from "./read.ts";
import { createWriteTool } from "./write.ts";
import { createEditTool } from "./edit.ts";
import { createBashTool } from "./bash.ts";
import { createLsTool } from "./ls.ts";
import { createGrepTool } from "./grep.ts";

export { createReadTool, createWriteTool, createEditTool, createBashTool, createLsTool, createGrepTool };

/** 基础工具集：read / write / edit / ls / grep / bash 六个 */
export function createCodingTools(cwd: string, cache?: ReadCache): AgentTool<any>[] {
	return [
		createReadTool(cwd, cache) as AgentTool<any>,
		createWriteTool(cwd, cache) as AgentTool<any>,
		createEditTool(cwd, cache) as AgentTool<any>,
		createLsTool(cwd) as AgentTool<any>,
		createGrepTool(cwd) as AgentTool<any>,
		createBashTool(cwd) as AgentTool<any>,
	];
}
