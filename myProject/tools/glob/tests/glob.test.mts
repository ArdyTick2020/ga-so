/**
 * glob.test.mts — Glob 工具行为测试（Agent → bin.ts → abc.ts → src/* 真实调用链，
 * 外加模式编译器的单元对照）。对应任务书 §8.3 Glob 测试清单。
 * 运行：node --experimental-strip-types myProject/tools/glob/tests/glob.test.mts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createGlobTool } from "../bin.ts";
import { matchGlob, expandBraces, compileGlob } from "../src/glob-match.ts";
import { runGlobSync, globStream } from "../src/glob.ts";

function makeFixture(): string {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "globtest-"));
	const write = (rel: string) => {
		const abs = path.join(root, rel);
		fs.mkdirSync(path.dirname(abs), { recursive: true });
		fs.writeFileSync(abs, "x");
	};
	["a.ts", "b.js", "readme.md", ".dotfile.ts",
		"src/index.ts", "src/util.test.ts", "src/style.css",
		"src/deep/nested.ts", "src/other/x.ts",
		".hidden/secret.ts", "empty/.keep",
		"中文目录/文件.ts", "with space/spaced file.ts",
		"special/a*b.ts", "special/a?b.ts",
	].forEach(write);
	fs.mkdirSync(path.join(root, "emptydir"), { recursive: true });
	try {
		fs.symlinkSync(path.join(root, "src/deep"), path.join(root, "src/linkdir"), "dir");
		fs.symlinkSync(path.join(root, "a.ts"), path.join(root, "src/linkfile.ts"), "file");
		fs.symlinkSync(path.join(root, "src"), path.join(root, "src/deep/uplink"), "dir");
	} catch { /* Windows 无权限时跳过链接相关断言（见测试内守卫） */ }
	return root;
}

const root = makeFixture();
const tool = createGlobTool(root);
async function paths(params: any): Promise<string[]> {
	const r: any = await tool.execute("t", params);
	return r.details.matches.map((m: any) => m.path);
}

test("通配符 * ? ** 与字符组", async () => {
	assert.deepEqual(await paths({ pattern: "*.ts" }), ["a.ts"]);
	assert.deepEqual(await paths({ pattern: "src/*.ts" }), ["src/index.ts", "src/linkfile.ts", "src/util.test.ts"]);
	assert.deepEqual(await paths({ pattern: "src/**/*.ts" }), [
		"src/deep/nested.ts", "src/index.ts", "src/linkfile.ts", "src/other/x.ts", "src/util.test.ts",
	]);
	assert.deepEqual(await paths({ pattern: "[a-c].ts" }), ["a.ts"]);
	assert.deepEqual(await paths({ pattern: "[!a]*.ts" }), []);
	assert.deepEqual(await paths({ pattern: "src/?ndex.ts" }), ["src/index.ts"]);
});

test("brace expansion 与 extglob", async () => {
	assert.deepEqual(expandBraces("*.{ts,js}"), ["*.ts", "*.js"]);
	assert.deepEqual(expandBraces("{a,b}{1,2}"), ["a1", "a2", "b1", "b2"]);
	assert.deepEqual(expandBraces("{1..3}"), ["1", "2", "3"]);
	assert.deepEqual(await paths({ pattern: "src/*.{ts,css}" }), [
		"src/index.ts", "src/linkfile.ts", "src/style.css", "src/util.test.ts",
	]);
	assert.deepEqual(await paths({ pattern: "src/**/*.@(ts|js)" }), [
		"src/deep/nested.ts", "src/index.ts", "src/linkfile.ts", "src/other/x.ts", "src/util.test.ts",
	]);
	assert.deepEqual(await paths({ pattern: "src/!(deep)/*.ts" }), ["src/other/x.ts"]);
	assert.deepEqual(await paths({ pattern: "src/index.t+(s)" }), ["src/index.ts"]);
	assert.deepEqual(await paths({ pattern: "src/index.t?(s)", }), ["src/index.ts"]);
});

test("多模式、否定模式与 ignore", async () => {
	assert.deepEqual(await paths({ patterns: ["*.ts", "*.js"] }), ["a.ts", "b.js"]);
	assert.deepEqual(await paths({ patterns: ["src/**/*.ts", "!src/**/*.test.ts"] }), [
		"src/deep/nested.ts", "src/index.ts", "src/linkfile.ts", "src/other/x.ts",
	]);
	assert.deepEqual(await paths({ pattern: "src/**/*.ts", ignore: ["**/deep/**"] }), [
		"src/index.ts", "src/linkfile.ts", "src/other/x.ts", "src/util.test.ts",
	]);
	await assert.rejects(() => tool.execute("t", { patterns: ["!src/**"] }), /正模式/);
	await assert.rejects(() => tool.execute("t", {}), /至少提供/);
});

test("隐藏文件与目录受 dot 控制", async () => {
	assert.ok(!(await paths({ pattern: "**/*.ts" })).some((p) => p.startsWith(".")));
	assert.deepEqual(await paths({ pattern: "**/*.ts", dot: true }), [
		".dotfile.ts", ".hidden/secret.ts", "a.ts",
		"special/a*b.ts", "special/a?b.ts",
		"src/deep/nested.ts", "src/index.ts", "src/linkfile.ts", "src/other/x.ts", "src/util.test.ts",
		"with space/spaced file.ts", "中文目录/文件.ts",
	]);
});

test("目录匹配、onlyFiles/onlyDirectories 与绝对输出", async () => {
	const dirs = await paths({ pattern: "*", onlyDirectories: true });
	assert.deepEqual(dirs, ["empty", "emptydir", "special", "src", "with space", "中文目录"]);
	const r: any = await tool.execute("t", { pattern: "src/*.ts", absolute: true });
	assert.ok(r.details.matches.every((m: any) => m.absolutePath === path.join(root, m.path) || m.path.startsWith("/")));
	assert.ok(r.details.matches[0].path.startsWith("/"));
});

test("静态路径、不存在路径与空目录", async () => {
	assert.deepEqual(await paths({ pattern: "src/deep/nested.ts" }), ["src/deep/nested.ts"]);
	assert.deepEqual(await paths({ pattern: "does/not/exist.ts" }), []);
	assert.deepEqual(await paths({ pattern: "nope/**/*.ts" }), []);
	assert.deepEqual(await paths({ pattern: "emptydir/*" }), []);
});

test("maxDepth 与 maxResults 与截断标记", async () => {
	assert.deepEqual(await paths({ pattern: "src/**/*.ts", maxDepth: 0 }), [
		"src/index.ts", "src/linkfile.ts", "src/util.test.ts",
	]);
	const r: any = await tool.execute("t", { pattern: "src/**/*.ts", maxResults: 2 });
	assert.equal(r.details.count, 2);
	assert.equal(r.details.truncated, true);
	await assert.rejects(() => tool.execute("t", { pattern: "*.ts", maxResults: 0 }), /maxResults/);
	await assert.rejects(() => tool.execute("t", { pattern: "*.ts", maxDepth: -1 }), /maxDepth/);
});

test("符号链接：默认不跟随目录、跟随时环安全", async () => {
	if (!fs.existsSync(path.join(root, "src/linkdir"))) return; // 平台无链接权限则跳过
	const noFollow = await paths({ pattern: "src/**/*.ts" });
	assert.ok(!noFollow.some((p) => p.includes("linkdir")));
	const follow = await paths({ pattern: "src/**/*.ts", followSymbolicLinks: true });
	assert.ok(follow.includes("src/linkdir/nested.ts"));
	assert.ok(!follow.some((p) => p.includes("uplink"))); // 环被祖先链检测截断且不死循环
});

test("中文路径、空格路径与特殊字符文件", async () => {
	assert.deepEqual(await paths({ pattern: "中文目录/*.ts" }), ["中文目录/文件.ts"]);
	assert.deepEqual(await paths({ pattern: "with space/*.ts" }), ["with space/spaced file.ts"]);
	// 文件名为字面 a*b.ts：模式中的 * 是通配，但整段匹配语义下 a*b.ts 也命中（与 fast-glob 一致）
	assert.deepEqual(await paths({ pattern: "special/*.ts" }), ["special/a*b.ts", "special/a?b.ts"]);
});

test("大小写控制与 Windows 候选路径归一化（单元）", async () => {
	assert.equal(matchGlob("*.TS", "a.ts", { caseSensitive: false, dot: false }), true);
	assert.equal(matchGlob("*.TS", "a.ts", { caseSensitive: true, dot: false }), false);
	assert.equal(matchGlob("src/*.ts", "src\\win.ts", { caseSensitive: true, dot: false }), true);
	assert.equal(matchGlob("*.ts", ".hidden.ts", { caseSensitive: true, dot: false }), false);
	assert.equal(matchGlob("*.ts", ".hidden.ts", { caseSensitive: true, dot: true }), true);
	assert.equal(matchGlob("a\\*.ts", "a*.ts", { caseSensitive: true, dot: true }), true);
	assert.equal(compileGlob("**/*.ts", { caseSensitive: true, dot: false })[0].test("x/y/a.ts"), true);
	assert.equal(compileGlob("**/*.ts", { caseSensitive: true, dot: false })[0].test(".h/a.ts"), false);
});

test("搜索取消（预先 aborted 的 signal）", async () => {
	const ac = new AbortController();
	ac.abort();
	await assert.rejects(() => tool.execute("t", { pattern: "**/*.ts" }, ac.signal), (e: any) => e.name === "AbortError");
});

test("同步与流式接口与异步结果一致", async () => {
	const syncResult = runGlobSync(root, { pattern: "src/**/*.ts" });
	const streamed: string[] = [];
	for await (const m of globStream(root, { pattern: "src/**/*.ts" })) streamed.push(m.path);
	assert.deepEqual(streamed, syncResult.matches.map((m) => m.path));
});

test("大规模目录与超时部分结果", async (t) => {
	const big = fs.mkdtempSync(path.join(os.tmpdir(), "globbig-"));
	try {
		for (let d = 0; d < 120; d++) {
			const dir = path.join(big, `d${d}`);
			fs.mkdirSync(dir, { recursive: true });
			for (let f = 0; f < 10; f++) fs.writeFileSync(path.join(dir, `f${f}.ts`), "x");
		}
		const all = await paths({ pattern: "**/*.ts", cwd: big, maxResults: 5000 });
		assert.equal(all.length, 1200);
		const r: any = await createGlobTool(big).execute("t", { pattern: "**/*.ts", timeout: 1 });
		assert.equal(r.details.timedOut, true);
		assert.ok(r.details.count < 1200);
	} finally {
		fs.rmSync(big, { recursive: true, force: true });
	}
});

test("不可读目录不中断整体搜索", async (t) => {
	const uid = (process as any).getuid?.();
	if (uid === 0) { t.skip("root 下权限位无效"); return; }
	const locked = path.join(root, "src/deep");
	fs.chmodSync(locked, 0o000);
	try {
		const res = await paths({ pattern: "src/**/*.ts" });
		assert.ok(res.includes("src/index.ts"));
		assert.ok(!res.includes("src/deep/nested.ts"));
	} finally {
		fs.chmodSync(locked, 0o755);
	}
});

test("bin.ts 形状：唯一 Agent 入口契约", async () => {
	assert.equal(tool.name, "glob");
	assert.ok(tool.description.includes("fast-glob"));
	const r: any = await tool.execute("t", { pattern: "*.ts" });
	assert.equal(r.content[0].type, "text");
	assert.ok(Array.isArray(r.details.matches));
});
