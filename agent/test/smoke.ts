import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { buildAgent } from "../src/agent-factory.ts";
import { createCodingTools } from "../src/tools/index.ts";
import { ReadCache } from "../src/cache.ts";
import { TrustStore } from "../src/trust.ts";
import { wrapTool } from "../src/tool-runner.ts";
import { isRetryableError } from "../src/retry.ts";
import { filterToolsByMode } from "../src/modes.ts";

function assert(cond: boolean, msg: string) {
	if (!cond) throw new Error("断言失败: " + msg);
	console.log("  ✓ " + msg);
}

async function main() {
	const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "mini-pi-smoke-"));
	const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "mini-pi-data-"));

	console.log("[1] 工具层单测（缓存 + 六工具）");
	const cache = new ReadCache();
	const tools = createCodingTools(cwd, cache);
	const byName = new Map(tools.map((t) => [t.name, t]));
	const read = byName.get("read")!;
	const write = byName.get("write")!;
	const edit = byName.get("edit")!;
	const ls = byName.get("ls")!;
	const grep = byName.get("grep")!;
	const bash = byName.get("bash")!;
	await write.execute("t1", { path: "a.txt", content: "line1\nline2\nline3\n" });
	assert(fs.existsSync(path.join(cwd, "a.txt")), "write 创建文件");
	await read.execute("t2", { path: "a.txt" });
	await read.execute("t3", { path: "a.txt" });
	assert(cache.size === 1, "read 命中缓存（同文件只缓存一份）");
	const r: any = await read.execute("t4", { path: "a.txt" });
	assert(r.content[0].text.includes("1\tline1"), "read 返回带行号内容");
	const e: any = await edit.execute("t5", { path: "a.txt", oldText: "line2", newText: "LINE-TWO" });
	assert(fs.readFileSync(path.join(cwd, "a.txt"), "utf8").includes("LINE-TWO"), "edit 精确替换");
	assert(cache.size === 0, "edit 失效该文件缓存");
	const l: any = await ls.execute("t5b", { path: "." });
	assert(l.content[0].text.includes("a.txt"), "ls 列出目录文件");
	const g: any = await grep.execute("t5c", { pattern: "LINE-TWO", path: "." });
	assert(g.content[0].text.includes("a.txt:2:"), "grep 检索出精确文件与行号");
	const b: any = await bash.execute("t6", { command: "echo hi-from-bash; ls" });
	assert(b.content[0].text.includes("hi-from-bash") && !b.isError, "bash 执行命令");

	console.log("[2] Agent 闭环（demo 假模型 → 触达 write/read 工具）");
	const runtime = await buildAgent({ cwd, dataDir, demo: true });
	const agent = runtime.agent;
	await agent.prompt("帮我写个文件再读回来");
	const out = fs.readFileSync(path.join(cwd, "smoke-output.txt"), "utf8");
	assert(out.includes("hello from mini-pi"), "Agent 驱动 write 工具落盘");

	const messages = agent.state.messages;
	const assistantText = messages
		.filter((m) => m.role === "assistant")
		.flatMap((m) => m.content ?? [])
		.filter((c: any) => c.type === "text")
		.map((c: any) => c.text)
		.join(" ");
	assert(assistantText.includes("冒烟测试完成"), "Agent 完成多轮 loop 并输出最终答复");
	assert(messages.filter((m) => m.role === "toolResult").length >= 2, "工具结果回灌 ≥2 条");

	console.log("[3] 持久化 + 备份/回滚 + 导出");
	const persisted = runtime.store.load();
	assert(persisted.length >= messages.length, "会话已落盘 jsonl 并可加载");

	const snapshot = runtime.store.backup(messages, "test");
	assert(fs.existsSync(snapshot), "快照文件已生成");
	const restored = runtime.store.rollback(0);
	assert(restored.length === messages.length, "按序号回滚恢复消息列表");

	const mdPath = path.join(cwd, "session.md");
	runtime.store.exportToFile(messages, mdPath);
	const md = fs.readFileSync(mdPath, "utf8");
	assert(md.includes("# 对话历史导出") && md.includes("助手"), "Markdown 导出含标题与助手内容");

	console.log("[4] 上下文压缩（防漂移锚点 + 多轮滚动摘要 + 读取去重）");
	const { createCompactionTransform, estimateTokens } = await import("../src/compaction.ts");
	const longMessages: any[] = [];
	for (let i = 0; i < 12; i++) {
		longMessages.push({ role: "user", content: [{ type: "text", text: `第 ${i} 轮讨论方案 ${i}，路径 src/module-${i}.ts。`.repeat(6) }], timestamp: Date.now() + i * 2 });
		longMessages.push({ role: "assistant", content: [{ type: "text", text: `记录第 ${i} 轮结论：module-${i}，npm run build。`.repeat(4) }], timestamp: Date.now() + i * 2 + 1 });
	}
	assert(estimateTokens(longMessages) > 0, "token 估算有效");
	let summaryCalls = 0;
	const mockStreamFn = (() => {
		summaryCalls += 1;
		return { result: async () => ({ role: "assistant", content: [{ type: "text", text: `摘要v${summaryCalls}：保留 module-N 路径与 build 命令。` }] }) };
	}) as any;
	const transform = createCompactionTransform({ model: { contextWindow: 200 } as any, streamFn: mockStreamFn, contextWindow: 200 }, { retainRecent: 4 });
	const compacted = await transform(longMessages);
	assert(compacted.length === 1 + 4, `压缩后 = 摘要 1 + 最近 4（实际 ${compacted.length}）`);
	assert((compacted[0] as any).content[0].text.includes("[上下文压缩]") && (compacted[0] as any).content[0].text.includes("初始核心目标"), "头部包含压缩锚点与初始核心目标");

	// 多轮继续追加后再次压缩：摘要必须继续保留并增量更新，绝不丢失
	const moreMessages = [
		...longMessages,
		{ role: "user", content: [{ type: "text", text: "第 12 轮新增需求：保持原有模块结构。".repeat(4) }], timestamp: Date.now() + 100 },
		{ role: "assistant", content: [{ type: "text", text: "第 12 轮回复确认。".repeat(4) }], timestamp: Date.now() + 101 },
	];
	const compacted2 = await transform(moreMessages);
	assert((compacted2[0] as any).content[0].text.includes("[上下文压缩]") && (compacted2[0] as any).content[0].text.includes("摘要v2"), "多轮后滚动摘要持续保留并增量更新");

	// 大窗口单轮多工具爆窗演练：必须锁定当前 user 目标，绝不出现孤立 toolResult
	const bigTurn: any[] = [
		{ role: "user", content: [{ type: "text", text: "初始任务：重构 auth 登录流程并保留错误码兼容。" }], timestamp: 1000 },
		{ role: "assistant", content: [{ type: "text", text: "好的，先看入口。" }], timestamp: 1001 },
		{ role: "user", content: [{ type: "text", text: "请修复 login.ts 的 token 过期校验 bug" }], timestamp: 1002 },
	];
	for (let k = 0; k < 10; k++) {
		bigTurn.push({
			role: "assistant",
			content: [{ type: "toolCall", id: `c${k}`, name: "read", arguments: { path: `src/f${k}.ts` } }],
			timestamp: 1010 + k * 2,
		});
		bigTurn.push({
			role: "toolResult",
			toolCallId: `c${k}`,
			toolName: "read",
			content: [{ type: "text", text: `line ${k} `.repeat(320) }],
			timestamp: 1011 + k * 2,
		});
	}
	const bigTransform = createCompactionTransform({
		model: { contextWindow: 6000 } as any,
		streamFn: mockStreamFn,
		contextWindow: 6000,
	});
	const bigCompacted = await bigTransform(bigTurn);
	assert(
		bigCompacted.some((m: any) => m.role === "user" && JSON.stringify(m.content).includes("token 过期校验 bug")),
		"单轮重度工具调用压缩后依然保留当前活跃 user 目标",
	);
	assert(
		bigCompacted.every((m: any, i: number) => m.role !== "toolResult" || (i > 0 && bigCompacted[i - 1].role !== "user")),
		"压缩后不存在失去前置 assistant 的孤立 toolResult",
	);

	// 活跃上下文重复读取去重校验
	const dedupRead = createCodingTools(cwd, cache).find((t) => t.name === "read")!;
	const dedupTool = (await import("../src/tools/read.ts")).createReadTool(cwd, cache, { dedupInContext: true });
	assert(Boolean(dedupRead), "基础 read 工具存在");
	const d1: any = await dedupTool.execute("d1", { path: "a.txt" });
	const d2: any = await dedupTool.execute("d2", { path: "a.txt" });
	assert(d1.content[0].text.includes("LINE-TWO"), "首次读取返回全文");
	assert(d2.details?.deduplicated === true && d2.content[0].text.includes("去重提示"), "同上下文重复读取未改文件被去重拦截");

	console.log("[5] 重试策略判定");
	assert(isRetryableError(new Error("429 Too Many Requests")), "429 可重试");
	assert(isRetryableError(new Error("503 overloaded")), "503/过载 可重试");
	assert(!isRetryableError(new Error("401 authentication fails")), "401 不重试");
	assert(!isRetryableError(new Error("insufficient_quota")), "配额不足 不重试");

	console.log("[6] 信任闸门 + 工具超时");
	const trust = new TrustStore(fs.mkdtempSync(path.join(os.tmpdir(), "mini-pi-trust-")));
	const denied = wrapTool(write, { cwd, trust, confirm: async () => false, defaultTimeoutMs: 60_000 });
	const denyRes: any = await denied.execute("x1", { path: "b.txt", content: "blocked" });
	assert(denyRes.isError && denyRes.details.blocked, "未信任且拒绝确认 → 写工具被拦截");
	assert(!fs.existsSync(path.join(cwd, "b.txt")), "拦截后文件未写入");

	const trusted = wrapTool(write, { cwd, trust, confirm: async () => true, defaultTimeoutMs: 60_000 });
	const allowRes: any = await trusted.execute("x2", { path: "c.txt", content: "ok" });
	assert(!allowRes.isError && fs.existsSync(path.join(cwd, "c.txt")), "确认信任后写入放行");

	const timedOut = wrapTool(bash, { cwd, trust, confirm: async () => true, defaultTimeoutMs: 200 });
	const toRes: any = await timedOut.execute("x3", { command: "sleep 2" });
	assert(toRes.isError, "超时后工具被中止并标记错误");

	console.log("[7] 多模式工具过滤");
	const all = createCodingTools(cwd);
	const planTools = filterToolsByMode(all, "plan");
	assert(
		planTools.length === 4 &&
			planTools.some((t) => t.name === "ls") &&
			planTools.some((t) => t.name === "grep") &&
			planTools.some((t) => t.name === "listf"),
		"plan 模式保留 read / ls / grep / listf（只读四工具）",
	);
	const reviewTools = filterToolsByMode(all, "review");
	assert(reviewTools.length === 4, "review 模式只读四工具齐全（含 listf）");
	const defaultTools = filterToolsByMode(all, "default");
	assert(defaultTools.length === 7, "default 模式七工具齐全（含 listf）");

	console.log("\n✅ 冒烟测试通过");
	console.log("产物目录:", cwd, "数据目录:", dataDir);
}

main().catch((err) => {
	console.error("\n❌ 冒烟测试失败:", err);
	process.exit(1);
});
