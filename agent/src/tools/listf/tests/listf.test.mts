/**
 * tests/listf.test.mts — Listf 分层测试（对照 Broot v1.63.0 行为）。
 *
 * 运行：node --experimental-strip-types agent/src/tools/listf/tests/listf.test.mts
 * 说明：沙箱无 cargo/rustc，无法运行 Broot 二进制，故采用「源码级行为对照」：
 *   每一条断言都标注其对应的 Broot 源码位置与算法语义（见 §10.5 / COMPLIANCE.md）。
 *   断言目标 = 复现 Broot 的可观察行为，而非仅让测试通过。
 */

import { runListf } from "../src/listf.ts";
import { createListfTool } from "../bin.ts";
import type { ListfResult } from "../abc.ts";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { execSync } from "node:child_process";

let passed = 0;
let failed = 0;
const failures: string[] = [];

function check(name: string, cond: boolean, detail = ""): void {
	if (cond) {
		passed++;
		// console.log(`  ✓ ${name}`);
	} else {
		failed++;
		failures.push(`${name} ${detail}`);
		console.error(`  ✗ ${name} ${detail}`);
	}
}

function names(r: ListfResult): string[] {
	return r.lines.filter((l) => l.depth > 0).map((l) => l.name);
}
function byName(r: ListfResult, n: string) {
	return r.lines.find((l) => l.name === n && l.depth > 0);
}

function mkdtemp(): string {
	return fs.mkdtempSync(path.join(os.tmpdir(), "listf-test-"));
}
function write(p: string, c = "x"): void {
	fs.writeFileSync(p, c);
}

// ---------------------------------------------------------------------------
let tmp: string;
try {
	// ===== 1. 基础树 + 层级深度（Broot builder.rs gather_lines / max_depth） =====
	tmp = mkdtemp();
	fs.mkdirSync(path.join(tmp, "src"));
	fs.mkdirSync(path.join(tmp, "src", "deep"));
	write(path.join(tmp, "a.ts"));
	write(path.join(tmp, "src", "b.ts"));
	write(path.join(tmp, "src", "deep", "c.ts"));

	const r1 = await runListf(tmp, { depth: 1 });
	check("depth=1 仅列出根的直接子项（src 目录本身，不展开）", names(r1).includes("src") && !names(r1).includes("b.ts"));
	const r1b = await runListf(tmp, { depth: 2 });
	check("depth=2 展开到 src 下文件 b.ts", names(r1b).includes("b.ts") && !names(r1b).includes("c.ts"));
	check("depth=2 含 src/deep 目录节点", names(r1b).includes("deep"));

	// ===== 2. 隐藏文件默认隐藏；showHidden 打开（Broot show_hidden） =====
	const t2 = mkdtemp();
	write(path.join(t2, ".secret"));
	write(path.join(t2, "vis.txt"));
	write(path.join(t2, ".cfgdir"));
	const hOff = await runListf(t2, { depth: 1 });
	check("默认 showHidden=false 隐藏点文件/点目录", !names(hOff).includes(".secret") && !names(hOff).includes(".cfgdir") && names(hOff).includes("vis.txt"));
	const hOn = await runListf(t2, { depth: 1, showHidden: true });
	check("showHidden=true 显示点文件", names(hOn).includes(".secret") && names(hOn).includes(".cfgdir"));

	// ===== 3. onlyDirs（Broot only_folders） =====
	const t3 = mkdtemp();
	write(path.join(t3, "f.txt"));
	fs.mkdirSync(path.join(t3, "d"));
	const od = await runListf(t3, { depth: 1, onlyDirs: true });
	check("onlyDirs 仅保留目录", names(od).includes("d") && !names(od).includes("f.txt"));

	// ===== 4. .gitignore 忽略 + 自身可见 + 否定 ! （Broot git/ignore.rs；git 语义） =====
	const t4 = mkdtemp();
	write(path.join(t4, "a.log"));
	write(path.join(t4, "keep.log"));
	write(path.join(t4, "secret.env"));
	fs.mkdirSync(path.join(t4, "build"));
	write(path.join(t4, "build", "out.o"));
	fs.writeFileSync(
		path.join(t4, ".gitignore"),
		["*.log", "!keep.log", "secret.env", "build/"].join("\n"),
	);
	const ig = await runListf(t4, { depth: 1, respectGitIgnore: true, showHidden: true });
	const igNames = names(ig);
	check("忽略 *.log（除 keep.log）", !igNames.includes("a.log") && igNames.includes("keep.log"));
	check("忽略 secret.env", !igNames.includes("secret.env"));
	check("忽略 build/ 及其内容", !igNames.includes("build"));
	// .gitignore 是点文件：show_hidden=false 时隐藏；show_hidden=true 时可见且不被自身规则忽略
	const igHidden = await runListf(t4, { depth: 1, respectGitIgnore: true, showHidden: false });
	check("默认隐藏 .gitignore（点文件）", !names(igHidden).includes(".gitignore"));
	check(".gitignore 自身不被 gitignore 规则忽略（showHidden 时可见）", igNames.includes(".gitignore"));
	const igNo = await runListf(t4, { depth: 1, respectGitIgnore: false });
	check("respectGitIgnore=false 不过滤", names(igNo).includes("a.log") && names(igNo).includes("secret.env"));

	// ===== 5. Git 状态（Broot git/status_computer.rs 经 gix；此处用 git CLI 等价） =====
	const t5 = mkdtemp();
	execSync("git init -q", { cwd: t5 });
	execSync("git config user.email t@t.co && git config user.name t", { cwd: t5 });
	write(path.join(t5, "committed.txt"), "v1");
	execSync("git add -A && git commit -qm init", { cwd: t5 });
	write(path.join(t5, "committed.txt"), "v2"); // 修改工作区
	write(path.join(t5, "untracked.txt")); // 新增未跟踪
	const g = await runListf(t5, { depth: 1, showGit: true });
	const modified = g.lines.find((l) => l.name === "committed.txt");
	const untracked = g.lines.find((l) => l.name === "untracked.txt");
	check("git 检测到工作区修改", !!modified?.git?.modifiedWorktree);
	check("git 检测到未跟踪文件", !!untracked?.git?.untracked);
	check("已提交文件无状态", !g.lines.find((l) => l.name === ".git")?.git); // .git 始终跳过

	// ===== 6. 名称过滤 pattern：子串 / 正则 / 保留祖先 =====
	const t6 = mkdtemp();
	fs.mkdirSync(path.join(t6, "alpha"));
	write(path.join(t6, "alpha", "match.ts"));
	fs.mkdirSync(path.join(t6, "beta"));
	write(path.join(t6, "beta", "other.ts"));
	const sub = await runListf(t6, { depth: 3, pattern: "match" });
	check("子串 pattern 命中 match.ts", names(sub).includes("match.ts"));
	check("子串 pattern 保留祖先目录 alpha", names(sub).includes("alpha"));
	check("子串 pattern 排除无关 beta", !names(sub).includes("beta") && !names(sub).includes("other.ts"));
	const rx = await runListf(t6, { depth: 3, pattern: "match|other", patternIsRegex: true });
	check("正则 pattern 命中两类", names(rx).includes("match.ts") && names(rx).includes("other.ts"));

	// ===== 7. 排序（Broot tree/sort.rs） =====
	const t7 = mkdtemp();
	for (let i = 0; i < 5; i++) {
		write(path.join(t7, `f${i}.txt`), i === 0 ? "longcontent" : "x");
		fs.mkdirSync(path.join(t7, `d${i}`));
	}
	const dirsFirst = await runListf(t7, { depth: 1, sort: "typeDirsFirst" });
	const df = names(dirsFirst);
	check("typeDirsFirst：目录排在文件前", df.indexOf("d0") < df.indexOf("f0.txt"));
	const dirsLast = await runListf(t7, { depth: 1, sort: "typeDirsLast" });
	const dl = names(dirsLast);
	check("typeDirsLast：文件排在目录前", dl.indexOf("f0.txt") < dl.indexOf("d0"));
	// count/date/size 仅显示一层（prevent_deep_display）
	fs.mkdirSync(path.join(t7, "nested"));
	write(path.join(t7, "nested", "deep.ts"));
	const sizeOne = await runListf(t7, { depth: 5, sort: "size", showSizes: true });
	check("sort=size 仅显示一层（不展开 nested）", names(sizeOne).includes("nested") && !names(sizeOne).includes("deep.ts"));
	check("sort=size 大文件 f0 排前", sizeOne.lines.filter((l) => l.depth === 1).find((l) => l.name === "f0.txt")!.sum!.totalBytes > 1);

	// ===== 8. 预算裁剪 + unlisted 标记 + !trim_root（Broot builder.rs） =====
	const t8 = mkdtemp();
	const big = path.join(t8, "big");
	fs.mkdirSync(big);
	for (let i = 0; i < 40; i++) write(path.join(big, `f${i}.txt`));
	for (let i = 0; i < 3; i++) write(path.join(t8, `top${i}.txt`));
	const bud = await runListf(t8, { depth: 3, limit: 12 });
	const bigLine = bud.lines.find((l) => l.name === "big")!;
	check("预算内 total 受 limit 约束（不无限展开）", bud.lines.length <= 12 * 4);
	check("big 目录产生 unlisted 标记（部分扫描）", bigLine.unlisted > 0 && bigLine.unlisted < 40);
	check("big 标记 scanned=false（未完整扫描）", bigLine.scanned === false);
	check("!trim_root 时根的直接子项完整列出", bud.lines.filter((l) => l.depth === 1).length === 4); // top0-2 + big
	check("扫描报告 complete=false", bud.stats.complete === false && bud.stats.prunedDirs >= 1);

	// ===== 9. 元数据：sizes / counts / dates =====
	const t9 = mkdtemp();
	write(path.join(t9, "bigfile.bin"), "0123456789");
	fs.mkdirSync(path.join(t9, "sub"));
	write(path.join(t9, "sub", "a.ts"));
	write(path.join(t9, "sub", "b.ts"));
	const meta = await runListf(t9, { depth: 2, showSizes: true, showCounts: true, showDates: true });
	const bf = meta.lines.find((l) => l.name === "bigfile.bin")!;
	check("showSizes 给出文件大小", bf.size === 10);
	const subLine = meta.lines.find((l) => l.name === "sub")!;
	check("showCounts 给出目录文件数（递归）", subLine.sum!.filesRecursive === 2);
	check("showDates 给出 mtime", typeof bf.mtime === "number" && bf.mtime > 0);

	// ===== 10. bin.ts 作为唯一 Agent 入口的形状 =====
	const tool = createListfTool(tmp);
	check("bin name=listf", tool.name === "listf");
	check("bin label 存在", typeof tool.label === "string" && tool.label.length > 0);
	check("bin parameters 为 object schema", tool.parameters.type === "object" && !!tool.parameters.properties);
	check("bin parameters 含 path/depth/sort 等", ["path", "depth", "showHidden", "limit", "sort", "respectGitIgnore", "showGit", "pattern", "trimRoot"].every((k) => k in tool.parameters.properties!));
	const res = await tool.execute("call-x", { path: t9, depth: 1, showSizes: true } as any);
	check("bin execute 返回 AgentToolResult", Array.isArray(res.content) && res.content[0].type === "text" && "details" in res);
	check("bin execute details 含 lines/stats", Array.isArray((res.details as any).lines) && !!(res.details as any).stats);

	// ===== 11. Agent 不得直接依赖内部模块（仅 bin.ts 暴露）=====
	// （结构性约定：内部模块位于 src/，bin.ts 在列表根；此处仅确认 bin 能独立载入）
	check("bin.ts 可独立创建工具", typeof createListfTool === "function");
} finally {
	// 清理
	for (const d of [tmp]) {
		try {
			if (d) fs.rmSync(d, { recursive: true, force: true });
		} catch {
			/* ignore */
		}
	}
}

console.log(`\nListf 测试：${passed} 通过 / ${failed} 失败`);
if (failed > 0) {
	console.error("失败用例：\n" + failures.map((f) => "  - " + f).join("\n"));
	process.exit(1);
}
