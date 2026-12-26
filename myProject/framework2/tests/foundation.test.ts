/**
 * Foundation 契约测试（规格 §12.1 / §12.6）。
 * 覆盖：JsonValue 取值域（合法/非法）、序列化往返、标识符关联类型的存在性约束。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { isJsonValue, type JsonObject, type JsonValue } from "../foundation/json.ts";
import type { MessageId, ToolCallId } from "../foundation/identifier.ts";

test("isJsonValue: 合法 JSON 值", () => {
	assert.equal(isJsonValue("文本"), true);
	assert.equal(isJsonValue(0), true);
	assert.equal(isJsonValue(-1.5), true);
	assert.equal(isJsonValue(true), true);
	assert.equal(isJsonValue(false), true);
	assert.equal(isJsonValue(null), true);
	assert.equal(isJsonValue([]), true);
	assert.equal(isJsonValue([1, "a", null, [true]]), true);
	assert.equal(isJsonValue({}), true);
	assert.equal(isJsonValue({ a: 1, b: [false, "x"], c: { d: null } }), true);
});

test("isJsonValue: 非法 JSON 值", () => {
	assert.equal(isJsonValue(undefined), false);
	assert.equal(isJsonValue(NaN), false); // number 但非有限值，不是合法 JSON
	assert.equal(isJsonValue(Infinity), false);
	assert.equal(isJsonValue(() => 1), false);
	assert.equal(isJsonValue(new Date(0)), false); // Date 不是 JSON 结构
	assert.equal(isJsonValue({ bad: undefined }), false);
	assert.equal(isJsonValue({ nested: [{ ok: 1 }, Symbol("x")] }), false);
});

test("isJsonValue: 类型守卫收窄可用", () => {
	const raw: unknown = JSON.parse('{"a":[1,2]}');
	if (!isJsonValue(raw)) throw new Error("守卫应放行合法 JSON");
	const value: JsonValue = raw;
	assert.deepEqual(value, { a: [1, 2] });
});

test("JsonValue 只读结构：构造与序列化往返", () => {
	const obj: JsonObject = { name: "r", values: [1, null, true], nested: { k: "v" } };
	const round = JSON.parse(JSON.stringify(obj)) as JsonObject;
	assert.deepEqual(round, obj);
	// readonly 约束：直接改属性在类型层被禁止（编译期断言见 types 断言文件）
	assert.equal(Object.isFrozen(obj), false); // 契约约束是类型层的，运行时冻结由实现层自行选择
});

test("标识符别名：跨协议关联键类型存在且为字符串域", () => {
	const msgId: MessageId = "msg_001";
	const callId: ToolCallId = "call_001";
	assert.equal(typeof msgId, "string");
	assert.equal(typeof callId, "string");
});
