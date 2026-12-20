/**
 * src/sort.ts — Listf 排序比较器（Broot Sort 等价）。
 *
 * Broot v1.63.0（MIT，© 2018 Canop）src/tree/sort.rs 定义：
 *   None          —— 仅按名称（不强制目录优先）
 *   Count/Date/Size —— 仅显示一层（prevent_deep_display），按对应指标排序
 *   TypeDirsFirst / TypeDirsLast —— 目录/文件分组，组内按名称
 * 默认是按名称的整树（None）。
 */

import type { SortComparator, SortKey, TreeLine } from "../abc.ts";

function isDir(l: TreeLine): boolean {
	return l.type === "dir";
}

function byName(a: TreeLine, b: TreeLine): number {
	return a.name.toLowerCase().localeCompare(b.name.toLowerCase());
}

function dirsGroupFirst(a: TreeLine, b: TreeLine, dirsFirst: boolean): number {
	const ad = isDir(a);
	const bd = isDir(b);
	if (ad !== bd) return dirsFirst ? (ad ? -1 : 1) : ad ? 1 : -1;
	return byName(a, b);
}

export function makeComparator(key: SortKey): SortComparator {
	switch (key) {
		case "name":
			return { key, compare: (a, b) => byName(a, b) };
		case "typeDirsFirst":
			return { key, compare: (a, b) => dirsGroupFirst(a, b, true) };
		case "typeDirsLast":
			return { key, compare: (a, b) => dirsGroupFirst(a, b, false) };
		case "count":
			return {
				key,
				compare: (a, b) =>
					(b.sum?.filesRecursive ?? 0) - (a.sum?.filesRecursive ?? 0) || byName(a, b),
			};
		case "date":
			return { key, compare: (a, b) => (b.mtime || 0) - (a.mtime || 0) || byName(a, b) };
		case "size":
			return {
				key,
				compare: (a, b) =>
					(b.sum?.totalBytes ?? b.size ?? 0) - (a.sum?.totalBytes ?? a.size ?? 0) || byName(a, b),
			};
	}
}
