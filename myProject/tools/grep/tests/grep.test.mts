/**
 * grep.test.mts — Grep 工具行为测试（Agent → bin.ts → abc.ts → src/* 真实调用链，
 * 外加 RE2 适配层单元对照）。对应任务书 §8.2 / §8.4。
 * 运行：node --experimental-strip-types myProject/tools/grep/tests/grep.test.mts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createGrepTool } from "../bin.ts";
import { compilePattern, clearPatternCache, _patternCacheSize } from "../src/re2-adapter.ts";
import { createListfTool } from "../../listf/bin.ts";

function makeFixture(): string {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "grepfix-"));
	const write = (rel: string, content: string | Buffer) => {
		const abs = path.join(root, rel);
		fs.mkdirSync(path.dirname(abs), { recursive: true });
		fs.writeFileSync(abs, content);
	};
	fs.mkdirSync(path.join(root, ".git"), { recursive: true }); // 激活 require_git 语义
	write("a.txt", "Hello World\nhello brave new world\nfoo bar123 baz\nHELLO again\n中文测试行 emoji 😀 here\n");
	write("sub/b.ts", "line1\nmatch needle here\nline3\nmatch needle2\nline5\n");
	write("ignored.log", "ignored needle\n");
	write(".gitignore", "*.log\n");
	write("sub/.gitignore", "local.log\n");
	write("sub/local.log", "local needle\n");
	write("sub/keep.txt", "keep needle\n");
	write(".hiddenfile.txt", "needle in hidden\n");
	write("bin.dat", Buffer.from([0x61, 0x00, 0x62, 0x0a, 0x6e, 0x65, 0x65, 0x64, 0x6c, 0x65, 0x0a]));
	write("crlf.txt", "first needle\r\nsecond line\r\nthird needle\r");
	write("empty.txt", "");
	write("long.txt", "x".repeat(5000) + "needle" + "y".repeat(5000) + "\nshort needle\n");
	write("badutf.txt", Buffer.from([0x61, 0x80, 0x62, 0x0a, 0x6e, 0x65, 0x65, 0x64, 0x6c, 0x65, 0x0a]));
	return root;
}

function freshSetup(): { root: string; tool: ReturnType<typeof createGrepTool> } {
	const root = makeFixture();
	return { root, tool: createGrepTool(root) };
}

test("普通字符串、大小写、行号列号与偏移单位", async () => {
	const { root, tool } = freshSetup();
	const r: any = await tool.execute("t", { pattern: "hello" });
	assert.equal(r.details.matches.length, 1);
	assert.equal(r.details.matches[0].line, 2);
	assert.equal(r.details.matches[0].column, 1);
	const ri: any = await tool.execute("t", { pattern: "hello", ignoreCase: true });
	assert.equal(ri.details.matches.length, 3);
	// emoji 为 2 个 UTF-16 码元：列号 13、结束列 15；字节偏移与字符偏移分别报告
	const re: any = await tool.execute("t", { pattern: "😀", path: "a.txt" });
	assert.equal(re.details.matches[0].column, 13);
	assert.equal(re.details.matches[0].endColumn, 15);
	assert.equal(re.details.matches[0].charOffset, 73);
	assert.equal(re.details.matches[0].byteOffset, 83);
	const rc: any = await tool.execute("t", { pattern: "中文", path: "a.txt" });
	assert.equal(rc.details.matches[0].column, 1);
	assert.equal(rc.details.matches[0].byteOffset, rc.details.matches[0].charOffset); // 前文纯 ASCII 时两者相等
});

test("正则、捕获组、命名组、全词与字面量", async () => {
	const { root, tool } = freshSetup();
	const r: any = await tool.execute("t", { pattern: "(?<w>wo)(rld)", ignoreCase: true, path: "a.txt" });
	assert.deepEqual(r.details.matches[0].groups, ["Wo", "rld"]);
	assert.deepEqual(r.details.matches[0].namedGroups, { w: "Wo" });
	const rw: any = await tool.execute("t", { pattern: "wor", wholeWord: true, path: "a.txt" });
	assert.equal(rw.details.matches.length, 0);
	const rw2: any = await tool.execute("t", { pattern: "world", wholeWord: true, ignoreCase: true, path: "a.txt" });
	assert.equal(rw2.details.matches.length, 2);
	assert.deepEqual(rw2.details.matches[0].groups, []); // 包装组不暴露
	const rl: any = await tool.execute("t", { pattern: "bar123", literal: true, path: "a.txt" });
	assert.equal(rl.details.matches.length, 1);
	const rd: any = await tool.execute("t", { pattern: "\\d+", path: "a.txt" });
	assert.equal(rd.details.matches[0].text, "123");
});

test("零长度匹配与 RE2 适配层单元行为", async () => {
	const { root, tool } = freshSetup();
	const compiled = compilePattern("a*", { literal: false, ignoreCase: false, multiline: false, wholeWord: false });
	const all = compiled.findAll("baab");
	assert.deepEqual(all.map((m) => [m.text, m.start]), [["", 0], ["aa", 1], ["", 3], ["", 4]]);
	// RE2 拒绝项必须明确报错，禁止静默降级
	assert.throws(() => compilePattern("foo(?=bar)", { literal: false, ignoreCase: false, multiline: false, wholeWord: false }), /预查/);
	assert.throws(() => compilePattern("(a)\\1", { literal: false, ignoreCase: false, multiline: false, wholeWord: false }), /编译失败/);
	assert.throws(() => compilePattern("[invalid", { literal: false, ignoreCase: false, multiline: false, wholeWord: false }), /编译失败/);
	assert.throws(() => compilePattern("x".repeat(2500), { literal: false, ignoreCase: false, multiline: false, wholeWord: false }), /过长/);
	// 同模式重复编译命中缓存（任务书：避免重复编译相同正则）
	clearPatternCache();
	compilePattern("cacheme", { literal: false, ignoreCase: false, multiline: false, wholeWord: false });
	const size1 = _patternCacheSize();
	compilePattern("cacheme", { literal: false, ignoreCase: false, multiline: false, wholeWord: false });
	assert.equal(_patternCacheSize(), size1);
});

test("ReDoS 模式为线性时间（快速完成且无匹配）", async () => {
	const { root, tool } = freshSetup();
	const re = compilePattern("(a+)+$", { literal: false, ignoreCase: false, multiline: false, wholeWord: false });
	const start = Date.now();
	const found = re.findAll("a".repeat(5000) + "!");
	assert.equal(found.length, 0);
	assert.ok(Date.now() - start < 3000, "线性时间引擎应在有限时间内返回");
});

test("多行匹配与多行反向", async () => {
	const { root, tool } = freshSetup();
	const r: any = await tool.execute("t", { pattern: "Hello[\\s\\S]*?again", multiline: true, path: "a.txt" });
	assert.equal(r.details.matches.length, 1);
	assert.equal(r.details.matches[0].line, 1);
	assert.equal(r.details.matches[0].endLine, 4);
	assert.ok(r.details.matches[0].text.includes("\n"));
	const off: any = await tool.execute("t", { pattern: "Hello.*hello", path: "a.txt" });
	assert.equal(off.details.matches.length, 0);
	const inv: any = await tool.execute("t", { pattern: "needle", multiline: true, invertMatch: true, path: "sub/b.ts" });
	assert.deepEqual(inv.details.matches.map((m: any) => m.line), [1, 3, 5]);
});

test("上下文：前后行、重叠合并与文件边界", async () => {
	const { root, tool } = freshSetup();
	const r: any = await tool.execute("t", { pattern: "needle", path: "sub/b.ts", context: 1 });
	// 两处命中各带前后行且重叠合并为整文件连续输出，无分隔符
	assert.deepEqual(r.details.lines.map((l: any) => [l.line, l.kind]), [
		[1, "context"], [2, "match"], [3, "context"], [4, "match"], [5, "context"],
	]);
	assert.ok(!r.content[0].text.includes("\n--\n"));
	const r2: any = await tool.execute("t", { pattern: "line1", path: "sub/b.ts", context: 2 });
	assert.equal(r2.details.lines[0].line, 1); // 文件首行不越界
	const r3: any = await tool.execute("t", { pattern: "needle", path: "sub/b.ts", beforeContext: 0, afterContext: 1 });
	assert.deepEqual(r3.details.lines.map((l: any) => l.line), [2, 3, 4, 5]);
	await assert.rejects(() => tool.execute("t", { pattern: "x", context: 101 }), /0\.\.100/);
});

test("输出模式 files 与 count 及总计数", async () => {
	const { root, tool } = freshSetup();
	const rf: any = await tool.execute("t", { pattern: "needle", outputMode: "files" });
	assert.deepEqual(rf.details.files, ["badutf.txt", "crlf.txt", "long.txt", "sub/b.ts", "sub/keep.txt"]);
	const rc: any = await tool.execute("t", { pattern: "hello", ignoreCase: true, outputMode: "count" });
	assert.deepEqual(rc.details.fileCounts, [{ path: "a.txt", count: 3 }]);
	assert.equal(rc.details.stats.totalMatches, 3);
});

test("反向匹配（逐行模式）", async () => {
	const { root, tool } = freshSetup();
	const r: any = await tool.execute("t", { pattern: "needle", invertMatch: true, path: "sub/b.ts" });
	assert.deepEqual(r.details.matches.map((m: any) => m.line), [1, 3, 5]);
});

test("忽略规则：.gitignore 作用域、require_git 与 respectIgnore=false", async () => {
	const { root, tool } = freshSetup();
	// 根 .gitignore *.log 命中 ignored.log 与 sub/local.log 均被排除（git 仓库上下文）
	const r: any = await tool.execute("t", { pattern: "needle" });
	assert.deepEqual([...r.details.files].sort(), ["badutf.txt", "crlf.txt", "long.txt", "sub/b.ts", "sub/keep.txt"]);
	// 无 .git 的目录中 .gitignore 不生效（ripgrep require_git 默认），但 .ignore 恒生效见下
	const noGit = fs.mkdtempSync(path.join(os.tmpdir(), "grepnogit-"));
	fs.writeFileSync(path.join(noGit, ".gitignore"), "*.log\n");
	fs.writeFileSync(path.join(noGit, "x.log"), "needle\n");
	fs.writeFileSync(path.join(noGit, ".ignore"), "*.txt\n");
	fs.writeFileSync(path.join(noGit, "y.txt"), "needle\n");
	fs.writeFileSync(path.join(noGit, "z.md"), "needle\n");
	const rn: any = await createGrepTool(noGit).execute("t", { pattern: "needle" });
	assert.deepEqual(rn.details.files.sort(), ["x.log", "z.md"]); // .log 入选（无 git）、.txt 被 .ignore 排除
	const rr: any = await tool.execute("t", { pattern: "needle", respectIgnore: false });
	assert.ok(rr.details.files.includes("ignored.log"));
});

test("隐藏文件受 hidden 控制；二进制跳过计数；.git 恒跳过", async () => {
	const { root, tool } = freshSetup();
	const r: any = await tool.execute("t", { pattern: "needle" });
	assert.ok(!r.details.files.includes(".hiddenfile.txt"));
	const rh: any = await tool.execute("t", { pattern: "needle", hidden: true });
	assert.ok(rh.details.files.includes(".hiddenfile.txt"));
	assert.equal(rh.details.stats.skippedBinary, 1);
	// .git 目录内放文件也不被搜索（即使 hidden=true）
	fs.writeFileSync(path.join(root, ".git/config"), "needle\n");
	const rg: any = await tool.execute("t", { pattern: "needle", hidden: true });
	assert.ok(!rg.details.files.some((f: string) => f.startsWith(".git")));
});

test("fileType、include、exclude 与 maxDepth 过滤", async () => {
	const { root, tool } = freshSetup();
	const rt: any = await tool.execute("t", { pattern: "needle", fileType: "ts" });
	assert.deepEqual(rt.details.files, ["sub/b.ts"]);
	await assert.rejects(() => tool.execute("t", { pattern: "x", fileType: "bogus" }), /未知文件类型/);
	const ri: any = await tool.execute("t", { pattern: "needle", include: ["*.txt"] });
	assert.deepEqual([...ri.details.files].sort(), ["badutf.txt", "crlf.txt", "long.txt", "sub/keep.txt"]);
	const re2: any = await tool.execute("t", { pattern: "needle", exclude: ["sub/**"] });
	assert.ok(!re2.details.files.some((f: string) => f.startsWith("sub/")));
	const rd: any = await tool.execute("t", { pattern: "needle", maxDepth: 0 });
	assert.ok(!rd.details.files.some((f: string) => f.startsWith("sub/")));
});

test("多目标、重叠去重与显式文件", async () => {
	const { root, tool } = freshSetup();
	const r: any = await tool.execute("t", { pattern: "needle", paths: ["sub", "sub/b.ts"] });
	assert.equal(r.details.stats.scannedFiles, 2); // b.ts 与 keep.txt，b.ts 不重复
	assert.equal(r.details.matches.length, 3); // b.ts 2 + keep.txt 1
	const r2: any = await tool.execute("t", { pattern: "needle", path: "a.txt", paths: ["sub/b.ts"] });
	assert.equal(r2.details.stats.scannedFiles, 2);
});

test("空文件、超长单行、大文件流式、非法 UTF-8 与 CRLF", async () => {
	const { root, tool } = freshSetup();
	const re1: any = await tool.execute("t", { pattern: "needle", path: "empty.txt" });
	assert.equal(re1.details.matches.length, 0);
	assert.equal(re1.details.stats.status, "complete");
	const rl: any = await tool.execute("t", { pattern: "needle", path: "long.txt" });
	assert.equal(rl.details.matches.length, 2);
	assert.equal(rl.details.matches[0].column, 5001);
	const big = path.join(root, "big.txt");
	{
		const lines: string[] = [];
		for (let i = 0; i < 60000; i++) lines.push(`line ${i} filler`);
		lines.push("final needle here");
		fs.writeFileSync(big, lines.join("\n"));
	}
	const rb: any = await tool.execute("t", { pattern: "needle", path: "big.txt" });
	assert.equal(rb.details.matches.length, 1);
	assert.equal(rb.details.matches[0].line, 60001);
	const ru: any = await tool.execute("t", { pattern: "needle", path: "badutf.txt" });
	assert.equal(ru.details.matches.length, 1); // 非法字节不中断
	const rc: any = await tool.execute("t", { pattern: "needle", path: "crlf.txt" });
	assert.deepEqual(rc.details.matches.map((m: any) => m.line), [1, 3]);
	assert.equal(rc.details.matches[1].byteOffset, 33);
});

test("结果截断、超时部分结果与取消", async () => {
	const { root, tool } = freshSetup();
	const rt: any = await tool.execute("t", { pattern: "\\w", maxResults: 5 });
	assert.equal(rt.details.matches.length, 5);
	assert.equal(rt.details.stats.truncated, true);
	assert.equal(rt.details.stats.status, "truncated");
	const many = fs.mkdtempSync(path.join(os.tmpdir(), "grepbig-"));
	try {
		for (let i = 0; i < 100; i++) {
			fs.writeFileSync(path.join(many, `f${i}.txt`), ("filler line without the token\n").repeat(2000));
		}
		const rto: any = await createGrepTool(many).execute("t", { pattern: "needle", timeout: 1 });
		assert.equal(rto.details.stats.timedOut, true);
		assert.equal(rto.details.stats.status, "timeout");
		assert.equal(rto.details.matches.length, 0);
	} finally {
		fs.rmSync(many, { recursive: true, force: true });
	}
	const ac = new AbortController();
	ac.abort();
	await assert.rejects(
		() => tool.execute("t", { pattern: "needle" }, ac.signal),
		(e: any) => e.name === "AbortError",
	);
});

test("文件权限异常时记录错误而非中断", async (t) => {
	const { root, tool } = freshSetup();
	const uid = (process as any).getuid?.();
	if (uid === 0) { t.skip("root 下权限位无效"); return; }
	const locked = path.join(root, "locked.txt");
	fs.writeFileSync(locked, "needle\n");
	fs.chmodSync(locked, 0o000);
	try {
		const r: any = await tool.execute("t", { pattern: "needle", path: "locked.txt" });
		assert.ok(r.details.stats.errors >= 1);
		assert.equal(r.details.matches.length, 0);
	} finally {
		fs.chmodSync(locked, 0o644);
	}
});

test("集成：与 glob/listf 配合及并发连续调用（真实 Agent 链）", async () => {
	const { root, tool } = freshSetup();
	// listf 列出 fixture → 对发现的文件执行 grep（bin.ts 之间的组合使用）
	const listf = createListfTool(root);
	const listed: any = await listf.execute("t", { path: ".", depth: 2, limit: 100 });
	assert.ok(listed.details.lines.some((l: any) => l.subpath === "sub/b.ts"));
	const [c1, c2, c3]: any[] = await Promise.all([
		tool.execute("t", { pattern: "needle", path: "sub/b.ts" }),
		tool.execute("t", { pattern: "hello", ignoreCase: true, path: "a.txt" }),
		tool.execute("t", { pattern: "123", path: "a.txt" }),
	]);
	assert.equal(c1.details.matches.length, 2);
	assert.equal(c2.details.matches.length, 3);
	assert.equal(c3.details.matches.length, 1);
	// 连续调用结果可重复
	const again: any = await tool.execute("t", { pattern: "needle", path: "sub/b.ts" });
	assert.deepEqual(again.details.matches, c1.details.matches);
	assert.equal(tool.name, "grep");
});
