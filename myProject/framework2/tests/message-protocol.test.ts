/**
 * Message Protocol 契约测试（规格 §12.1 / §12.3）。
 * 覆盖：角色语义、多部件与多模态内容、多工具调用与关联、
 * 完整消息与流式事件的概念分离、扩展数据保全、序列化往返。
 */
import test from "node:test";
import assert from "node:assert/strict";
import type {
	AssistantMessage,
	Conversation,
	ImagePart,
	Message,
	SystemMessage,
	TextPart,
	ToolResultMessage,
	UserMessage,
} from "../kernel/message-protocol.ts";
import type { ToolCall } from "../kernel/tool-protocol.ts";

let seq = 0;
function msgId(): string {
	seq += 1;
	return `msg_${String(seq).padStart(3, "0")}`;
}

test("基本文本对话：system / user / assistant 角色与会话顺序", () => {
	const conversation: Conversation = [
		{ id: msgId(), role: "system", content: [{ type: "text", text: "你是天气助手" }] },
		{ id: msgId(), role: "user", content: [{ type: "text", text: "北京今天天气？" }] },
		{ id: msgId(), role: "assistant", content: [{ type: "text", text: "25°C，晴。" }] },
	];
	assert.equal(conversation.length, 3);
	assert.equal(conversation[0].role, "system");
	assert.equal((conversation[1] as UserMessage).content[0].type, "text");
});

test("developer 角色独立于 system（研究：OpenAI 推理模型的指令分层）", () => {
	const dev: SystemMessage = {
		id: msgId(),
		role: "developer",
		content: [{ type: "text", text: "始终输出 JSON" }],
	};
	assert.equal(dev.role, "developer");
});

test("多内容部件与多模态（图片 base64 / url 两种来源）", () => {
	const user: UserMessage = {
		id: msgId(),
		role: "user",
		content: [
			{ type: "text", text: "这张图里是什么？" },
			{ type: "image", source: { kind: "base64", mediaType: "image/png", data: "aGVsbG8=" } },
		],
	};
	const user2: UserMessage = {
		id: msgId(),
		role: "user",
		content: [
			{ type: "text", text: "对照这张" },
			{ type: "image", source: { kind: "url", url: "https://example.com/a.png" } },
		],
	};
	assert.equal(user.content.length, 2);
	assert.equal((user.content[1] as ImagePart).source.kind, "base64");
	assert.equal((user2.content[1] as ImagePart).source.kind, "url");
});

test("一条助手消息可含多个并行工具调用，各自独立 callId（§8.3）", () => {
	const calls: ToolCall[] = [
		{ callId: "call_a", name: "get_weather", arguments: { city: "北京" } },
		{ callId: "call_b", name: "get_weather", arguments: { city: "上海" } },
	];
	const assistant: AssistantMessage = {
		id: msgId(),
		role: "assistant",
		content: [{ type: "text", text: "查询两地天气" }],
		toolCalls: calls,
	};
	assert.equal(assistant.toolCalls?.length, 2);
	assert.notEqual(assistant.toolCalls[0].callId, assistant.toolCalls[1].callId);
});

test("工具结果通过 toolCallId 与调用关联（§8.3 关联链）", () => {
	const assistant: AssistantMessage = {
		id: msgId(),
		role: "assistant",
		content: [],
		toolCalls: [{ callId: "call_a", name: "get_weather", arguments: { city: "北京" } }],
	};
	const result: ToolResultMessage = {
		id: msgId(),
		role: "tool",
		toolCallId: "call_a",
		toolName: "get_weather",
		content: [{ type: "text", text: "25°C 晴" }],
		isError: false,
	};
	assert.equal(
		assistant.toolCalls?.some((c) => c.callId === result.toolCallId),
		true,
		"每条 tool 消息的 toolCallId 必须能回指助手消息中的调用",
	);
});

test("失败的工具结果显式标记 isError=true（§6.7 显式结果语义）", () => {
	const failed: ToolResultMessage = {
		id: msgId(),
		role: "tool",
		toolCallId: "call_x",
		content: [{ type: "text", text: "city 必须为字符串" }],
		isError: true,
	};
	assert.equal(failed.isError, true);
});

test("完整消息 ≠ 流式增量事件：本协议不定义事件类型", () => {
	// Message 联合中不存在任何 delta/event 变体——按 role 判别的四个变体是封闭集。
	const roles: Message["role"][] = ["system", "developer", "user", "assistant", "tool"];
	assert.deepEqual(roles.sort(), ["assistant", "developer", "system", "tool", "user"]);
	const assistant: AssistantMessage = { id: msgId(), role: "assistant", content: [] };
	assert.ok(!("delta" in assistant));
});

test("信息保全：providerExtra 与 metadata 各自独立（§6.5 / §8.5）", () => {
	const assistant: AssistantMessage = {
		id: msgId(),
		role: "assistant",
		content: [{ type: "text", text: "答案" }],
		reasoning: "先计算再加权",
		metadata: { turn: 3, elapsedMs: 1200 },
		providerExtra: { deepseek: { reasoning_content: "先计算再加权（原始字段）" } },
	};
	assert.equal(assistant.metadata?.turn, 3);
	assert.deepEqual(assistant.providerExtra?.deepseek, { reasoning_content: "先计算再加权（原始字段）" });
});

test("序列化往返：判别联合、工具调用关联、多模态无损", () => {
	const conversation: Conversation = [
		{ id: msgId(), role: "user", content: [{ type: "text", text: "看图" }, { type: "image", source: { kind: "url", url: "https://e.com/i.png" } }] },
		{
			id: msgId(),
			role: "assistant",
			content: [{ type: "text", text: "查询" }],
			toolCalls: [{ callId: "call_q", name: "vision_qa", arguments: { q: "图中有几人" } }],
		},
		{ id: msgId(), role: "tool", toolCallId: "call_q", content: [{ type: "text", text: "2 人" }], isError: false },
	];
	const round = JSON.parse(JSON.stringify(conversation)) as Conversation;
	assert.deepEqual(round, conversation);
	const toolMsg = round[2] as ToolResultMessage;
	assert.equal(toolMsg.toolCallId, "call_q");
	assert.equal((round[1] as AssistantMessage).toolCalls?.[0].callId, toolMsg.toolCallId);
});

test("会话语义规则：tool 消息紧跟含对应调用的 assistant 消息（§12.5 跨协议语义）", () => {
	const c: Conversation = [
		{ id: msgId(), role: "user", content: [{ type: "text", text: "?" }] },
		{ id: msgId(), role: "assistant", content: [], toolCalls: [{ callId: "call_z", name: "t", arguments: {} }] },
		{ id: msgId(), role: "tool", toolCallId: "call_z", content: [{ type: "text", text: "ok" }], isError: false },
	];
	for (let i = 0; i < c.length; i++) {
		if (c[i].role !== "tool") continue;
		const prev = c[i - 1] as AssistantMessage;
		assert.equal(
			prev.role === "assistant" && (prev.toolCalls ?? []).some((tc) => tc.callId === (c[i] as ToolResultMessage).toolCallId),
			true,
			`位置 ${i} 的 tool 消息违反关联规则`,
		);
	}
});

test("TextPart 结构判别", () => {
	const p: TextPart = { type: "text", text: "hi" };
	assert.equal(p.type, "text");
	assert.equal(p.text, "hi");
});
