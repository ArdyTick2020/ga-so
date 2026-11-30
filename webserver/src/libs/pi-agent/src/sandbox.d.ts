import type { AgentTool } from "@earendil-works/pi-agent-core";
/** 判断 target 是否位于 root 之内（含 root 自身） */
export declare function isInside(root: string, target: string): boolean;
/** 越界时抛错，由工具调用链把错误回传给模型 */
export declare function assertInside(root: string, target: string, label?: string): void;
/**
 * 校验 shell 命令：拒绝上跳与指向工作区外的绝对路径。
 * 这只是启发式拦截，目标是挡住"顺手 cd .. 看别的目录"这类越界。
 */
export declare function assertCommandInside(root: string, command: string): void;
/**
 * 给工具套上沙箱校验：路径参数与 bash 命令先检查，再交给原工具执行
 * @param tools 原始工具列表
 * @param root 允许访问的根目录
 * @returns 带校验的工具列表
 */
export declare function guardToolsSandbox(tools: AgentTool<any>[], root: string): AgentTool<any>[];
