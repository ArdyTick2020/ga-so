/**
 * Orchestration 层测试：覆盖 framework/orchestration/agent-factory.ts 的 buildAgent，
 * 验证其组装出的 MiniPiRuntime 能驱动真实（demo 假模型）多轮闭环，并暴露正确的子系统。
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { buildAgent } from "../orchestration/agent-factory.ts";

let passed = 0;
function assert(cond: boolean, msg: string) {
	if (!cond) throw new Error("断言失败: " + msg);
	console.log("  ✓ " + msg);
	passed += 1;
}

async function main() {
	const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "fw-orch-"));
	const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "fw-orch-data-"));

	console.log("[O1] buildAgent 组装运行时");
	const runtime = await buildAgent({ cwd, dataDir, demo: true });
	assert(typeof runtime.agent?.prompt === "function", "runtime.agent 暴露 prompt");
	assert(typeof runtime.stats?.summary === "function", "runtime.stats 暴露 summary");
	assert(typeof runtime.store?.save === "function", "runtime.store 暴露 save");
	assert(typeof runtime.checkpointStore?.startTask === "function", "runtime.checkpointStore 暴露 startTask");
	assert(typeof runtime.promptTemplates?.assembleRequestPrompt === "function", "runtime.promptTemplates 暴露 assembleRequestPrompt");
	assert(typeof runtime.reasonix?.getOptimizationSummary === "function", "runtime.reasonix 暴露 getOptimizationSummary");
	assert(Array.isArray(runtime.agent.state.tools) && runtime.agent.state.tools.length >= 6, "agent.state.tools 包含六工具");

	console.log("[O2] demo 假模型驱动 Agent 闭环（write + read + 最终答复）");
	await runtime.agent.prompt("帮我写个文件再读回来");
	const out = fs.readFileSync(path.join(cwd, "smoke-output.txt"), "utf8");
	assert(out.includes("hello from mini-pi"), "Agent 驱动 write 工具落盘");

	const messages: any[] = runtime.agent.state.messages;
	const assistantText = messages
		.filter((m) => m.role === "assistant")
		.flatMap((m) => m.content ?? [])
		.filter((c: any) => c.type === "text")
		.map((c: any) => c.text)
		.join(" ");
	assert(assistantText.includes("冒烟测试完成"), "Agent 完成多轮 loop 并输出最终答复");
	assert(messages.filter((m) => m.role === "toolResult").length >= 2, "工具结果回灌 ≥2 条");

	console.log("[O3] 会话持久化可由 runtime 落盘并加载");
	const persisted = runtime.store.load();
	assert(persisted.length >= messages.length, "会话已落盘 jsonl 并可加载");

	console.log("[O4] 检查点管理能力");
	const snap: any = runtime.checkpointStore.startTask("编排测试目标", 1, false);
	assert(snap && typeof snap.taskId === "string" && snap.goal === "编排测试目标", "checkpointStore 可建立含标识与目标的检查点");
	assert(runtime.checkpointStore.getSnapshot()?.goal === "编排测试目标", "getSnapshot 可读回检查点");

	console.log(`\n✅ Orchestration 层测试通过（${passed} 项断言）`);
}

main().catch((err) => {
	console.error("\n❌ Orchestration 层测试失败:", err);
	process.exit(1);
});
