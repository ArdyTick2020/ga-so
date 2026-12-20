/**
 * src/stats.ts — 文件汇总（Broot FileSum 等价）。
 *
 * Broot v1.63.0（MIT，© 2018 Canop）src/file_sum/sum_computation.rs：
 *   目录的 size = 其全部后代的递归字节总和；subdirs/files 为递归计数。
 *   关键：仅对「已遍历收集到的子节点」求和 —— 预算裁剪后未展开的子目录，
 *   其汇总为 partial（Broot 的 has_dir_missing_sum）。listf 忠实采用此有限扫描，
 *   不额外全盘扫描磁盘。
 */

import type { FileSum, TreeLine } from "../abc.ts";

/**
 * 后序计算每行的 FileSum。
 * @param lines 扁平 TreeLine 列表（含 parentId）
 * @param childrenOf id -> 直接子节点 id 列表（仅包含已收集的行）
 * @returns id -> FileSum
 */
export function computeSums(
	lines: TreeLine[],
	childrenOf: Map<number, number[]>,
): Map<number, FileSum> {
	const byId = new Map<number, TreeLine>();
	for (const l of lines) byId.set(l.id, l);

	const sums = new Map<number, FileSum>();

	function visit(id: number): FileSum {
		const cached = sums.get(id);
		if (cached) return cached;
		const line = byId.get(id)!;
		// 叶子文件：自身大小计入递归总量
		if (line.type !== "dir" && line.type !== "link") {
			const sum: FileSum = {
				state: "full",
				totalBytes: line.size,
				files: 0,
				subDirs: 0,
				filesRecursive: 1,
				subDirsRecursive: 0,
			};
			sums.set(id, sum);
			return sum;
		}
		if (line.type === "link") {
			// 链接到文件：按文件计；链接到目录：按目录计（此处仅当其被当作叶子处理时）
			const sum: FileSum = {
				state: "full",
				totalBytes: line.size,
				files: 0,
				subDirs: 0,
				filesRecursive: 1,
				subDirsRecursive: 0,
			};
			sums.set(id, sum);
			return sum;
		}
		const kids = childrenOf.get(id) ?? [];
		let totalBytes = 0;
		let filesRecursive = 0;
		let subDirsRecursive = 0;
		let directFiles = 0;
		let directDirs = 0;
		for (const cid of kids) {
			const cs = visit(cid);
			totalBytes += cs.totalBytes;
			filesRecursive += cs.filesRecursive;
			subDirsRecursive += cs.subDirsRecursive;
			const child = byId.get(cid)!;
			if (child.type === "dir" || child.type === "link") directDirs++;
			else directFiles++;
		}
		const full = line.unlisted === 0 && !line.hasError;
		const sum: FileSum = {
			state: full ? "full" : "partial",
			totalBytes,
			files: directFiles,
			subDirs: directDirs,
			// 递归计数 = 各子节点递归计数之和（直接文件/子目录已包含其中，避免重复累加）
			filesRecursive,
			subDirsRecursive,
		};
		sums.set(id, sum);
		return sum;
	}

	for (const l of lines) {
		if (!sums.has(l.id)) visit(l.id);
	}
	return sums;
}
