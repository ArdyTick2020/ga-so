/**
 * runtime/model 真实集成测试（propmt-8 §13.19：Mock 不代替真实集成验证）。
 *
 * 定位：与 model.test.ts（协议级 Mock）明确区分——本文件在凭证可用时对
 * 真实第三方 API 发起最小请求（非流式 + 流式各一次），验证 SDK 客户端
 * 初始化、鉴权、wire 适配与真实响应解析的全链路。
 *
 * 凭证来源：环境变量 DEEPSEEK_API_KEY / OPENAI_API_KEY / ANTHROPIC_API_KEY
 * （三选一即跑该 Provider 的集成用例）。全部缺失时**显式跳过**并在输出中
 * 说明原因（§14.9 交付文档同步列出此未覆盖项）。
 */

import test from "node:test";
import assert from "node:assert/strict";
import { loadAgentConfiguration, AgentConfiguration } from "../configuration.parse.ts";
import { createModelFromConfiguration } from "../model/factory.ts";

/** .agent 目录（集成测试专用配置；测试后清理）。 */
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CREDENTIALS = [
	{ provider: "deepseek", model: "deepseek-chat", envVar: "DEEPSEEK_API_KEY" },
	{ provider: "openai", model: "gpt-4o-mini", envVar: "OPENAI_API_KEY" },
	{ provider: "anthropic", model: "claude-haiku-4-5", envVar: "ANTHROPIC_API_KEY" },
] as const;

const active = CREDENTIALS.filter((c) => (process.env[c.envVar] ?? "").length > 0);

test("真实集成：无凭证时显式跳过（原因说明）", (t) => {
	if (active.length > 0) {
		t.skip(`有可用凭证（${active.map((c) => c.provider).join(", ")}），真实用例由参数化用例执行。`);
		return;
	}
	t.skip("未设置 DEEPSEEK_API_KEY / OPENAI_API_KEY / ANTHROPIC_API_KEY——真实集成测试跳过（Mock 单测已覆盖协议层，见交付文档 §14.9）。");
});

for (const credential of active) {
	test(`真实集成 [${credential.provider}]：配置加载 → 创建 → 非流式调用`, async (t) => {
		const dir = mkdtempSync(join(tmpdir(), "agent-int-"));
		try {
			const agentDir = join(dir, ".agent");
			mkdirSync(agentDir);
			writeFileSync(join(agentDir, "agent.config.json"), JSON.stringify({ model: { provider: credential.provider, id: credential.model } }));
			const configuration: AgentConfiguration = loadAgentConfiguration(dir);
			const model = createModelFromConfiguration(configuration); // API Key 走环境变量
			const response = await model.call({
				requestId: "int-1",
				model: { provider: credential.provider, id: credential.model },
				input: [{ id: "u", role: "user", content: [{ type: "text", text: "用不超过五个字回答：天空是什么颜色？" }] }],
				generation: { maxOutputTokens: 64 },
			});
			assert.notEqual(response.status, "failed", `真实调用失败：${response.status === "failed" ? response.error.message : ""}`);
			if (response.status !== "failed") {
				const assistant = response.output[0];
				assert.equal(assistant.role, "assistant");
				assert.ok(response.usage?.outputTokens && response.usage.outputTokens > 0);
				assert.ok(typeof response.responseId === "string" && response.responseId.length > 0);
			}
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
		void t;
	});

	test(`真实集成 [${credential.provider}]：流式调用产出事件且以终态收尾`, async (t) => {
		const dir = mkdtempSync(join(tmpdir(), "agent-int-"));
		try {
			const agentDir = join(dir, ".agent");
			mkdirSync(agentDir);
			writeFileSync(join(agentDir, "agent.config.json"), JSON.stringify({ model: { provider: credential.provider, id: credential.model } }));
			const model = createModelFromConfiguration(loadAgentConfiguration(dir));
			const collected = [];
			for await (const event of model.stream({
				requestId: "int-2",
				model: { provider: credential.provider, id: credential.model },
				input: [{ id: "u", role: "user", content: [{ type: "text", text: "从 1 数到 5，用顿号分隔。" }] }],
				generation: { maxOutputTokens: 64 },
			}))
				collected.push(event);
			const types = collected.map((e) => (e as { type: string }).type);
			assert.equal(types[0], "response_started");
			assert.ok(types.includes("text_delta"), `缺少 text_delta 事件：${types.join(",")}`);
			const last = collected.at(-1) as { type: string };
			assert.ok(["response_completed", "response_incomplete"].includes(last.type), `终态事件异常：${last.type}`);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
		void t;
	});
}
