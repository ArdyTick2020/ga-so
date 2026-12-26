/**
 * 文件类五工具（read/write/grep/glob/listf）协议接入全功能测试（propmt-9 §9.2–9.8）。
 *
 * 全部用例经 Runtime Protocol（executeToolCall）→ bin.ts 工厂产物 → 工具内部实现；
 * 不绕过 bin.ts。每个用例使用独立临时目录（§9.8），断言真实文件系统效果（§14.2）。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { executeToolCall, toolResultToMessage, type ToolRegistry } from "../../protocol/index.ts";
import { createAgentToolRegistry } from "../../protocol/agent-tools.ts";
import type { ToolResult } from "../../../framework2/kernel/tool-protocol.ts";

function withTemp(run: (dir: string, registry: ToolRegistry) => Promise<void>): (t: import("node:test").TestContext) => Promise<void> {
	return async () => {
		const dir = mkdtempSync(join(tmpdir(), "agent9fs-"));
		const registry = createAgentToolRegistry({ cwd: dir, taskOptions: { dataDir: join(dir, "task-data") } });
		try {
			await run(dir, registry);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	};
}

function exec(registry: ToolRegistry, name: string, args: Record<string, unknown>, callId: string): Promise<ToolResult> {
	return executeToolCall(registry, { callId, name, arguments: args as never });
}

const text = (r: ToolResult): string => (r.content[0]?.type === "text" ? r.content[0].text : "");
const details = (r: ToolResult): Record<string, unknown> => ((r.status === "success" ? r.providerExtra?.["details"] : undefined) as Record<string, unknown>) ?? {};

/* ================= read ================= */

test("read：行号正文 + 中文内容（真实内容断言）", withTemp(async (dir, registry) => {
	writeFileSync(join(dir, "笔记.txt"), "你好世界\n第二行内容\n第三行");
	const r = await exec(registry, "read", { path: "笔记.txt" }, "c1");
	assert.equal(r.status, "success");
	assert.match(text(r), /1\t你好世界/);
	assert.match(text(r), /2\t第二行内容/);
	const d = details(r);
	assert.equal(d["totalLines"], 3);
	assert.equal(d["shown"], 3);
}));

test("read：offset/limit 分页（显示区间 + 续读提示在正文中）", withTemp(async (dir, registry) => {
	writeFileSync(join(dir, "f.txt"), Array.from({ length: 10 }, (_, i) => `line-${i + 1}`).join("\n"));
	const r = await exec(registry, "read", { path: "f.txt", offset: 3, limit: 2 }, "c1");
	assert.equal(r.status, "success");
	assert.match(text(r), /3\tline-3/);
	assert.match(text(r), /4\tline-4/);
	assert.doesNotMatch(text(r), /5\tline-5/);
	assert.match(text(r), /offset=5/); // 工具自带的续读提示（信息不丢失）
	assert.equal(r.status === "success" && r.completion, "complete"); // 显式分页不算截断
}));

test("read：超上限截断 → completion=partial + continuation 续取令牌", withTemp(async (dir, registry) => {
	writeFileSync(join(dir, "big.txt"), Array.from({ length: 2500 }, (_, i) => `row-${i + 1}`).join("\n"));
	const r = await exec(registry, "read", { path: "big.txt" }, "c1");
	assert.equal(r.status, "success");
	if (r.status === "success") {
		assert.equal(r.completion, "partial");
		assert.equal(r.moreAvailable, true);
		assert.equal(r.continuation, "2001");
	}
	const next = await exec(registry, "read", { path: "big.txt", offset: Number(r.status === "success" ? r.continuation : 1) }, "c2");
	assert.match(text(next), /2001\trow-2001/); // 续取令牌可用
}));

test("read：空文件 → success+complete（空结果≠失败）；不存在 → failure（原因保留）", withTemp(async (dir, registry) => {
	writeFileSync(join(dir, "empty.txt"), "");
	const r1 = await exec(registry, "read", { path: "empty.txt" }, "c1");
	assert.equal(r1.status, "success");
	if (r1.status === "success") {
		assert.equal(r1.completion, "complete");
		assert.equal(r1.content.length >= 1, true); // 元信息行仍在
	}
	const r2 = await exec(registry, "read", { path: "ghost.txt" }, "c2");
	assert.equal(r2.status, "failure");
	if (r2.status === "failure") assert.match(r2.error.message, /文件不存在/);
}));

test("read：参数校验（缺 path → invalid_arguments；对象类型 path 不可纠正）", withTemp(async (_dir, registry) => {
	const r1 = await exec(registry, "read", {}, "c1");
	assert.equal(r1.status === "failure" ? r1.error.code : "", "invalid_arguments");
	if (r1.status === "failure") assert.match(r1.error.message, /path/); // 逐字段定位
	const r2 = await exec(registry, "read", { path: { nested: true } }, "c2");
	assert.equal(r2.status === "failure" ? r2.error.code : "", "invalid_arguments");
}));

test("read：图片文件 → 图片内容块（协议 mediaType 映射）", withTemp(async (dir, registry) => {
	// 最小合法 PNG（1x1 白色像素）
	const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
	writeFileSync(join(dir, "pixel.png"), png);
	const r = await exec(registry, "read", { path: "pixel.png" }, "c1");
	assert.equal(r.status, "success");
	if (r.status === "success") {
		const imageBlock = r.content.find((c) => c.type === "image");
		assert.ok(imageBlock, "应返回图片内容块");
		if (imageBlock.type === "image") assert.equal(imageBlock.mediaType, "image/png");
	}
}));

/* ================= write ================= */

test("write：创建新文件 + 真实落盘 + 父目录自动创建", withTemp(async (dir, registry) => {
	const r = await exec(registry, "write", { path: "深/层/目录/新文件.txt", content: "中文内容\n第二行" }, "c1");
	assert.equal(r.status, "success");
	assert.equal(readFileSync(join(dir, "深/层/目录/新文件.txt"), "utf-8"), "中文内容\n第二行"); // §14.2 真实验证
}));

test("write：整档覆盖写入（旧内容被替换）", withTemp(async (dir, registry) => {
	writeFileSync(join(dir, "f.txt"), "旧内容");
	const r = await exec(registry, "write", { path: "f.txt", content: "新内容" }, "c1");
	assert.equal(r.status, "success");
	assert.equal(readFileSync(join(dir, "f.txt"), "utf-8"), "新内容");
}));

test("write：参数校验（缺 content → invalid_arguments；写入后可被 read 读回——组合链）", withTemp(async (dir, registry) => {
	const r1 = await exec(registry, "write", { path: "x.txt" }, "c1");
	assert.equal(r1.status === "failure" ? r1.error.code : "", "invalid_arguments");
	await exec(registry, "write", { path: "组合.txt", content: "组合内容" }, "c2");
	const r3 = await exec(registry, "read", { path: "组合.txt" }, "c3");
	assert.match(text(r3), /组合内容/); // §9.7 write→read 组合
}));

/* ================= grep ================= */

function setupTree(dir: string): void {
	mkdirSync(join(dir, "lib"), { recursive: true });
	writeFileSync(join(dir, "app.ts"), "const alpha = 1;\nconst Beta = 2;\n// TODO: fix alpha\n");
	writeFileSync(join(dir, "lib", "util.ts"), "export const gamma = 3;\n");
	writeFileSync(join(dir, "readme.md"), "# alpha 文档\n");
	mkdirSync(join(dir, "node_modules", "pkg"), { recursive: true });
	writeFileSync(join(dir, "node_modules", "pkg", "index.js"), "const alpha = 99;\n");
}

test("grep：content 模式（path:line: 内容 + matches 结构化明细保全）", withTemp(async (dir, registry) => {
	setupTree(dir);
	const r = await exec(registry, "grep", { pattern: "alpha" }, "c1");
	assert.equal(r.status, "success");
	assert.match(text(r), /app\.ts:1: const alpha = 1;/);
	const d = details(r);
	assert.ok(Array.isArray(d["matches"]) && (d["matches"] as unknown[]).length >= 2);
	assert.equal(r.status === "success" && r.completion, "complete");
}));

test("grep：files / count 模式分别测试", withTemp(async (dir, registry) => {
	setupTree(dir);
	const files = await exec(registry, "grep", { pattern: "alpha", outputMode: "files" }, "c1");
	assert.match(text(files), /app\.ts/);
	const count = await exec(registry, "grep", { pattern: "alpha", outputMode: "count" }, "c2");
	assert.match(text(count), /app\.ts:2/);
}));

test("grep：literal / ignoreCase / wholeWord / invertMatch / include 过滤", withTemp(async (dir, registry) => {
	setupTree(dir);
	const literal = await exec(registry, "grep", { pattern: "alpha = 1", literal: true }, "c1");
	assert.match(text(literal), /app\.ts:1/);
	const ci = await exec(registry, "grep", { pattern: "ALPHA", ignoreCase: true, outputMode: "files" }, "c2");
	assert.match(text(ci), /app\.ts/);
	const word = await exec(registry, "grep", { pattern: "Beta", wholeWord: true, outputMode: "count" }, "c3");
	assert.match(text(word), /app\.ts:1/);
	const inverted = await exec(registry, "grep", { pattern: "alpha", invertMatch: true, path: "app.ts" }, "c4");
	assert.match(text(inverted), /Beta = 2/);
	const onlyMd = await exec(registry, "grep", { pattern: "alpha", include: "*.md" }, "c5");
	assert.match(text(onlyMd), /readme\.md/);
	assert.doesNotMatch(text(onlyMd), /app\.ts:\d/);
}));

test("grep：上下文行（before/afterContext）", withTemp(async (dir, registry) => {
	setupTree(dir);
	const r = await exec(registry, "grep", { pattern: "Beta", path: "app.ts", context: 1 }, "c1");
	assert.match(text(r), /const alpha = 1;/);
	assert.match(text(r), /TODO: fix alpha/);
}));

test("grep：maxResults 截断 → completion=truncated（上限信息保留在明细）", withTemp(async (dir, registry) => {
	writeFileSync(join(dir, "many.txt"), Array.from({ length: 50 }, (_, i) => `hit ${i}`).join("\n"));
	const r = await exec(registry, "grep", { pattern: "hit", path: "many.txt", maxResults: 5 }, "c1");
	assert.equal(r.status, "success");
	if (r.status === "success") {
		assert.equal(r.completion, "truncated");
		assert.equal((details(r)["stats"] as { truncated?: boolean } | undefined)?.truncated, true);
	}
}));

test("grep：无匹配 → success（空结果≠失败）；不支持语法明确报错；路径不存在 → failure", withTemp(async (dir, registry) => {
	setupTree(dir);
	const none = await exec(registry, "grep", { pattern: "zzz-not-there" }, "c1");
	assert.equal(none.status, "success");
	assert.match(text(none), /无匹配内容/);
	const lookahead = await exec(registry, "grep", { pattern: "a(?=b)" }, "c2");
	assert.equal(lookahead.status, "failure"); // RE2 不支持 lookahead，明确报错不降级
	const missing = await exec(registry, "grep", { pattern: "a", path: "ghost-dir" }, "c3");
	assert.equal(missing.status, "failure");
	if (missing.status === "failure") assert.match(missing.error.message, /不存在/);
}));

test("grep：中文字符与多目标 paths 合并", withTemp(async (dir, registry) => {
	writeFileSync(join(dir, "a.txt"), "中文关键词在这里\n");
	writeFileSync(join(dir, "b.txt"), "没有目标词\n");
	const r = await exec(registry, "grep", { pattern: "关键词", paths: ["a.txt", "b.txt"] }, "c1");
	assert.match(text(r), /a\.txt:1/);
}));

/* ================= glob ================= */

test("glob：单模式 / ** 递归 / 大小写与扩展", withTemp(async (dir, registry) => {
	setupTree(dir);
	const ts = await exec(registry, "glob", { pattern: "**/*.ts" }, "c1");
	assert.equal(ts.status, "success");
	assert.match(text(ts), /app\.ts/);
	assert.ok(text(ts).includes("lib/util.ts"));
	const brace = await exec(registry, "glob", { pattern: "**/*.{md,ts}" }, "c2");
	assert.match(text(brace), /readme\.md/);
	const d = details(ts);
	assert.equal(typeof d["count"], "number");
}));

test("glob：ignore / onlyDirectories / dot / absolute", withTemp(async (dir, registry) => {
	setupTree(dir);
	writeFileSync(join(dir, ".hidden.txt"), "x");
	const ignored = await exec(registry, "glob", { pattern: "**/*", ignore: ["node_modules/**", "lib/**"] }, "c1");
	assert.match(text(ignored), /app\.ts/);
	assert.doesNotMatch(text(ignored), /util\.ts/);
	const dirs = await exec(registry, "glob", { pattern: "**/*", onlyDirectories: true, dot: true }, "c2");
	assert.match(text(dirs), /lib/);
	const abs = await exec(registry, "glob", { pattern: "app.ts", absolute: true }, "c3");
	assert.ok(text(abs).includes(dir.slice(0, 20)));
}));

test("glob：maxResults 截断 → truncated；不存在的根 → failure；空结果 → success", withTemp(async (dir, registry) => {
	setupTree(dir);
	const trunc = await exec(registry, "glob", { pattern: "**/*", maxResults: 2 }, "c1");
	assert.equal(trunc.status === "success" && trunc.completion, "truncated");
	const missing = await exec(registry, "glob", { pattern: "*.ts", cwd: "ghost-root" }, "c2");
	assert.equal(missing.status, "failure");
	const empty = await exec(registry, "glob", { pattern: "**/*.xyz" }, "c3");
	assert.equal(empty.status, "success");
	assert.match(text(empty), /0|empty|无|none/i);
}));

/* ================= listf ================= */

test("listf：默认层级树 + depth 控制 + showSizes/showDates", withTemp(async (dir, registry) => {
	setupTree(dir);
	const r = await exec(registry, "listf", { path: "." }, "c1");
	assert.equal(r.status, "success");
	assert.match(text(r), /app\.ts/);
	assert.match(text(r), /lib/);
	const shallow = await exec(registry, "listf", { depth: 1 }, "c2");
	assert.match(text(shallow), /app\.ts/);
	const sized = await exec(registry, "listf", { showSizes: true, showDates: true, depth: 1 }, "c3");
	assert.match(text(sized), /B\b|bytes|字节/i);
}));

test("listf：sort（size/dirsFirst）/ pattern 子串与正则 / onlyDirs", withTemp(async (dir, registry) => {
	setupTree(dir);
	writeFileSync(join(dir, "big.bin"), Buffer.alloc(2048, "x"));
	const bySize = await exec(registry, "listf", { sort: "size", depth: 1, showSizes: true }, "c1");
	const lines = text(bySize).split("\n").filter((l) => l.includes("big.bin") || l.includes("app.ts"));
	if (lines.length >= 2) assert.ok(lines.findIndex((l) => l.includes("big.bin")) < lines.findIndex((l) => l.includes("app.ts")), "大文件应排前面");
	const filter = await exec(registry, "listf", { pattern: "util", depth: 3 }, "c2");
	assert.match(text(filter), /util\.ts/);
	assert.doesNotMatch(text(filter), /app\.ts/);
	const regex = await exec(registry, "listf", { pattern: "^app\\.ts$", patternIsRegex: true, depth: 1 }, "c3");
	assert.match(text(regex), /app\.ts/);
	const dirsOnly = await exec(registry, "listf", { onlyDirs: true }, "c4");
	assert.doesNotMatch(text(dirsOnly), /app\.ts/);
}));

test("listf：limit 预算 → unlisted 标记（不丢失折叠信息）；不存在路径 → failure", withTemp(async (dir, registry) => {
	for (let i = 0; i < 30; i++) writeFileSync(join(dir, `file-${String(i).padStart(2, "0")}.txt`), "x");
	const budget = await exec(registry, "listf", { limit: 5, depth: 1, trimRoot: true }, "c1");
	assert.equal(budget.status, "success");
	assert.match(text(budget), /受预算限制|未展开|未列出/); // 预算/折叠信息显式保留（Broot unlisted 语义）
	assert.equal((text(budget).match(/file-\d\d\.txt/g) ?? []).length < 30, true); // 超出预算的条目被折叠
	const missing = await exec(registry, "listf", { path: "ghost" }, "c2");
	assert.equal(missing.status, "failure");
}));

/* ================= 跨工具组合（§9.7） ================= */

test("组合链：glob 发现 → grep 定位 → read 验证内容 → write 修改 → read 复核", withTemp(async (dir, registry) => {
	mkdirSync(join(dir, "src"));
	writeFileSync(join(dir, "src", "alpha.ts"), "export const answer = 41;\n");
	const found = await exec(registry, "glob", { pattern: "src/**/*.ts" }, "c1");
	assert.match(text(found), /alpha\.ts/);
	const hit = await exec(registry, "grep", { pattern: "answer", outputMode: "content" }, "c2");
	assert.match(text(hit), /alpha\.ts:1/);
	const before = await exec(registry, "read", { path: "src/alpha.ts" }, "c3");
	assert.match(text(before), /answer = 41/);
	await exec(registry, "write", { path: "src/alpha.ts", content: "export const answer = 42;\n" }, "c4");
	const after = await exec(registry, "read", { path: "src/alpha.ts" }, "c5");
	assert.match(text(after), /answer = 42/);
	// 全链结果可转为协议消息（模型可继续处理）
	const message = toolResultToMessage(after, { toolName: "read" });
	assert.equal(message.isError, false);
	assert.equal(existsSync(join(dir, "src", "alpha.ts")), true);
}));

test("组合链：多工具并行调用结果关联正确（不同 callId 互不混淆）", withTemp(async (dir, registry) => {
	setupTree(dir);
	const [g, l, rd] = await Promise.all([
		exec(registry, "grep", { pattern: "gamma" }, "call_g"),
		exec(registry, "listf", { depth: 1 }, "call_l"),
		exec(registry, "read", { path: "app.ts" }, "call_r"),
	]);
	assert.equal(g.callId, "call_g");
	assert.equal(l.callId, "call_l");
	assert.equal(rd.callId, "call_r");
	assert.match(text(g), /gamma/);
	assert.match(text(rd), /alpha = 1/);
}));
