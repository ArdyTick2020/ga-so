/**
 * write-core.ts — Write 工具的执行编排（工具私有）。
 *
 * 流程（对齐 Pi write.ts 并保留既有约定）：
 *   路径解析（resolvePath）→ 进入同文件变更队列 → abort 检查 →
 *   递归创建父目录 → abort 检查 → 整档写入 → 写后缓存失效 → abort 检查 → 返回。
 *
 * 本文件只编排一次写入，不做局部编辑（任务书硬边界）；队列算法见
 * ./file-mutation-queue.ts。路径解析与 ReadCache 均复用既有公共能力。
 */

import * as fsp from "node:fs/promises";
import * as path from "node:path";
import type { AgentToolResult } from "@earendil-works/pi-agent-core";
import { resolvePath } from "../../../framework/foundation/fs-utils.ts";
import type { ReadCache } from "../../../framework/foundation/cache.ts";
import type { WriteParams } from "../abc.ts";
import { withFileMutationQueue } from "./file-mutation-queue.ts";

export interface WriteOutcome {
	content: AgentToolResult["content"];
	details: { path: string; bytes: number; lines: number };
}

function describeFsError(file: string, error: unknown, what: string): Error {
	const code = (error as { code?: string })?.code;
	const msg = error instanceof Error ? error.message : String(error);
	if (code === "EACCES" || code === "EPERM") return new Error(`无法${what}（权限不足）: ${file}`);
	if (code === "EISDIR") return new Error(`目标是目录，不能作为档案写入: ${file}`);
	if (code === "ENOTDIR") return new Error(`路径中有分量不是目录: ${file}`);
	if (code === "EEXIST") return new Error(`路径已存在且不是目录: ${file}`);
	if (code === "ENOSPC") return new Error(`磁盘空间不足: ${file}`);
	if (code === "EINVAL" || code === "ERR_INVALID_CHAR" || code === "ERR_INVALID_ARG_VALUE") {
		return new Error(`非法路径: ${JSON.stringify(file)}`);
	}
	return new Error(`${what}失败: ${file}（${code ?? msg}）`);
}

export async function runWrite(
	params: WriteParams,
	cwd: string,
	cache: ReadCache | undefined,
	signal?: AbortSignal,
): Promise<WriteOutcome> {
	if (!params || typeof params.path !== "string" || params.path.trim() === "") {
		throw new Error("path 不可为空（必须为档案路径字串）");
	}
	if (params.path.includes("\0")) {
		throw new Error("非法路径（含 NUL 字节）");
	}
	if (typeof params.content !== "string") {
		throw new Error("content 必须为字串（整档内容）");
	}
	const { content } = params;
	const file = resolvePath(params.path, cwd);
	const dir = path.dirname(file);

	return withFileMutationQueue(file, async () => {
		// 不在 abort 事件监听器中拒绝：那会提前释放变更队列，
		// 而进行中的文件系统操作可能仍会完成（Pi write.ts 原注释要义）。
		// 在每个 await 后检查 signal.aborted，同样能观测中止，
		// 同时保证队列在当前操作落定前保持锁定。
		const throwIfAborted = (): void => {
			if (signal?.aborted) throw new Error("Operation aborted");
		};

		throwIfAborted();

		// 目标若已存在且为目录，明确报错而非裸 EISDIR
		const existing = await fsp.stat(file).catch(() => undefined);
		if (existing?.isDirectory()) {
			throw new Error(`目标是目录，不能作为档案写入: ${file}`);
		}
		throwIfAborted();

		// 父目录存在且为档案时 recursive mkdir 抛 EEXIST/ENOTDIR，在此明确化
		await fsp.mkdir(dir, { recursive: true }).catch((e) => {
			throw describeFsError(dir, e, "创建父目录");
		});
		throwIfAborted();

		await fsp.writeFile(file, content, "utf-8").catch((e) => {
			throw describeFsError(file, e, "写入文件");
		});

		// 落盘后立即失效阅读缓存（置于最终 abort 检查前）：
		// 即使调用方随后在检查点观测到中止而报错，磁盘已变更的事实不变，
		// 缓存绝不能把旧内容继续服务出去（与既有版 invalidate 时机一致）。
		cache?.invalidate(file);

		throwIfAborted();

		const lines = content.split("\n").length;
		const bytes = Buffer.byteLength(content, "utf-8");
		return {
			content: [{ type: "text", text: `已写入 ${file}（${lines} 行，${bytes} 字节）` }],
			details: { path: file, bytes, lines },
		};
	});
}
