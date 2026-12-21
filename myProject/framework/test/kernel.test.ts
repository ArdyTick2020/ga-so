/**
 * Kernel 层测试：覆盖 framework/kernel 下真实存在的能力
 * （工具协议、模式过滤、上下文压缩、Reasonix 死循环守卫、任务检查点、Prompt 模板、
 * 沙箱、工具运行器、MCP 客户端）。
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { createCodingTools } from "../kernel/tools/index.ts";
import { ReadCache } from "../foundation/cache.ts";
import { TrustStore } from "../foundation/trust.ts";
import { filterToolsByMode } from "../kernel/modes.ts";
import { createCompactionTransform, estimateTokens } from "../kernel/compaction.ts";
import { ReasonixEngine } from "../kernel/reasonix.ts";
import { CacheLedger, PrefixTracker, VolatileScratch } from "../kernel/cache-layers.ts";
import { TaskCheckpointStore } from "../kernel/task-checkpoint.ts";
import { PromptTemplateManager } from "../kernel/prompt-template.ts";
import { guardToolsSandbox } from "../kernel/sandbox.ts";
import { wrapTool } from "../kernel/tool-runner.ts";
import { connectMcpServers } from "../kernel/mcp.ts";

let passed = 0;
function assert(cond: boolean, msg: string) {
	if (!cond) throw new Error("断言失败: " + msg);
	console.log("  ✓ " + msg);
	passed += 1;
}

async function main() {
	const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "fw-kernel-"));

	console.log("[K1] 六工具协议（read/write/edit/ls/grep/bash）");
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
	await edit.execute("t5", { path: "a.txt", oldText: "line2", newText: "LINE-TWO" });
	assert(fs.readFileSync(path.join(cwd, "a.txt"), "utf8").includes("LINE-TWO"), "edit 精确替换");
	assert(cache.size === 0, "edit 失效该文件缓存");
	const l: any = await ls.execute("t5b", { path: "." });
	assert(l.content[0].text.includes("a.txt"), "ls 列出目录文件");
	const g: any = await grep.execute("t5c", { pattern: "LINE-TWO", path: "." });
	assert(g.content[0].text.includes("a.txt:2:"), "grep 检索出精确文件与行号");
	const b: any = await bash.execute("t6", { command: "echo hi-from-bash; ls" });
	assert(b.content[0].text.includes("hi-from-bash") && !b.isError, "bash 执行命令");

	console.log("[K2] 多模式工具过滤");
	const all = createCodingTools(cwd);
	const planTools = filterToolsByMode(all, "plan");
	assert(planTools.length === 3 && planTools.some((t) => t.name === "ls") && planTools.some((t) => t.name === "grep"), "plan 模式保留 read/ls/grep");
	const reviewTools = filterToolsByMode(all, "review");
	assert(reviewTools.length === 3, "review 模式只读三工具齐全");
	const defaultTools = filterToolsByMode(all, "default");
	assert(defaultTools.length === 6, "default 模式六工具齐全");

	console.log("[K3] 上下文压缩（防漂移锚点 + 增量摘要 + 锁定活跃目标）");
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
	const moreMessages = [
		...longMessages,
		{ role: "user", content: [{ type: "text", text: "第 12 轮新增需求：保持原有模块结构。".repeat(4) }], timestamp: Date.now() + 100 },
		{ role: "assistant", content: [{ type: "text", text: "第 12 轮回复确认。".repeat(4) }], timestamp: Date.now() + 101 },
	];
	const compacted2 = await transform(moreMessages);
	assert((compacted2[0] as any).content[0].text.includes("[上下文压缩]") && (compacted2[0] as any).content[0].text.includes("摘要v2"), "多轮后滚动摘要持续保留并增量更新");

	console.log("[K4] Reasonix 死循环守卫");
	const reasonix = new ReasonixEngine(new CacheLedger(), new PrefixTracker(), new VolatileScratch());
	const dupAssistant = { content: [{ type: "toolCall", name: "write", arguments: { path: "a", content: "x" } }] };
	// 真实死循环表现为「反复调用同一工具且始终失败/无新进展」→ progressSignals 归零，suspicion 累积
	const dupResult = [{ toolName: "write", isError: true, content: [{ type: "text", text: "EEXIST" }] }];
	let halted = false;
	let idleSeen = false;
	for (let i = 0; i < 8 && !halted; i++) {
		const decision = reasonix.evaluateTurn(dupAssistant, dupResult);
		if (decision.mode === "idle_observation") idleSeen = true;
		if (decision.confirmedLoop) halted = true;
	}
	assert(idleSeen, "无进展重复 → 先进入低成本 Idle 观察态");
	assert(halted, "重复相同失败工具调用无进展 → 确认死循环并停机");

	console.log("[K5] 任务检查点 + 续接分析");
	const ckptDir = fs.mkdtempSync(path.join(os.tmpdir(), "fw-ckpt-"));
	const ckpt = new TaskCheckpointStore(ckptDir);
	const started = ckpt.startTask("重构登录流程", 1, false);
	assert(started.goal === "重构登录流程" && started.status === "running", "startTask 建立运行态检查点");
	assert(ckpt.getSnapshot()?.goal === "重构登录流程", "getSnapshot 持久化可读");
	const analysis = ckpt.analyzeContinuation("继续", [], false);
	assert(analysis.isContinuation === true, "isContinuationInstruction 命中「继续」");
	const rb = ckpt.formatRecoveryBlock(started, undefined);
	assert(rb.includes("重构登录流程"), "formatRecoveryBlock 回填目标");

	console.log("[K6] Prompt 模板装配");
	const ptDir = fs.mkdtempSync(path.join(os.tmpdir(), "fw-pt-"));
	const ptm = new PromptTemplateManager(ptDir);
	const normal = ptm.assembleRequestPrompt({
		rawUserInput: "帮我做 X",
		historyMessages: [],
		checkpointStore: ckpt,
	});
	assert(normal.assembledPrompt.includes("帮我做 X"), "默认模板把 {{user_input}} 替换为用户原问题");
	assert(normal.continuation.isContinuation === false, "普通输入不触发续接分析");
	// 将检查点标记为已中断后，续接指令应命中并注入目标
	ckpt.markInterrupted("测试中断", "某中断点", "interrupted");
	const cont = ptm.assembleRequestPrompt({
		rawUserInput: "继续",
		historyMessages: [],
		checkpointStore: ckpt,
	});
	assert(cont.continuation.isContinuation === true && Boolean(cont.continuation.checkpoint), "续接指令命中已中断检查点");
	assert(cont.assembledPrompt.includes("重构登录流程"), "续接装配注入检查点目标");

	console.log("[K7] 沙箱路径/命令越界拦截");
	const guarded = guardToolsSandbox(createCodingTools(cwd, cache), cwd);
	let threw = false;
	try {
		await guarded.find((t) => t.name === "read")!.execute("s1", { path: "/etc/passwd" });
	} catch {
		threw = true;
	}
	assert(threw, "沙箱拒绝读取工作区外绝对路径");
	let cmdThrew = false;
	try {
		await guarded.find((t) => t.name === "bash")!.execute("s2", { command: "cat ../secret" });
	} catch {
		cmdThrew = true;
	}
	assert(cmdThrew, "沙箱拒绝含 .. 上跳的命令");

	console.log("[K8] 工具运行器：信任闸门 + 超时");
	const trustDir = fs.mkdtempSync(path.join(os.tmpdir(), "fw-ktrust-"));
	const trust = new TrustStore(trustDir);
	const denied = wrapTool(write, { cwd, trust, confirm: async () => false, defaultTimeoutMs: 60_000 });
	const denyRes: any = await denied.execute("x1", { path: "b.txt", content: "blocked" });
	assert(denyRes.isError && denyRes.details?.blocked, "未信任且拒绝确认 → 写工具被拦截");
	assert(!fs.existsSync(path.join(cwd, "b.txt")), "拦截后文件未写入");
	const trusted = wrapTool(write, { cwd, trust, confirm: async () => true, defaultTimeoutMs: 60_000 });
	const allowRes: any = await trusted.execute("x2", { path: "c.txt", content: "ok" });
	assert(!allowRes.isError && fs.existsSync(path.join(cwd, "c.txt")), "确认信任后写入放行");
	const timedOut = wrapTool(bash, { cwd, trust, confirm: async () => true, defaultTimeoutMs: 200 });
	const toRes: any = await timedOut.execute("x3", { command: "sleep 2" });
	assert(toRes.isError, "超时后工具被中止并标记错误");

	console.log("[K9] MCP 客户端（无服务器）");
	const mcp = await connectMcpServers([]);
	assert(mcp.tools.length === 0 && mcp.errors.length === 0, "空服务器列表返回空工具且无错误（接口契约不变）");

	console.log(`\n✅ Kernel 层测试通过（${passed} 项断言）`);
}

main().catch((err) => {
	console.error("\n❌ Kernel 层测试失败:", err);
	process.exit(1);
});
