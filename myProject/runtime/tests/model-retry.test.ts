/**
 * A7 模型请求重试测试（propmt-10 §9）——fw2 ModelRetryPolicy 的运行时执行：
 * opt-in 语义、可重试分类、尝试上限、退避等待、流式连接阶段重试与流中不重试。
 * 传输层 FauxTransport 注入，不联网。
 */
import test from "node:test";
import assert from "node:assert/strict";
import type { ModelRequest, ModelResponse, ModelStreamEvent } from "../../framework2/kernel/model-protocol.ts";
import { registerProvider, getProviderDefinition } from "../model/provider-registry.ts";
import { createModelFromConfiguration } from "../model/factory.ts";
import { FauxTransport, fauxProviderDefinition, fauxConfiguration, type FauxScript } from "./mocks/faux-provider.ts";

if (getProviderDefinition("faux") === undefined) registerProvider(fauxProviderDefinition());

const baseRequest = (extra: Partial<ModelRequest> = {}): ModelRequest => ({
	requestId: "req_retry",
	model: { provider: "faux", id: "faux-mini" },
	input: [{ id: "u", role: "user", content: [{ type: "text", text: "hi" }] }],
	...extra,
});

const okResponse = {
	id: "chatcmpl-r1",
	choices: [{ message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
	usage: { prompt_tokens: 1, completion_tokens: 1 },
};

const events = [
	{ id: "c1", choices: [{ index: 0, delta: { role: "assistant", content: "ok" } }] },
	{ id: "c1", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
];

const httpError = (status: number, message = `http ${status}`): { error?: unknown } => ({ error: Object.assign(new Error(message), { status }) });

let apiKeySeq = 0;
const makeModel = (scripts: FauxScript[]) => {
	const transport = new FauxTransport(scripts);
	// cachedTransport 按 definition+settings 缓存——每模型唯一 apiKey 避免跨用例复用
	const model = createModelFromConfiguration(fauxConfiguration("faux", "faux-mini", { apiKey: `k-${++apiKeySeq}` }), { transportFactory: () => transport });
	return { model, transport };
};

const policy = (extra: Record<string, unknown> = {}) => ({ maxAttempts: 3, initialDelayMs: 1, backoffFactor: 1, ...extra }) as ModelRequest["retry"];

test("A7 opt-in：无策略时不重试（可重试错误也只尝试一次）", async () => {
	const { model, transport } = makeModel([httpError(503), { response: okResponse }]);
	const response = await model.call(baseRequest());
	assert.equal(response.status, "failed");
	assert.equal(transport.requests.length, 1);
});

test("A7 缺省分类：rate_limit/provider_error/network 重试；authentication/quota/aborted/400 不重试", async () => {
	const cases: { status: number; message?: string; retryable: boolean; expectCode?: string }[] = [
		{ status: 429, retryable: true },
		{ status: 503, retryable: true },
		{ status: 500, message: "ECONNRESET socket", retryable: true },
		{ status: 401, retryable: false, expectCode: "authentication" },
		{ status: 402, retryable: false, expectCode: "quota" },
		{ status: 400, retryable: false, expectCode: "invalid_request" },
		{ status: 408, retryable: true, expectCode: "invalid_request" },
		{ status: 409, retryable: true },
	];
	for (const c of cases) {
		const { model, transport } = makeModel([httpError(c.status, c.message), { response: okResponse }]);
		const response = await model.call(baseRequest({ retry: policy() }));
		if (c.retryable) {
			assert.equal(response.status, "completed", `HTTP ${c.status} 应重试成功`);
			assert.equal(transport.requests.length, 2);
		} else {
			assert.equal(response.status, "failed", `HTTP ${c.status} 不应重试`);
			assert.equal(transport.requests.length, 1);
			if (c.expectCode !== undefined && response.status === "failed") assert.equal(response.error.code, c.expectCode);
		}
	}
});

test("A7 aborted / network 分类：aborted 永不重试，network 重试", async () => {
	const { model, transport } = makeModel([{ error: new Error("request aborted by client") }, { response: okResponse }]);
	const response = await model.call(baseRequest({ retry: policy() }));
	assert.equal(response.status, "failed");
	assert.equal(transport.requests.length, 1);
	if (response.status === "failed") assert.equal(response.error.code, "aborted");

	const { model: m2, transport: t2 } = makeModel([{ error: new Error("fetch failed: ECONNREFUSED") }, { response: okResponse }]);
	const r2 = await m2.call(baseRequest({ retry: policy() }));
	assert.equal(r2.status, "completed");
	assert.equal(t2.requests.length, 2);
});

test("A7 maxAttempts 上限：连续失败尝试 maxAttempts 次后返回失败", async () => {
	const { model, transport } = makeModel([httpError(503), httpError(503), httpError(503), { response: okResponse }]);
	const response = await model.call(baseRequest({ retry: policy() }));
	assert.equal(response.status, "failed");
	assert.equal(transport.requests.length, 3); // 3 次尝试，第 4 个脚本未被消费
});

test("A7 成功路径：首败次成 → 完成；请求体逐次一致（无状态漂移）", async () => {
	const { model, transport } = makeModel([httpError(429), { response: okResponse }]);
	const response = await model.call(baseRequest({ retry: policy() }));
	assert.equal(response.status, "completed");
	assert.equal(transport.requests.length, 2);
	assert.deepEqual(transport.requests[0], transport.requests[1]);
});

test("A7 退避：等待累计单调（指数因子生效）且不超过 maxDelayMs", async () => {
	const { model } = makeModel([httpError(503), httpError(503), { response: okResponse }]);
	const started = Date.now();
	const response = await model.call(baseRequest({ retry: { maxAttempts: 3, initialDelayMs: 40, backoffFactor: 2, maxDelayMs: 70 } as ModelRequest["retry"] }));
	const elapsed = Date.now() - started;
	assert.equal(response.status, "completed");
	// 40 + min(80, 70) = 110ms 期望等待；宽松下界 90ms（调度误差），上界 500ms（封顶生效）
	assert.ok(elapsed >= 90, `期望退避 ≥90ms，实测 ${elapsed}ms`);
	assert.ok(elapsed < 500, `期望封顶后 <500ms，实测 ${elapsed}ms`);
});

test("A7 jitter: true：不破坏成功路径（随机延迟）", async () => {
	const { model } = makeModel([httpError(503), { response: okResponse }]);
	const response = await model.call(baseRequest({ retry: { maxAttempts: 2, initialDelayMs: 1, jitter: true } as ModelRequest["retry"] }));
	assert.equal(response.status, "completed");
});

test("A7 自定义 retryOn 谓词：可放行缺省不可重试的分类", async () => {
	const { model, transport } = makeModel([httpError(401), { response: okResponse }]);
	const response = await model.call(
		baseRequest({
			retry: {
				maxAttempts: 2,
				initialDelayMs: 1,
				retryOn: (error) => error.code === "authentication", // 覆盖缺省分类
			} as ModelRequest["retry"],
		}),
	);
	assert.equal(response.status, "completed");
	assert.equal(transport.requests.length, 2);
});

test("A7 流式连接阶段重试：首事件前失败可重试并正常收尾", async () => {
	const { model, transport } = makeModel([httpError(503), { events }]);
	const collected: ModelStreamEvent[] = [];
	for await (const event of model.stream(baseRequest({ retry: policy() }))) collected.push(event);
	const types = collected.map((e) => e.type);
	assert.equal(types[0], "response_started");
	assert.equal(types.at(-1), "response_completed");
	assert.equal(transport.requests.length, 2);
});

test("A7 流式连接阶段失败：尝试穷尽 → response_failed 终态事件", async () => {
	const { model, transport } = makeModel([httpError(503), httpError(503), httpError(503)]);
	const collected: ModelStreamEvent[] = [];
	for await (const event of model.stream(baseRequest({ retry: policy() }))) collected.push(event);
	assert.equal(collected.length, 1);
	assert.equal(collected[0].type, "response_failed");
	if (collected[0].type === "response_failed") assert.equal(collected[0].error.code, "provider_error");
	assert.equal(transport.requests.length, 3);
});

test("A7 流中不重试：首事件后失败直接 response_failed（无重复发送）", async () => {
	// FauxTransport 不支持「事件回放中途抛错」，用一次性 Fake 传输验证流中失败语义。
	const streamCalls: number[] = [];
	const transportFactory = () => ({
		async complete() {
			throw new Error("not used");
		},
		async *stream(wire: Record<string, unknown>) {
			streamCalls.push(Date.now());
			yield { id: "c1", choices: [{ index: 0, delta: { role: "assistant", content: "一半" } }] };
			throw new Error("stream broke mid-flight");
		},
	});
	const model = createModelFromConfiguration(fauxConfiguration("faux", "faux-mini", { apiKey: `k-mid-${++apiKeySeq}` }), { transportFactory });
	const collected: ModelStreamEvent[] = [];
	for await (const event of model.stream(baseRequest({ retry: policy() }))) collected.push(event);
	const types = collected.map((e) => e.type);
	assert.deepEqual(types, ["response_started", "output_started", "text_delta", "response_failed"]);
	if (collected.at(-1)?.type === "response_failed") assert.equal((collected.at(-1) as { error: { code: string } }).error.code, "provider_error");
	assert.equal(streamCalls.length, 1); // 流中失败不发起第二次连接
});
