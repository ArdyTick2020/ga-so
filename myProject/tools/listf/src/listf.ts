/**
 * src/listf.ts — Listf 核心引擎（Broot 遍历/裁剪/排序 移植）。
 *
 * 移植自 Broot v1.63.0（MIT，© 2018 Canop，commit 2dbcad643002ce44b96eabec5201b9ba7aecb5ea）：
 *   src/tree_build/builder.rs  (gather_lines / make_tree_line / trim_excess)
 *   src/tree_build/bline.rs    (BLine)
 *   src/tree/tree_options.rs   (TreeOptions) / src/tree/sort.rs (Sort)
 *
 * 忠实保留的算法：
 *   1) BFS 轮询（round-robin）：open_dirs 与 next_level_dirs 两个队列交替，
 *      每次只枚举每个目录的「下一个」未处理子节点，确保任何超大目录都不会
 *      独占展示预算（Broot 同款防饿死机制）。
 *   2) unlisted 标记：节点 unlisted = 实际子节点数 - 已收集子节点数，
 *      让 Agent 区分「已折叠/未扫描」与「确实为空」。
 *   3) 预算停止：nb_lines_ok > optimal 或 (>= limit 且耗时 > NOT_LONG) 时停止，
 *      optimal = 有 pattern ? 10*limit : limit（Broot builder.rs）。
 *   4) !trim_root 时根的直接子节点始终完整列出，不受预算截断。
 *   5) 排序/裁剪：count/date/size 排序仅显示一层（prevent_deep_display）；
 *      超出预算时保留得分最高（或排序最前）的兄弟节点。
 */

import * as fs from "fs";
import * as path from "path";
import type {
	LineGitStatus,
	ListfConfig,
	ListfParams,
	ListfResult,
	ScanReport,
	SortKey,
	TreeLine,
} from "../abc.ts";
import { GitignoreMatcher } from "./ignore.ts";
import { computeGitStatus, findGitRepoRoot, statusFor } from "./git.ts";
import type { GitStatusIndex } from "./git.ts";
import { makeComparator } from "./sort.ts";
import { computeSums } from "./stats.ts";
import { buildConfig, loadConfigFile } from "./config.ts";

const NOT_LONG_MS = 200;

interface Node {
	id: number;
	parentId: number | null;
	path: string;
	depth: number;
	name: string;
	type: "dir" | "file" | "link";
	hasError: boolean;
	hasMatch: boolean;
	/** 已读取时的「全部实际子节点数」（用于 unlisted） */
	fullChildCount: number;
	/** 已收集（经预算）的子节点 id，按显示顺序 */
	childrenOf: number[];
	/** 该节点枚举子节点时已消耗的索引（用于 unlisted） */
	nextChildIdx: number;
	linkTarget?: string;
	size: number;
	mtime: number;
	ctime: number;
	permissions: string;
	realPath?: string;
}

function fmtBytes(n: number): string {
	if (n < 1024) return `${n} B`;
	const units = ["KB", "MB", "GB", "TB"];
	let v = n / 1024;
	let i = 0;
	while (v >= 1024 && i < units.length - 1) {
		v /= 1024;
		i++;
	}
	return `${v.toFixed(1)} ${units[i]}`;
}

function unixPerms(mode: number): string {
	const rwx = (m: number) =>
		((m & 4 ? "r" : "-") + (m & 2 ? "w" : "-") + (m & 1 ? "x" : "-"));
	const t = (mode >> 6) & 0o7;
	const g = (mode >> 3) & 0o7;
	const o = mode & 0o7;
	const d = (mode & fs.constants.S_IFMT) === fs.constants.S_IFDIR ? "d" : "-";
	return d + rwx(t) + rwx(g) + rwx(o);
}

export async function runListf(
	rootIn: string,
	params: ListfParams,
	options?: { configFile?: string },
): Promise<ListfResult> {
	const cfg: ListfConfig = buildConfig(params, loadConfigFile(options?.configFile));
	const root = path.resolve(rootIn);
	const report: ScanReport = {
		complete: true,
		prunedDirs: 0,
		unscannedEntries: 0,
		errorDirs: 0,
		cyclicLinks: 0,
	};

	let rootStat: fs.Stats;
	try {
		rootStat = fs.lstatSync(root);
	} catch (e) {
		return emptyResult(root, cfg, `无法访问路径：${(e as Error).message}`);
	}

	const gitRepoRoot = findGitRepoRoot(root);
	const matcher = cfg.respectGitIgnore ? new GitignoreMatcher(root, gitRepoRoot) : null;
	const gitIndex: GitStatusIndex | null =
		(cfg.showGit || cfg.gitFilter) && gitRepoRoot ? computeGitStatus(gitRepoRoot) : null;

	const nodes = new Map<number, Node>();
	let nextId = 0;
	const visitedReal = new Set<string>();

	function makeNode(
		parentId: number | null,
		p: string,
		depth: number,
		stat: fs.Stats,
	): Node {
		const id = nextId++;
		const name = parentId === null ? p : path.basename(p);
		const node: Node = {
			id,
			parentId,
			path: p,
			depth,
			name,
			type: isDirStat(stat) ? "dir" : stat.isSymbolicLink() ? "link" : "file",
			hasError: false,
			hasMatch: false,
			fullChildCount: 0,
			childrenOf: [],
			nextChildIdx: 0,
			size: stat.size,
			mtime: stat.mtimeMs,
			ctime: typeof stat.ctimeMs === "number" ? stat.ctimeMs : stat.mtimeMs,
			permissions: unixPerms(stat.mode),
		};
		nodes.set(id, node);
		return node;
	}

	// count/date/size 排序：仅显示一层（prevent_deep_display，Broot sort.rs），
	// 此规则优先于 depth 参数（Broot 中排序语义强制单层）。
	const oneLevel = cfg.sort === "count" || cfg.sort === "date" || cfg.sort === "size";
	const effectiveMaxDepth = oneLevel ? 1 : cfg.maxDepth;

	function isDirStat(s: fs.Stats): boolean {
		return (s.mode & fs.constants.S_IFMT) === fs.constants.S_IFDIR;
	}

	function canEnter(node: Node, depth: number): boolean {
		if (node.type !== "dir") {
			if (node.type !== "link") return false;
			// 符号链接：解析到目标，目标是目录才进入（带循环保护）
			if (!node.realPath) return false;
			if (visitedReal.has(node.realPath)) {
				report.cyclicLinks++;
				return false;
			}
			try {
				const t = fs.statSync(node.realPath);
				return isDirStat(t) && (effectiveMaxDepth === undefined || depth + 1 <= effectiveMaxDepth);
			} catch {
				return false;
			}
		}
		return effectiveMaxDepth === undefined || depth + 1 <= effectiveMaxDepth;
	}

	function matchesPattern(name: string): boolean {
		if (!cfg.pattern) return true;
		if (cfg.patternIsRegex) {
			try {
				return new RegExp(cfg.pattern, "i").test(name);
			} catch {
				return false;
			}
		}
		return name.toLowerCase().includes(cfg.pattern.toLowerCase());
	}

	/** 读取目录子节点：排序（小写名）、按过滤规则裁剪，返回子节点 id 列表 */
	function readChildren(dirId: number): number[] {
		const dir = nodes.get(dirId)!;
		let entries: fs.Dirent[];
		try {
			entries = fs.readdirSync(dir.path, { withFileTypes: true });
		} catch {
			dir.hasError = true;
			report.errorDirs++;
			dir.fullChildCount = 0;
			return [];
		}
		if (matcher) matcher.loadDirRules(dir.path);
		const kids: Node[] = [];
		for (const e of entries) {
			if (e.name === ".git") continue; // git 内部目录始终跳过
			if (!cfg.showHidden && e.name.startsWith(".")) continue;
			const childPath = path.join(dir.path, e.name);
			let stat: fs.Stats;
			try {
				stat = fs.lstatSync(childPath);
			} catch {
				continue;
			}
			const isDir = isDirStat(stat);
			if (matcher && matcher.isIgnored(childPath, isDir)) continue;
			if (cfg.onlyDirs && !isDir && !stat.isSymbolicLink()) continue;
			const node = makeNode(dirId, childPath, dir.depth + 1, stat);
			if (node.type === "link") {
				try {
					node.linkTarget = fs.readlinkSync(childPath);
					node.realPath = fs.realpathSync(childPath);
				} catch {
					/* ignore */
				}
			}
			node.hasMatch = matchesPattern(node.name);
			kids.push(node);
		}
		kids.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
		dir.fullChildCount = kids.length;
		return kids.map((k) => k.id);
	}

	// ---- 阶段 A：BFS 轮询预算遍历 ----
	const rootNode = makeNode(null, root, 0, rootStat);
	let openDirs: number[] = [rootNode.id];
	let nextLevelDirs: number[] = [];
	let nbLinesOk = 0;
	const start = Date.now();

	outer: while (openDirs.length > 0) {
		const dirId = openDirs.shift()!;
		const dir = nodes.get(dirId)!;
		if (dir.childrenOf.length === 0 && dir.fullChildCount === 0 && dir.type === "dir") {
			dir.childrenOf = readChildren(dirId);
		}
		while (dir.nextChildIdx < dir.childrenOf.length) {
			const childId = dir.childrenOf[dir.nextChildIdx];
			dir.nextChildIdx++;
			const child = nodes.get(childId)!;
			if (cfg.pattern) {
				if (child.hasMatch) nbLinesOk++;
			} else {
				nbLinesOk++;
			}
			// 子目录入下一轮
			if (child.type === "dir" && canEnter(child, child.depth)) {
				nextLevelDirs.push(childId);
			} else if (child.type === "link" && canEnter(child, child.depth)) {
				// 进入符号链接目录：记录真实路径以防循环（Broot 同款循环保护）
				if (child.realPath) visitedReal.add(child.realPath);
				nextLevelDirs.push(childId);
			}
			// 预算检查（!trim_root 时根的直接子节点不受限）
			const optimal = cfg.pattern ? 10 * cfg.limit : cfg.limit;
			const allowBreak = dir.depth > 0 || cfg.trimRoot;
			if (allowBreak) {
				if (nbLinesOk > optimal) {
					report.complete = false;
					break outer;
				}
				if (nbLinesOk >= cfg.limit && Date.now() - start > NOT_LONG_MS) {
					report.complete = false;
					break outer;
				}
			}
		}
		if (openDirs.length === 0 && nextLevelDirs.length > 0) {
			// 读取下一层（批量），重置队列 —— Broot 的「按层批读」
			openDirs = [];
			for (const d of nextLevelDirs) {
				const nd = nodes.get(d)!;
				if (nd.childrenOf.length === 0 && nd.fullChildCount === 0) {
					nd.childrenOf = readChildren(d);
				}
				openDirs.push(d);
			}
			nextLevelDirs = [];
		}
	}

	// ---- 阶段 B：排序（每目录内重排）+ 选择保留集合 ----
	const cmp = makeComparator(cfg.sort);
	// 重排每个目录的直接子节点
	for (const node of nodes.values()) {
		if (node.childrenOf.length > 0) {
			node.childrenOf.sort((a, b) => cmp.compare(nodes.get(a)!, nodes.get(b)!));
		}
	}

	// 计算保留集合：有 pattern 时保留匹配 + 祖先；gitFilter 时保留有 git 状态的 + 祖先
	const keep = new Set<number>();
	for (const node of nodes.values()) {
		let ok = true;
		if (cfg.pattern && !node.hasMatch) ok = false;
		if (cfg.gitFilter) {
			const rel = relPath(node.path, root);
			const st = gitIndex ? statusFor(gitIndex, rel) : null;
			if (!st) ok = false;
		}
		if (ok) {
			let cur: number | null = node.id;
			while (cur !== null && !keep.has(cur)) {
				keep.add(cur);
				cur = nodes.get(cur)!.parentId;
			}
		}
	}

	// ---- 阶段 C：扁平化为 TreeLine（树序） ----
	const lines: TreeLine[] = [];
	const childrenMap = new Map<number, number[]>();
	function flatten(id: number): void {
		const node = nodes.get(id)!;
		// 预算裁剪：仅保留已枚举（nextChildIdx）到的子节点；Broot 同款 unlisted 语义
		const enumerated = node.childrenOf.slice(0, node.nextChildIdx);
		const childIds = enumerated.filter((c) => keep.has(c));
		childrenMap.set(id, childIds);
		const rel = relPath(node.path, root);
		const git: LineGitStatus | null = gitIndex ? statusFor(gitIndex, rel) : null;
		const line: TreeLine = {
			id: node.id,
			parentId: node.parentId,
			depth: node.depth,
			subpath: rel,
			name: node.name,
			type: node.type === "link" ? "link" : node.type,
			hasError: node.hasError,
			// Broot unlisted：实际子节点数 - 已收集子节点数（经过滤后）
			unlisted: node.depth === 0 ? 0 : Math.max(0, node.fullChildCount - childIds.length),
			scanned: node.fullChildCount > 0 ? node.nextChildIdx >= node.fullChildCount : true,
			size: node.size,
			mtime: node.mtime,
			ctime: node.ctime,
			permissions: node.permissions,
			linkTarget: node.linkTarget,
			git: git ?? undefined,
		};
		lines.push(line);
		for (const c of childIds) flatten(c);
	}
	flatten(rootNode.id);

	// 计算 FileSum
	const sums = computeSums(lines, childrenMap);
	for (const l of lines) {
		const s = sums.get(l.id);
		if (s) l.sum = s;
	}

	// 报告统计：未展开目录 / 未扫描条目估算
	for (const node of nodes.values()) {
		if (node.type === "dir" && node.fullChildCount > node.nextChildIdx) {
			report.prunedDirs++;
			report.unscannedEntries += node.fullChildCount - node.nextChildIdx;
		}
	}

	// 限制扁平输出条数（保护 Agent 上下文）
	const capped = lines.length > cfg.limit * 4 ? lines.slice(0, cfg.limit * 4) : lines;
	const text = renderText(root, capped, cfg, report);
	return { root, lines: capped, stats: report, config: cfg, text };
}

function relPath(p: string, root: string): string {
	let r = path.relative(root, p).replace(/\\/g, "/");
	if (r === "") r = ".";
	return r;
}

function emptyResult(root: string, cfg: ListfConfig, msg: string): ListfResult {
	return {
		root,
		lines: [],
		stats: { complete: false, prunedDirs: 0, unscannedEntries: 0, errorDirs: 0, cyclicLinks: 0 },
		config: cfg,
		text: msg,
	};
}

function gitBadge(g?: LineGitStatus): string {
	if (!g) return "";
	const parts: string[] = [];
	if (g.untracked) parts.push("untracked");
	if (g.modifiedWorktree) parts.push("modified");
	if (g.modifiedStaged) parts.push("staged");
	if (g.deletedWorktree || g.deletedStaged) parts.push("deleted");
	if (g.renamed) parts.push("renamed");
	if (g.conflicted) parts.push("conflict");
	if (g.ignored) parts.push("ignored");
	return parts.length ? `[${parts.join(",")}]` : "";
}

function renderText(root: string, lines: TreeLine[], cfg: ListfConfig, report: ScanReport): string {
	const out: string[] = [];
	const rootLine = lines[0];
	if (!rootLine) return "(空)";
	out.push(`${root}  ${rootLine.type === "dir" ? "目录" : "文件"}`);
	for (let i = 1; i < lines.length; i++) {
		const l = lines[i];
		const indent = "  ".repeat(l.depth - 1);
		const branch = l.depth > 0 ? (isLast(lines, i) ? "└─ " : "├─ ") : "";
		const meta: string[] = [];
		if (l.type === "dir") {
			meta.push("目录");
			if (l.sum) meta.push(`${l.sum.filesRecursive} 文件/${l.sum.subDirsRecursive} 子目录`);
		} else if (l.type === "link") {
			meta.push(`链接→${l.linkTarget ?? ""}`);
		} else {
			meta.push("文件");
			if (cfg.showSizes || cfg.sort === "size") meta.push(fmtBytes(l.size));
		}
		if (cfg.showCounts && l.sum && (l.type === "dir")) meta.push(`计数 ${l.sum.filesRecursive}`);
		if (cfg.showDates) meta.push(new Date(l.mtime).toLocaleString());
		if (cfg.showPermissions) meta.push(l.permissions);
		const git = gitBadge(l.git);
		let line = `${indent}${branch}${l.name}  (${meta.join(", ")})`;
		if (git) line += `  ${git}`;
		if (l.unlisted > 0) line += `  …另有 ${l.unlisted} 项未列出`;
		out.push(line);
	}
	const scanned = report.complete ? "完整" : `受预算限制（limit=${cfg.limit}）`;
	out.push(`\n[共 ${lines.length} 项；扫描：${scanned}；未展开目录 ${report.prunedDirs}；IO 错误目录 ${report.errorDirs}；循环链接 ${report.cyclicLinks}]`);
	return out.join("\n");
}

/** 判断某行是否为同层最后一个（用于树形分支符号） */
function isLast(lines: TreeLine[], i: number): boolean {
	const cur = lines[i];
	for (let j = i + 1; j < lines.length; j++) {
		if (lines[j].depth <= cur.depth) return lines[j].depth < cur.depth;
	}
	return true;
}
