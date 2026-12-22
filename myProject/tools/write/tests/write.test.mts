/**
 * tests/write.test.mts — Write 工具验收测验（node --experimental-strip-types 直跑）。
 *
 * 覆盖 propmt-3 §5 Write 验收清单：创建/覆盖/多级父目录/空内容/中文/特殊字符/
 * 大文件/非法路径/不存在目标路径/权限不足/同文件顺序写/同文件并发写/
 * 不同文件并发写/失败后队列恢复/写后读缓存一致性/异常与取消。
 * 所有断言均以磁碟上实际内容为准（不只看返回讯息）。
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createWriteTool } from "../bin.ts";
import { createReadTool } from "../../read/bin.ts";
import { ReadCache } from "../../../framework/foundation/cache.ts";

let passed = 0;
let failed = 0;
const failures: string[] = [];
function check(name: string, cond: boolean, extra = ""): void {
	if (cond) {
		passed++;
	} else {
		failed++;
		failures.push(`${name}${extra ? " :: " + extra : ""}`);
		console.log(`  FAIL ${name}${extra ? " :: " + extra : ""}`);
	}
}
function section(title: string): void {
	console.log(`\n== ${title} ==`);
}
async function expectThrow(name: string, fn: () => Promise<unknown>, needle: string): Promise<void> {
	try {
		await fn();
		check(name, false, "did not throw");
	} catch (e) {
		const msg = e instanceof Error ? e.message : String(e);
		check(name, msg.includes(needle), `message=${msg.slice(0, 140)}`);
	}
}

const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "write-test-"));
const tool = createWriteTool(cwd);
const diskText = (rel: string): string => fs.readFileSync(path.join(cwd, rel), "utf8");

// ---------- A. 基础创建 / 覆盖 ----------
section("A. create & overwrite");
{
	const r1 = await tool.execute("1", { path: "new.txt", content: "第一行\n第二行\n" });
	check("A1 create new file", diskText("new.txt") === "第一行\n第二行\n");
	check("A2 create details", r1.details.bytes === Buffer.byteLength("第一行\n第二行\n") && r1.details.lines === 3);

	await tool.execute("2", { path: "deep/a/b/c/file.txt", content: "多级目录\n" });
	check("A3 multi-level parent creation", diskText("deep/a/b/c/file.txt") === "多级目录\n");

	await tool.execute("3", { path: "new.txt", content: "完全覆盖后的内容" });
	check("A4 overwrite replaces fully (no append)", diskText("new.txt") === "完全覆盖后的内容");
	check("A5 overwrite size shrinks", fs.statSync(path.join(cwd, "new.txt")).size === Buffer.byteLength("完全覆盖后的内容"));

	await tool.execute("4", { path: "empty.txt", content: "" });
	check("A6 empty content creates empty file", fs.statSync(path.join(cwd, "empty.txt")).size === 0);

	const absPath = path.join(cwd, "abs.txt");
	await tool.execute("5", { path: absPath, content: "绝对路径" });
	check("A7 absolute path", fs.readFileSync(absPath, "utf8") === "绝对路径");

	await tool.execute("6", { path: "./rel-dot.txt", content: "点斜杠" });
	check("A8 relative with ./ ", diskText("rel-dot.txt") === "点斜杠");
}

// ---------- B. 内容形态 ----------
section("B. content shapes");
{
	const special = "引号\"单引号'反斜杠\\制表\t空字符\u0000后\nEmoji 😀🎉\n尾换行\n";
	await tool.execute("b", { path: "special.txt", content: special });
	const raw = fs.readFileSync(path.join(cwd, "special.txt"));
	check("B1 special chars incl NUL roundtrip on disk", raw.equals(Buffer.from(special, "utf-8")));

	const big = "行内容填充。" + "x".repeat(100) + "\n".repeat(2);
	const bigContent = big.repeat(20000); // ~2.3MB
	const rb = await tool.execute("b", { path: "big.txt", content: bigContent });
	const diskBig = fs.readFileSync(path.join(cwd, "big.txt"));
	check("B2 large write byte-exact", diskBig.equals(Buffer.from(bigContent, "utf-8")));
	check("B3 large details bytes", rb.details.bytes === Buffer.byteLength(bigContent, "utf-8"));

	const chinese = "你好世界，这是中文内容。"
	const rc = await tool.execute("b", { path: "zh.txt", content: chinese });
	check("B4 chinese bytes counted utf8", rc.details.bytes === Buffer.byteLength(chinese, "utf-8") && diskText("zh.txt") === chinese);
}

// ---------- C. 错误路径 ----------
section("C. errors");
{
	await expectThrow("C1 empty path", () => tool.execute("e", { path: " ", content: "x" }), "path 不可为空");
	await expectThrow("C2 content not string", () => tool.execute("e", { path: "y.txt", content: 42 as unknown as string }), "content 必须为字串");
	await expectThrow("C3 path not string", () => tool.execute("e", { path: 1 as unknown as string, content: "x" }), "path 不可为空");
	await expectThrow("C4 NUL in path", () => tool.execute("e", { path: "bad\u0000name.txt", content: "x" }), "非法");

	fs.mkdirSync(path.join(cwd, "adir"));
	await expectThrow("C5 target is directory", () => tool.execute("e", { path: "adir", content: "x" }), "目标是目录");

	fs.writeFileSync(path.join(cwd, "blocker"), "我是档案");
	await expectThrow("C6 parent is file", () => tool.execute("e", { path: "blocker/child.txt", content: "x" }), "不是目录");
	check("C7 parent-file blocker untouched", fs.readFileSync(path.join(cwd, "blocker"), "utf8") === "我是档案");

	if (typeof process.getuid === "function" && process.getuid() !== 0) {
		const rodir = path.join(cwd, "ro");
		fs.mkdirSync(rodir);
		fs.chmodSync(rodir, 0o555);
		try {
			await expectThrow("C8 permission denied on create", () => tool.execute("e", { path: "ro/x.txt", content: "x" }), "权限不足");
		} finally {
			fs.chmodSync(rodir, 0o755);
		}
		const rofile = path.join(cwd, "rofile.txt");
		fs.writeFileSync(rofile, "旧");
		fs.chmodSync(rofile, 0o444);
		try {
			await expectThrow("C9 permission denied on overwrite", () => tool.execute("e", { path: "rofile.txt", content: "新" }), "权限不足");
			check("C10 read-only file content unchanged", fs.readFileSync(rofile, "utf8") === "旧");
		} finally {
			fs.chmodSync(rofile, 0o644);
		}
	} else {
		console.log("  SKIP C8-C10 (running as root)");
	}
}

// ---------- D. 并发与队列 ----------
section("D. mutation queue concurrency");
{
	// 顺序同文件写：最终内容为最后一次
	for (let i = 0; i < 10; i++) {
		await tool.execute("s", { path: "seq.txt", content: `第${i}版` });
	}
	check("D1 sequential same-file final content", diskText("seq.txt") === "第9版");

	// 并发同文件写：最终内容必为某一次写入的完整内容（无撕裂交错）
	const variants = Array.from({ length: 20 }, (_, i) => `变体-${i}\n`.repeat(300) + `END-${i}`);
	await Promise.all(variants.map((content) => tool.execute("c", { path: "race.txt", content })));
	const finalRace = diskText("race.txt");
	check("D2 concurrent same-file result is one whole write", variants.includes(finalRace), `len=${finalRace.length}`);

	// 并发不同文件写：全部成功且内容各自正确
	const files = Array.from({ length: 20 }, (_, i) => `par/file-${i}.txt`);
	await Promise.all(files.map((f, i) => tool.execute("c", { path: f, content: `文件${i}内容` })));
	check("D3 concurrent different-file writes all correct", files.every((f, i) => diskText(f) === `文件${i}内容`));

	// 失败后队列恢复：对 blocker/child 连错两次，再写合法路径成功
	await expectThrow("D4a failing write 1", () => tool.execute("c", { path: "blocker/child.txt", content: "x" }), "不是目录");
	await tool.execute("c", { path: "after-fail.txt", content: "恢复成功" });
	check("D4 queue recovers after failure", diskText("after-fail.txt") === "恢复成功");

	// abort 前置：已取消的 signal 直接抛错且不产生文件；之后同路径写入正常
	const ac = new AbortController();
	ac.abort();
	await expectThrow("D5 pre-aborted signal", () => tool.execute("c", { path: "aborted.txt", content: "不应出现" }, ac.signal), "Operation aborted");
	check("D6 aborted write creates nothing", !fs.existsSync(path.join(cwd, "aborted.txt")));
	await tool.execute("c", { path: "aborted.txt", content: "取消后正常写入" });
	check("D7 queue usable after abort", diskText("aborted.txt") === "取消后正常写入");
}

// ---------- E. 与 Read 的缓存一致性 ----------
section("E. read-cache consistency");
{
	const cache = new ReadCache();
	const wtool = createWriteTool(cwd, cache);
	const rtool = createReadTool(cwd, cache, { dedupInContext: true });
	await wtool.execute("e", { path: "shared.txt", content: "版本一\n" });
	const r1 = await rtool.execute("e", { path: "shared.txt" });
	check("E1 read v1", (r1.content[0] as { text: string }).text.includes("版本一"));
	await wtool.execute("e", { path: "shared.txt", content: "版本二完全不同\n" });
	const r2 = await rtool.execute("e", { path: "shared.txt" });
	const t2 = (r2.content[0] as { text: string }).text;
	check("E2 read after write sees new content (no stale)", t2.includes("版本二完全不同") && !t2.includes("去重提示"));
	const r3 = await rtool.execute("e", { path: "shared.txt" });
	check("E3 dedup re-arms after fresh read", r3.details.deduplicated === true);
}

// ---------- F. 路径解析（~ 展开） ----------
section("F. path resolution");
{
	const fakeHome = path.join(cwd, "home");
	fs.mkdirSync(fakeHome);
	const prevHome = process.env.HOME;
	process.env.HOME = fakeHome;
	try {
		await tool.execute("f", { path: "~/tilde.txt", content: "波浪展开" });
		check("F1 tilde expansion follows resolvePath", fs.readFileSync(path.join(fakeHome, "tilde.txt"), "utf8") === "波浪展开");
	} finally {
		if (prevHome === undefined) delete process.env.HOME;
		else process.env.HOME = prevHome;
	}
}

console.log(`\nTOTAL: ${passed} passed, ${failed} failed`);
if (failed > 0) {
	console.log("FAILURES:\n" + failures.map((f) => " - " + f).join("\n"));
}
process.exitCode = failed > 0 ? 1 : 0;
