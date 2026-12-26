/**
 * shares/errors 契约测试（propmt-8 §11.4）。
 * 覆盖：异常分类、统一格式、阻断/提示语义、聚合、守卫与消息提取。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { AgentError, aggregateErrors, errorMessage, fatal, isAgentError, recoverable } from "../errors.ts";

test("fatal 工厂：阻断类语义（isBlocking=true）", () => {
	const err = fatal("configuration", "CONFIG_MISSING", "主配置文件缺失。", { location: ".agent", hint: "创建配置文件" });
	assert.equal(err.severity, "fatal");
	assert.equal(err.isBlocking, true);
	assert.equal(err.code, "CONFIG_MISSING");
	assert.equal(err.module, "configuration");
});

test("recoverable 工厂：提示类语义（isBlocking=false）", () => {
	const err = recoverable("configuration", "CONFIG_UNKNOWN_KEY", "未知配置 Key。", { location: ".agent/agent.config.yml", path: "unknownSetting" });
	assert.equal(err.severity, "recoverable");
	assert.equal(err.isBlocking, false);
	assert.equal(err.path, "unknownSetting");
});

test("统一错误格式：[错误码] + Module/Severity/Location/Path/Message/Hint", () => {
	const err = fatal("configuration", "CONFIG_MISSING_KEY", "Required configuration value is missing.", {
		location: ".agent/agent.config.yml",
		path: "model.apiKey",
		hint: "填写 model.apiKey 或设置环境变量。",
	});
	const text = err.format();
	const lines = text.split("\n");
	assert.equal(lines[0], "[CONFIG_MISSING_KEY]");
	assert.equal(lines[1], "Module: configuration");
	assert.equal(lines[2], "Severity: FATAL");
	assert.equal(lines[3], "Location: .agent/agent.config.yml");
	assert.equal(lines[4], "Path: model.apiKey");
	assert.equal(lines[5], "Message: Required configuration value is missing.");
	assert.equal(lines[6], "Hint: 填写 model.apiKey 或设置环境变量。");
});

test("recoverable 的 Severity 显示为 RECOVERABLE；可选字段缺省时不输出", () => {
	const text = recoverable("protocol", "PROTOCOL_INVALID", "x").format();
	assert.match(text, /Severity: RECOVERABLE/);
	assert.ok(!text.includes("Location:"));
	assert.ok(!text.includes("Path:"));
});

test("aggregateErrors：空列表返回 undefined；单/多问题聚合且逐条带路径", () => {
	assert.equal(aggregateErrors("configuration", "CONFIG_INVALID", [], ".agent/agent.config.yml"), undefined);
	const one = aggregateErrors("configuration", "CONFIG_INVALID", [
		recoverable("configuration", "CONFIG_UNKNOWN_KEY", "未知 Key。", { path: "foo" }),
	]);
	assert.equal(one?.message.includes("1 个配置问题"), true);
	const many = aggregateErrors("configuration", "CONFIG_INVALID", [
		recoverable("configuration", "E1", "a", { path: "x" }),
		recoverable("configuration", "E2", "b", { path: "y", hint: "修复它" }),
	]);
	assert.equal(many?.message.includes("2 个配置问题"), true);
	assert.equal(many?.message.includes("[x] a"), true);
	assert.equal(many?.message.includes("[y] b（修复它）"), true);
});

test("isAgentError 守卫与 errorMessage 提取", () => {
	const err: unknown = new AgentError({ module: "model", code: "X", severity: "fatal", message: "boom" });
	assert.equal(isAgentError(err), true);
	assert.equal(isAgentError(new Error("plain")), false);
	assert.equal(isAgentError("str"), false);
	assert.equal(errorMessage(new Error("plain")), "plain");
	assert.equal(errorMessage("str"), "str");
	assert.equal(errorMessage({ a: 1 }), '{"a":1}');
});

test("错误实例是 Error 子类（栈追踪与既有 throw 语义兼容）", () => {
	const err = fatal("model", "MODEL_FAIL", "init failed");
	assert.ok(err instanceof Error);
	assert.equal(err.name, "AgentError");
	assert.ok(err.stack !== undefined);
});
