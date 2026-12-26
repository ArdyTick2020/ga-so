/**
 * runtime/model 契约测试（propmt-8 §11.2）。
 * 传输层以 FauxTransport（tests/mocks/faux-provider.ts）注入——协议级 Mock，
 * 不联网；真实第三方 API 集成测试见 model.integration.test.ts（需凭证）。
 * 覆盖：注册表/解析、配置→创建、统一调用（请求合并/能力检查/错误映射/流式）。
 */
import test from "node:test";
import assert from "node:assert/strict";
import type { ModelRequest, ModelResponse } from "../../framework2/kernel/model-protocol.ts";
import { registerProvider, getProviderDefinition, listProviders, resolveModel } from "../model/provider-registry.ts";
import { createModelFromConfiguration } from "../model/factory.ts";
import { createRuntimeModel } from "../model/call.ts";
import { resolveApiKey, createSdkTransport, cachedTransport } from "../model/client.ts";
import { fauxProviderDefinition, fauxConfiguration, FauxTransport, type FauxScript } from "./mocks/faux-provider.ts";
import { isAgentError } from "../../shares/errors.ts";

if (getProviderDefinition("faux") === undefined) registerProvider(fauxProviderDefinition());

const baseRequest = (input: ModelRequest["input"], extra: Partial<ModelRequest> = {}): ModelRequest => ({
	requestId: "req_t",
	model: { provider: "faux", id: "faux-mini" },
	input,
	...extra,
});

const userText = (text: string): ModelRequest["input"] => [{ id: "u", role: "user", content: [{ type: "text", text }] }];

const okResponse = {
	id: "chatcmpl-f1",
	choices: [{ message: { role: "assistant", content: "faux 回答" }, finish_reason: "stop" }],
	usage: { prompt_tokens: 11, completion_tokens: 7 },
};

test("Provider 注册表：注册/查询/列表；重复注册抛错", () => {
	assert.equal(getProviderDefinition("faux")?.dialect, "openai-chat");
	assert.equal(getProviderDefinition("deepseek")?.apiKeyEnvVar, "DEEPSEEK_API_KEY");
	assert.equal(getProviderDefinition("openai")?.defaultBaseUrl, "https://api.openai.com/v1");
	assert.equal(getProviderDefinition("anthropic")?.dialect, "anthropic-messages");
	assert.ok(listProviders().some((p) => p.id === "faux"));
	assert.throws(() => registerProvider(fauxProviderDefinition()), /已注册/);
});

test("模型解析：未知 Provider / 未知模型显式报错并列出可用项", () => {
	try {
		resolveModel("no-such", "x");
		assert.fail("应抛错");
	} catch (err) {
		assert.equal(isAgentError(err), true);
		if (isAgentError(err)) {
			assert.equal(err.code, "MODEL_UNKNOWN_PROVIDER");
			assert.match(err.message, /deepseek, openai, anthropic, faux/);
		}
	}
	try {
		resolveModel("faux", "nope");
		assert.fail("应抛错");
	} catch (err) {
		assert.equal(isAgentError(err), true);
		if (isAgentError(err)) assert.match(err.message, /faux-mini, faux-plain/);
	}
	const resolved = resolveModel("faux", "faux-mini");
	assert.equal(resolved.descriptor.capabilities.supportsToolCalling, true);
});

test("配置→创建→统一调用：请求转换正确且响应映射回内部协议", async () => {
	const transport = new FauxTransport([{ response: okResponse }]);
	const model = createModelFromConfiguration(fauxConfiguration("faux", "faux-mini", { apiKey: "k-call" }), { transportFactory: () => transport });
	const response = await model.call(baseRequest(userText("你好")));
	assert.equal(response.status, "completed");
	const assistant = response.output[0];
	assert.equal(assistant.role === "assistant" && assistant.content[0].type === "text" && assistant.content[0].text, "faux 回答");
	assert.equal(response.usage?.outputTokens, 7);
	const wire = transport.requests[0] as Record<string, unknown>;
	assert.equal(wire.model, "faux-mini");
	assert.deepEqual((wire.messages as Record<string, unknown>[])[0], { role: "user", content: "你好" });
});

test("生成参数合并：配置 model.params 提供缺省，请求级字段覆盖", async () => {
	const script: FauxScript[] = [{ response: okResponse }];
	const transport = new FauxTransport(script);
	const config = fauxConfiguration("faux", "faux-mini", { apiKey: "k-merge", params: { temperature: 0.2, maxOutputTokens: 512 } });
	const model = createModelFromConfiguration(config, { transportFactory: () => transport });
	await model.call(baseRequest(userText("a"), { generation: { temperature: 0.9 } }));
	const wire = transport.requests[0] as Record<string, unknown>;
	assert.equal(wire.temperature, 0.9); // 请求级覆盖
	assert.equal(wire.max_tokens, undefined);
	// 重新建模（不同 apiKey → 新传输实例），无请求级 generation → 用配置缺省
	const transport2 = new FauxTransport([{ response: okResponse }]);
	const model2 = createModelFromConfiguration(fauxConfiguration("faux", "faux-mini", { apiKey: "k-merge2", params: { temperature: 0.2, maxOutputTokens: 512 } }), {
		transportFactory: () => transport2,
	});
	await model2.call(baseRequest(userText("b")));
	const wire2 = transport2.requests[0] as Record<string, unknown>;
	assert.equal(wire2.temperature, 0.2);
	assert.equal(wire2.max_completion_tokens, 512); // faux 走 openai-chat 方言
});

test("能力前置检查：不支持的能力显式报错（工具/结构化输出/图片/推理控制）", async () => {
	const model = createModelFromConfiguration(fauxConfiguration("faux", "faux-plain", { apiKey: "k-caps" }));
	const checks: [ModelRequest, string][] = [
		[baseRequest(userText("x"), { tools: [{ name: "t", description: "d", inputSchema: { type: "object" } }] }), "tools"],
		[baseRequest(userText("x"), { structuredOutput: { type: "object" } }), "structuredOutput"],
		[baseRequest([{ id: "u", role: "user", content: [{ type: "image", source: { kind: "base64", mediaType: "image/png", data: "aGk=" } }] }]), "image"],
		[baseRequest(userText("x"), { reasoningEffort: "high" }), "reasoningEffort"],
	];
	for (const [request, capability] of checks) {
		await assert.rejects(model.call(request), (err: unknown) => {
			assert.equal(isAgentError(err), true);
			if (isAgentError(err)) assert.match(err.message, new RegExp(capability));
			return true;
		});
	}
});

test("API Key 解析：配置优先、环境变量回退、皆缺阻断报错", async () => {
	const definition = getProviderDefinition("faux")!;
	const previous = process.env["FAUX_API_KEY"];
	try {
		assert.equal(resolveApiKey(definition, { apiKey: "from-config" }), "from-config");
		process.env["FAUX_API_KEY"] = "from-env";
		assert.equal(resolveApiKey(definition, {}), "from-env");
		delete process.env["FAUX_API_KEY"];
		assert.throws(() => resolveApiKey(definition, {}), (err: unknown) => {
			assert.equal(isAgentError(err), true);
			if (isAgentError(err)) {
				assert.equal(err.code, "MODEL_MISSING_API_KEY");
				assert.equal(err.severity, "fatal"); // 阻断类
				assert.match(err.message, /model\.apiKey/);
				assert.doesNotMatch(err.message, /from-(config|env)/); // 敏感信息不回显
			}
			return true;
		});
	} finally {
		if (previous !== undefined) process.env["FAUX_API_KEY"] = previous;
	}
});

test("传输缓存：同 (provider, baseURL, key 指纹) 复用实例；不同 Key 新建", () => {
	let creations = 0;
	const factory = () => {
		creations += 1;
		return new FauxTransport([{ response: okResponse }]);
	};
	const config = fauxConfiguration("faux", "faux-mini", { apiKey: "same-key" });
	const a = createRuntimeModel(config, { transportFactory: factory });
	const b = createRuntimeModel(config, { transportFactory: factory });
	assert.equal(creations, 1); // 同键复用
	assert.notEqual(a, b); // 句柄独立，传输共享
	createRuntimeModel(fauxConfiguration("faux", "faux-mini", { apiKey: "other-key" }), { transportFactory: factory });
	assert.equal(creations, 2);
});

test("流式调用：事件序列以 response_completed 收尾且终态响应权威", async () => {
	const events = [
		{ id: "chatcmpl-fs", choices: [{ index: 0, delta: { role: "assistant", content: "流式" } }] },
		{ id: "chatcmpl-fs", choices: [{ index: 0, delta: { content: "回答" } }] },
		{ id: "chatcmpl-fs", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
		{ id: "chatcmpl-fs", choices: [], usage: { prompt_tokens: 6, completion_tokens: 3 } },
	];
	const transport = new FauxTransport([{ events }]);
	const model = createModelFromConfiguration(fauxConfiguration("faux", "faux-mini", { apiKey: "k-stream" }), { transportFactory: () => transport });
	const collected = [];
	for await (const event of model.stream(baseRequest(userText("流"))))
		collected.push(event);
	const types = collected.map((e) => (e as { type: string }).type);
	assert.deepEqual(types, ["response_started", "output_started", "text_delta", "text_delta", "response_completed"]);
	const final = collected.at(-1) as { type: string; response: ModelResponse };
	assert.notEqual(final.response.status, "failed");
	if (final.response.status !== "failed") {
		const assistant = final.response.output[0];
		assert.equal(assistant.role === "assistant" && assistant.content[0].type === "text" && assistant.content[0].text, "流式回答");
		assert.equal(final.response.usage?.inputTokens, 6);
	}
	const wire = transport.requests[0] as Record<string, unknown>;
	assert.equal(wire.stream, true); // stream() 强制流式标志
	assert.deepEqual(wire.stream_options, { include_usage: true });
});

test("第三方 API 异常映射：429→rate_limit、401→authentication（failed 响应/事件）", async () => {
	const transport = new FauxTransport([
		{ error: Object.assign(new Error("Too Many Requests"), { status: 429, type: "rate_limit_error" }) },
		{ error: Object.assign(new Error("Invalid API Key"), { status: 401 }) },
	]);
	const model = createModelFromConfiguration(fauxConfiguration("faux", "faux-mini", { apiKey: "k-err" }), { transportFactory: () => transport });
	const r1 = await model.call(baseRequest(userText("a")));
	assert.equal(r1.status, "failed");
	if (r1.status === "failed") {
		assert.equal(r1.error.code, "rate_limit");
		assert.equal(r1.finishReason, "other");
		assert.notEqual((r1.error.details as { httpStatus?: number } | undefined)?.httpStatus, undefined);
	}
	const r2 = await model.call(baseRequest(userText("b")));
	assert.equal(r2.status, "failed");
	if (r2.status === "failed") assert.equal(r2.error.code, "authentication");
});

test("流中传输异常 → response_failed 事件（不中断迭代协议）", async () => {
	const transport = new FauxTransport([
		{
			events: [{ id: "chatcmpl-fx", choices: [{ index: 0, delta: { content: "写到一半" } }] }],
			error: Object.assign(new Error("connection reset"), { status: 503 }),
		},
	]);
	const model = createModelFromConfiguration(fauxConfiguration("faux", "faux-mini", { apiKey: "k-cut" }), { transportFactory: () => transport });
	const collected = [];
	for await (const event of model.stream(baseRequest(userText("x")))) collected.push(event);
	const last = collected.at(-1) as { type: string; error: { code: string } };
	assert.equal(last.type, "response_failed");
	assert.equal(last.error.code, "provider_error");
});

test("本地协议错误在调用中显式上抛（不吞为 failed 响应）", async () => {
	const transport = new FauxTransport([{ response: { choices: [] } }]); // wire 结构非法
	const model = createModelFromConfiguration(fauxConfiguration("faux", "faux-mini", { apiKey: "k-wire" }), { transportFactory: () => transport });
	await assert.rejects(model.call(baseRequest(userText("x"))), (err: unknown) => {
		assert.equal(isAgentError(err), true);
		if (isAgentError(err)) assert.equal(err.code, "PROTOCOL_WIRE_INVALID");
		return true;
	});
});

test("第三方 SDK 客户端初始化：两种方言均产出可用传输（构造期不联网）", () => {
	const openaiTransport = createSdkTransport(getProviderDefinition("openai")!, { apiKey: "sk-init-test", baseURL: "http://127.0.0.1:1" });
	assert.equal(typeof openaiTransport.complete, "function");
	assert.equal(typeof openaiTransport.stream, "function");
	const anthropicTransport = createSdkTransport(getProviderDefinition("anthropic")!, { apiKey: "sk-init-test", baseURL: "http://127.0.0.1:2" });
	assert.equal(typeof anthropicTransport.complete, "function");
	assert.equal(typeof anthropicTransport.stream, "function");
	// 缓存路径同样能产出 SDK 传输（与手工构造同一工厂）
	const viaCache = cachedTransport(getProviderDefinition("deepseek")!, { apiKey: "sk-init-test", baseURL: "http://127.0.0.1:3" }, createSdkTransport);
	assert.equal(typeof viaCache.complete, "function");
});

test("SDK 传输构造：API Key 缺失时阻断报错（fail fast）", () => {
	const previous = process.env["FAUX_API_KEY"];
	delete process.env["FAUX_API_KEY"];
	try {
		assert.throws(() => createSdkTransport(getProviderDefinition("faux")!, {}), (err: unknown) => {
			assert.equal(isAgentError(err), true);
			if (isAgentError(err)) assert.equal(err.code, "MODEL_MISSING_API_KEY");
			return true;
		});
	} finally {
		if (previous !== undefined) process.env["FAUX_API_KEY"] = previous;
	}
});
