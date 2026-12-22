/**
 * file-mutation-queue.ts — 同文件写操作串行化队列（工具私有）。
 *
 * 移植自 Pi coding-agent file-mutation-queue.ts（MIT License，
 * https://github.com/earendil-works/pi ，见 ../COMPLIANCE.md）：
 *   - 按「规范化路径」分键：存在的路径用 realpath（符号链接与大小写别名归并），
 *     尚不存在的路径用 resolve 后的词法路径；
 *   - Windows 下大小写不敏感地分键（路径比较说明同 Pi getPathComparisonKey）；
 *   - 注册阶段全局串行化（registrationQueue），保证并发登记顺序确定；
 *   - 失败释放队列、完成后自清理 Map 条目；不同文件的操作仍并行。
 *
 * 与原版的差异（有意收敛）：原版的 withFileMutationQueues 多路径变体服务于
 * Pi 的 edit 工具（候选路径拼写选择）；本任务范围只含 write 单路径写入，
 * 依「存在才抽象」原则只移植单路径核心 withFileMutationQueue。
 *
 * 归属说明：Pi 中此队列由 write 与 edit 共享而居于工具同层；本项目任务边界
 * 只含 write（无第二个真实共享者验证），故留在 write 工具内部，
 * 不提升为 Framework 公共抽象（见 MIGRATION 报告的最小抽象判定）。
 */

import { realpath } from "node:fs/promises";
import { resolve } from "node:path";

const fileMutationQueues = new Map<string, Promise<void>>();
let registrationQueue: Promise<void> = Promise.resolve();

// 一个键，而不是一次查找（路径位于文件之下即 ENOTDIR 时同样没有 realpath）
function isMissingPathError(error: unknown): boolean {
	return (
		typeof error === "object" &&
		error !== null &&
		"code" in error &&
		((error as { code?: unknown }).code === "ENOENT" || (error as { code?: unknown }).code === "ENOTDIR")
	);
}

// 平台大小写：不存在的文件尚无 realpath；Windows 上 a.txt 与 A.txt 必须进同一队列
function getPathComparisonKey(p: string): string {
	const resolvedPath = resolve(p);
	return process.platform === "win32" ? resolvedPath.toLowerCase() : resolvedPath;
}

async function getMutationQueueKey(filePath: string): Promise<string> {
	const resolvedPath = resolve(filePath);
	try {
		return getPathComparisonKey(await realpath(resolvedPath));
	} catch (error) {
		if (isMissingPathError(error)) {
			return getPathComparisonKey(resolvedPath);
		}
		throw error;
	}
}

/**
 * 串行化针对同一文件的变更操作；不同文件仍并行。
 * 操作按登记顺序确定性执行；fn 抛错时队列照常释放并供后续操作进入。
 */
export async function withFileMutationQueue<T>(filePath: string, fn: () => Promise<T>): Promise<T> {
	const registration = registrationQueue.then(async () => {
		const key = await getMutationQueueKey(filePath);
		const currentQueue = fileMutationQueues.get(key) ?? Promise.resolve();

		let releaseNext!: () => void;
		const nextQueue = new Promise<void>((resolveQueue) => {
			releaseNext = resolveQueue;
		});
		const currentQueue0 = currentQueue;
		const chainedQueue = currentQueue0.then(() => nextQueue);
		fileMutationQueues.set(key, chainedQueue);

		return { key, currentQueue: currentQueue0, chainedQueue, releaseNext };
	});
	// 注册队列无论成败都继续推进（某次登记失败不让后续登记永久等待）
	registrationQueue = registration.then(
		() => undefined,
		() => undefined,
	);

	const { key, currentQueue, chainedQueue, releaseNext } = await registration;
	await currentQueue;
	try {
		return await fn();
	} finally {
		releaseNext();
		// 仅在自己仍是队尾时自清理，避免与新登记的操作竞态误删
		if (fileMutationQueues.get(key) === chainedQueue) {
			fileMutationQueues.delete(key);
		}
	}
}
