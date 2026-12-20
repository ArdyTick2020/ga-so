/**
 * src/git.ts — Git 文件状态（Broot LineGitStatus 等价）。
 *
 * Broot v1.63.0（MIT，© 2018 Canop）在 src/git/status_computer.rs 通过 gix crate
 * 计算每行状态，并聚合到祖先目录。此处用 `git` CLI 取得等价语义：
 *   git status --porcelain=v1 -uall --ignored=matching
 * 解析双字符状态码 (X=index/staged, Y=worktree)，按 git 约定拆分工作区/暂存区，
 * 再向上聚合到每个祖先目录（目录含任一子项状态即继承）。
 */

import { execFileSync } from "child_process";
import * as fs from "fs";
import * as path from "path";
import type { LineGitStatus } from "../abc.ts";

export interface GitStatusIndex {
	repoRoot: string;
	/** relPath(相对 repoRoot) -> status */
	byPath: Map<string, LineGitStatus>;
}

const EMPTY: LineGitStatus = {
	untracked: false,
	modifiedWorktree: false,
	modifiedStaged: false,
	deletedWorktree: false,
	deletedStaged: false,
	renamed: false,
	conflicted: false,
	ignored: false,
};

/** 向上查找 git 仓库根（含 .git） */
export function findGitRepoRoot(start: string): string | null {
	let dir = path.resolve(start);
	for (;;) {
		if (fs.existsSync(path.join(dir, ".git"))) return dir;
		const parent = path.dirname(dir);
		if (parent === dir) return null;
		dir = parent;
	}
}

function orStatus(a: LineGitStatus, b: LineGitStatus): LineGitStatus {
	return {
		untracked: a.untracked || b.untracked,
		modifiedWorktree: a.modifiedWorktree || b.modifiedWorktree,
		modifiedStaged: a.modifiedStaged || b.modifiedStaged,
		deletedWorktree: a.deletedWorktree || b.deletedWorktree,
		deletedStaged: a.deletedStaged || b.deletedStaged,
		renamed: a.renamed || b.renamed,
		conflicted: a.conflicted || b.conflicted,
		ignored: a.ignored || b.ignored,
	};
}

/** 运行 git status，构建按路径（含祖先目录聚合）的状态索引 */
export function computeGitStatus(repoRoot: string): GitStatusIndex {
	const byPath = new Map<string, LineGitStatus>();
	let raw: string;
	try {
		raw = execFileSync(
			"git",
			["-C", repoRoot, "status", "--porcelain=v1", "-uall", "--ignored=matching"],
			{ encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
		);
	} catch {
		return { repoRoot, byPath };
	}

	for (const line of raw.split(/\r?\n/)) {
		if (line.length < 4) continue;
		const x = line[0];
		const y = line[1];
		const rest = line.slice(3);
		// 处理重命名 "old -> new"
		let rel: string;
		let renamed = false;
		if (x === "R" || y === "R") {
			const idx = rest.indexOf(" -> ");
			rel = idx >= 0 ? rest.slice(idx + 4) : rest;
			renamed = true;
		} else {
			rel = rest;
		}
		const st: LineGitStatus = {
			untracked: x === "?" && y === "?",
			modifiedWorktree: y === "M",
			modifiedStaged: x === "M",
			deletedWorktree: y === "D",
			deletedStaged: x === "D",
			renamed,
			conflicted: x === "U" || y === "U" || (x === "A" && y === "A") || (x === "D" && y === "D"),
			ignored: x === "!" && y === "!",
		};
		const prev = byPath.get(rel) || { ...EMPTY };
		byPath.set(rel, orStatus(prev, st));
		// 向上聚合到祖先目录
		const parts = rel.split("/");
		for (let i = parts.length - 1; i >= 1; i--) {
			const pdir = parts.slice(0, i).join("/");
			const before = byPath.get(pdir) || { ...EMPTY };
			byPath.set(pdir, orStatus(before, st));
		}
	}
	return { repoRoot, byPath };
}

/** 取得某相对路径的 git 状态（未跟踪/忽略等）；无则返回 null */
export function statusFor(index: GitStatusIndex, relPath: string): LineGitStatus | null {
	const st = index.byPath.get(relPath);
	if (!st) return null;
	if (
		!st.untracked &&
		!st.modifiedWorktree &&
		!st.modifiedStaged &&
		!st.deletedWorktree &&
		!st.deletedStaged &&
		!st.renamed &&
		!st.conflicted &&
		!st.ignored
	) {
		return null;
	}
	return st;
}
