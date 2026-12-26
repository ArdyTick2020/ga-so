/**
 * 沙箱：限制工具只能访问指定根目录及其子目录。
 *
 * 说明：这是"路径级"约束——read / write / edit 的 path 参数与 bash 命令里出现的
 * 绝对路径、`..` 片段都会被校验；它不能代替操作系统级隔离，但可以拦住
 * 模型常见的越界尝试（向上读父目录、改仓库其它文件）。
 */
import * as fs from "node:fs";
import * as path from "node:path";
import type { AgentTool } from "@earendil-works/pi-agent-core";

/** 会被校验路径的参数名：四件套里只有这三个键可能指向文件系统 */
const PATH_KEYS = ["path", "file", "cwd"];

/** 判断 target 是否位于 root 之内（含 root 自身） */
export function isInside(root: string, target: string): boolean {
	const relative = path.relative(root, target);
	return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

/** 越界时抛错，由工具调用链把错误回传给模型 */
export function assertInside(root: string, target: string, label = "路径"): void {
	const abs = path.resolve(root, target);
	if (!isInside(root, abs)) {
		throw new Error(`${label}超出工作区范围: ${target}（允许范围: ${root}）`);
	}
	// 符号链接复核：路径已存在时展开真实目标再校验一层，
	// 防止"工作区内软链指向区外文件"的绕过（词法校验看不见目标）。
	try {
		const realTarget = fs.realpathSync(abs);
		const realRoot = fs.realpathSync(path.resolve(root));
		if (!isInside(realRoot, realTarget)) {
			throw new Error(`${label}超出工作区范围: ${target}（允许范围: ${root}，真实目标: ${realTarget}）`);
		}
	} catch (e) {
		if (e instanceof Error && e.message.includes("允许范围")) throw e;
		// 不存在/无权限实路径解析时按词法结论放行（后续工具自身会报不存在）
	}
}


/** 从命令里提取可能是绝对路径的片段 */
function absoluteTokens(command: string): string[] {
	const tokens: string[] = [];
	const pattern = /(?:[A-Za-z]:[\\/][^\s"';|&<>]*|\/(?:[^\s"';|&<>]+))/g;
	let match: RegExpExecArray | null = pattern.exec(command);
	while (match) {
		tokens.push(match[0]);
		match = pattern.exec(command);
	}
	return tokens;
}

/**
 * 校验 shell 命令：拒绝上跳与指向工作区外的绝对路径。
 * 这只是启发式拦截，目标是挡住"顺手 cd .. 看别的目录"这类越界。
 */
export function assertCommandInside(root: string, command: string): void {
	if (/(^|[\s"'=;|&(])\.\.([\\/]|[\s"'=;|&)]|$)/.test(command)) {
		throw new Error(`命令包含上级目录引用，超出工作区范围: ${command}`);
	}
	if (/(^|[\s"'=;|&(])~([\\/]|[\s"'=;|&)]|$)/.test(command)) {
		throw new Error(`命令包含用户主目录引用，超出工作区范围: ${command}`);
	}
	for (const token of absoluteTokens(command)) {
		if (token.startsWith("/") && !/^\/[A-Za-z]$/.test(token)) {
			// POSIX 绝对路径；Windows 上仅在确实存在该路径时才校验
			if (process.platform !== "win32") assertInside(root, token, "命令路径");
			continue;
		}
		assertInside(root, token, "命令路径");
	}
}

/**
 * 给工具套上沙箱校验：路径参数与 bash 命令先检查，再交给原工具执行
 * @param tools 原始工具列表
 * @param root 允许访问的根目录
 * @returns 带校验的工具列表
 */
export function guardToolsSandbox(tools: AgentTool<any>[], root: string): AgentTool<any>[] {
	const normalizedRoot = path.resolve(root);
	return tools.map((tool) => ({
		...tool,
		async execute(id: string, params: Record<string, unknown>, signal?: AbortSignal, onUpdate?: unknown) {
			if (params && typeof params === "object") {
				for (const key of PATH_KEYS) {
					const value = params[key];
					if (typeof value === "string" && value.trim()) {
						assertInside(normalizedRoot, value.trim(), `${key} `);
					}
				}
				if (tool.name === "bash" && typeof params.command === "string") {
					assertCommandInside(normalizedRoot, params.command);
				}
			}
			return (tool.execute as any)(id, params, signal, onUpdate);
		},
	}));
}
