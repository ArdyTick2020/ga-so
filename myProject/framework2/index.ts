/**
 * framework2 —— 三大核心协议的公共导出面。
 *
 * 分层（自下而上）：Foundation（结构原语/标识符）→ Kernel（Tool / Message / Model
 * 三协议契约）→ Orchestration / Access（本任务仅 Markdown 文档，无代码）。
 * 依赖方向：Message → Tool（工具调用关联），Model → Message + Tool（交互输入输出），
 * 全部 → Foundation；无循环依赖。
 */
export { isJsonValue, type JsonPrimitive, type JsonObject, type JsonArray, type JsonValue } from "./foundation/json.ts";
export type { MessageId, ToolCallId, RequestId, ResponseId } from "./foundation/identifier.ts";
export type {
	ToolName,
	JsonSchema,
	JsonSchemaValue,
	ProviderExtra,
	ToolDefinition,
	ToolCall,
	ToolResultContent,
	ToolTextContent,
	ToolImageContent,
	ToolResultCompletion,
	ToolErrorCode,
	ToolError,
	ToolResult,
	ToolResultSuccess,
	ToolResultFailure,
	ToolExecutionUpdate,
} from "./kernel/tool-protocol.ts";
export type {
	ToolBatchMode,
	ToolBatchPolicy,
	ToolBatchOutcome,
} from "./orchestration/tool-batch.ts";
export type {
	ToolCallGateDecision,
	ToolExecutionHooks,
} from "./access/tool-gate.ts";
export type {
	MessageRole,
	TextPart,
	ImageSource,
	ImagePart,
	MessageContentPart,
	MessageMetadata,
	MessageBase,
	SystemMessage,
	UserMessage,
	AssistantMessage,
	ToolResultMessage,
	Message,
	Conversation,
} from "./kernel/message-protocol.ts";
export type {
	ModelRef,
	ModelCapabilities,
	ModelDescriptor,
	GenerationParams,
	ToolChoice,
	FinishReason,
	ModelResponseStatus,
	TokenUsage,
	ModelErrorCode,
	ModelError,
	ModelRequest,
	ModelRetryPolicy,
	ModelResponse,
	ModelResponseFinished,
	ModelResponseFailed,
	ModelStreamEvent,
} from "./kernel/model-protocol.ts";
