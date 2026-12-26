/**
 * Tool Protocol 契约测试（规格 §12.1 / §12.4）。
 * 覆盖：工具定义与参数 Schema 结构、调用标识、结果判别联合语义矩阵、
 * 截断/部分/空结果、扩展透传、序列化往返。类型层约束见 types.test.ts。
 */
import test from "node:test";
import assert from "node:assert/strict";
import type {
	JsonSchema,
	ToolCall,
	ToolDefinition,
	ToolResult,
	ToolResultFailure,
	ToolResultSuccess,
} from "../kernel/tool-protocol.ts";

/** 制造符合 Schema 形态的最小工具定义。 */
function def(overrides: Partial<ToolDefinition> = {}): ToolDefinition {
	return {
		name: "get_weather",
		description: "查询城市天气",
		inputSchema: {
			type: "object",
			properties: { city: { type: "string", description: "城市名" } },
			required: ["city"],
			additionalProperties: false,
		},
		...overrides,
	};
}

test("ToolDefinition: 完整定义（含 title / outputSchema / providerExtra）", () => {
	const d = def({
		title: "天气查询",
		outputSchema: {
			type: "object",
			properties: { temperatureC: { type: "number" } },
			required: ["temperatureC"],
		},
		providerExtra: { openai: { strict: true } },
	});
	assert.equal(d.name, "get_weather");
	assert.equal(d.inputSchema.required?.[0], "city");
	assert.equal(d.outputSchema?.type, "object");
	assert.deepEqual(d.providerExtra, { openai: { strict: true } });
});

test("JsonSchema: 枚举 / 数值边界 / 组合 / $defs 均可表达", () => {
	const schema: JsonSchema = {
		type: "object",
		properties: {
			unit: { enum: ["celsius", "fahrenheit"], default: "celsius" },
			days: { type: "number", minimum: 1, maximum: 7 },
			range: { anyOf: [{ type: "string" }, { type: "number" }] },
		},
		required: ["unit"],
		$defs: { location: { type: "string" } },
	};
	assert.deepEqual(schema.enum, undefined);
	assert.deepEqual(schema.properties?.unit?.enum, ["celsius", "fahrenheit"]);
	assert.equal(schema.$defs?.location.type, "string");
});

test("JsonSchema: 无参数工具使用 MCP 推荐写法（只接受空对象）", () => {
	const d = def({ name: "ping", inputSchema: { type: "object", additionalProperties: false } });
	assert.deepEqual(Object.keys(d.inputSchema.properties ?? {}), []);
	assert.equal(d.inputSchema.additionalProperties, false);
});

test("ToolCall: 调用标识与参数对象；序列化往返保留关联键", () => {
	const call: ToolCall = {
		callId: "call_001",
		name: "get_weather",
		arguments: { city: "北京" },
	};
	const round = JSON.parse(JSON.stringify(call)) as ToolCall;
	assert.equal(round.callId, "call_001");
	assert.deepEqual(round.arguments, { city: "北京" });
});

test("ToolResult 语义矩阵: 成功 / 失败 / 空结果 / 截断 / 部分可续取", () => {
	const success: ToolResultSuccess = {
		callId: "call_001",
		status: "success",
		completion: "complete",
		content: [{ type: "text", text: "25°C 晴" }],
	};
	const emptySuccess: ToolResultSuccess = {
		callId: "call_002",
		status: "success",
		completion: "complete",
		content: [],
	};
	const truncated: ToolResultSuccess = {
		callId: "call_003",
		status: "success",
		completion: "truncated",
		content: [{ type: "text", text: "…(前 1000 字)" }],
	};
	const partial: ToolResultSuccess = {
		callId: "call_004",
		status: "success",
		completion: "partial",
		content: [{ type: "text", text: "第 1 页" }],
		moreAvailable: true,
		continuation: "page=2",
	};
	const failure: ToolResultFailure = {
		callId: "call_005",
		status: "failure",
		completion: "complete",
		content: [{ type: "text", text: "city 必须为字符串，合法取值见 schema" }],
		error: { code: "invalid_arguments", message: "参数校验失败" },
	};
	for (const r of [success, emptySuccess, truncated, partial, failure]) {
		assert.ok(r.status === "success" || r.status === "failure");
		assert.equal(r.callId.startsWith("call_"), true);
	}
	assert.equal(emptySuccess.content.length, 0); // 空结果 = 执行成功且无产出
	assert.equal(truncated.completion, "truncated");
	assert.equal(partial.continuation, "page=2");
	assert.equal(failure.error.code, "invalid_arguments");
});

test("ToolResult 判别联合收窄: failure 分支必有 error，success 分支可有 structured", () => {
	const results: ToolResult[] = [
		{ callId: "c1", status: "success", completion: "complete", content: [], structured: { rows: 3 } },
		{
			callId: "c2",
			status: "failure",
			completion: "complete",
			content: [{ type: "text", text: "boom" }],
			error: { code: "execution_failed", message: "上游超时" },
		},
	];
	const withStructured = results.filter((r) => r.status === "success");
	const withError = results.filter((r) => r.status === "failure");
	assert.deepEqual((withStructured[0] as ToolResultSuccess).structured, { rows: 3 });
	assert.equal((withError[0] as ToolResultFailure).error.code, "execution_failed");
});

test("ToolResultContent: 文本与图片块", () => {
	const r: ToolResultSuccess = {
		callId: "c3",
		status: "success",
		completion: "complete",
		content: [
			{ type: "text", text: "截图如下" },
			{ type: "image", mediaType: "image/png", data: "aGVsbG8=" },
		],
	};
	assert.equal(r.content[0].type, "text");
	assert.equal(r.content[1].type, "image");
});

test("序列化往返: 判别联合 status 与关联键无损", () => {
	const r: ToolResult = {
		callId: "call_9",
		status: "success",
		completion: "partial",
		content: [{ type: "text", text: "…" }],
		moreAvailable: true,
	};
	const round = JSON.parse(JSON.stringify(r)) as ToolResult;
	assert.equal(round.status, "success");
	assert.equal((round as ToolResultSuccess).moreAvailable, true);
});
