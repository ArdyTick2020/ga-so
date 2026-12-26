/**
 * Foundation —— JSON 结构原语（framework2 三大协议共用的最小公共基础）。
 *
 * 引入依据（真实复用需求，非投机抽象，见 docs/research.md §7.1）：
 * - Tool Protocol：工具参数（arguments）、参数 Schema 的取值域、结构化输出（structured）；
 * - Message Protocol：消息元数据（metadata）、Provider 透传扩展（providerExtra）；
 * - Model Protocol：请求 providerExtra、响应 providerExtra、错误 details。
 *
 * 三处均为已被三协议同时需要的取值域，故收敛为单一事实源（§6.5 正交性），
 * 避免各协议重复定义并产生口径漂移。本文件只含类型与一个纯结构守卫，无执行逻辑。
 */

/** JSON 标量值。number 约束为可序列化的有限数值（NaN / Infinity 不是合法 JSON）。 */
export type JsonPrimitive = string | number | boolean | null;

/** JSON 对象：字符串键到 JSON 值的映射。属性只读——协议对象一经构造视为不可变。 */
export interface JsonObject {
	readonly [key: string]: JsonValue;
}

/** JSON 数组（只读）。 */
export type JsonArray = readonly JsonValue[];

/** 任意合法 JSON 值。协议中所有"自由形态"字段的取值域。 */
export type JsonValue = JsonPrimitive | JsonObject | JsonArray;

/**
 * 运行时结构守卫：判断任意值是否为合法 JSON 值。
 *
 * 用途（契约要求，非执行逻辑）：协议对象从外部数据（网络响应、文件、模型输出）
 * 反序列化构造前，须先通过本守卫确认取值域合法——TypeScript 类型无法在运行时
 * 校验外部数据（规格 §12.1：runtime tests for behavior types cannot guarantee）。
 */
export function isJsonValue(value: unknown): value is JsonValue {
	if (value === null) return true;
	const t = typeof value;
	if (t === "string" || t === "boolean") return true;
	if (t === "number") return Number.isFinite(value);
	if (t !== "object") return false;
	if (Array.isArray(value)) return value.every(isJsonValue);
	// 仅普通对象（原型为 Object.prototype 或 null）：Date / Map / 类实例等非 JSON 结构直接拒绝
	const proto = Object.getPrototypeOf(value);
	if (proto !== Object.prototype && proto !== null) return false;
	return Object.values(value as Record<string, unknown>).every(isJsonValue);
}
