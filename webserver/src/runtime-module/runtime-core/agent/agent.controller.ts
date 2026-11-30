import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Post, Put, Query, Res } from "@nestjs/common";
import type { Response } from "express";
import { SkipTransform } from "../../../common/skip-transform.decorator";
import { AgentService } from "./agent.service";

/// 图片入参：base64 与 mime，支持多图
export interface PromptImageBody {
	data?: string;
	mimeType?: string;
}

/// 启动一轮对话的入参
export interface PromptBody {
	text?: string;
	/** 对话模式：chat 只读，agent 可改文件 */
	mode?: string;
	/** 图片：仅视觉模型会真正收到，非视觉模型由子进程降级为路径说明 */
	images?: PromptImageBody[];
	/** 图片在工作区中的相对路径，降级时写进提示词 */
	imagePaths?: string[];
}

/// 切换对话模式入参
export interface ModeBody {
	mode?: string;
}

/// 撤回并可选重发的入参
export interface RewindBody {
	seq?: number;
	text?: string;
	mode?: string;
	images?: PromptImageBody[];
	imagePaths?: string[];
}

/// 删除消息入参
export interface DeleteMessageBody {
	seq?: number;
	target?: "turn" | "assistant";
}

/// 目录信任确认入参
export interface ConfirmBody {
	ok?: boolean;
}

/// 切换模型入参
export interface ModelBody {
	modelId?: string;
	thinkingLevel?: string;
}

/// 新增 / 更新自定义模型的入参
export interface CustomModelBody {
	originalId?: string;
	model?: unknown;
	id?: string;
	name?: string;
	baseUrl?: string;
	apiKey?: string;
	contextWindow?: number;
	maxTokens?: number;
	reasoning?: boolean;
	vision?: boolean;
}

/**
 * pi-agent 接口转发：/api/agent/* → 子进程 /api/*
 *
 * 所有接口都走统一信封，只有 SSE 事件流按原样透传。
 */
@Controller("agent")
export class AgentController {
	constructor(private readonly agent: AgentService) {}

	/** 转发健康检查：返回子进程就绪状态 */
	@Get("health")
	health(): { ok: boolean } {
		return { ok: this.agent.isReady() };
	}

	/** 当前模型 / 模式 / 忙碌状态 / 历史消息 / 统计 */
	@Get("state")
	state(): Promise<unknown> {
		return this.agent.forward("GET", "/state");
	}

	/** 导出完整对话历史（Markdown + 结构化消息） */
	@Get("export")
	exportHistory(): Promise<unknown> {
		return this.agent.forward("GET", "/export");
	}

	/** SSE 事件流：原样透传子进程输出 */
	@SkipTransform()
	@Get("events")
	events(@Res() res: Response): Promise<void> {
		return this.agent.pipeEvents(res);
	}

	/** 启动一轮对话，busy 时由子进程返回 409 */
	@HttpCode(HttpStatus.ACCEPTED)
	@Post("prompt")
	prompt(@Body() body: PromptBody): Promise<unknown> {
		const images = Array.isArray(body?.images)
			? body.images
				.filter((image) => typeof image?.data === "string" && typeof image?.mimeType === "string")
				.map((image) => ({ type: "image", data: image.data, mimeType: image.mimeType }))
			: [];
		return this.agent.forward("POST", "/prompt", {
			text: typeof body?.text === "string" ? body.text : "",
			mode: body?.mode,
			images,
			imagePaths: Array.isArray(body?.imagePaths) ? body.imagePaths : [],
		});
	}

	/** 切换对话模式：chat 只读工具，agent 全量工具 */
	@HttpCode(HttpStatus.OK)
	@Post("mode")
	mode(@Body() body: ModeBody): Promise<unknown> {
		const mode = body?.mode === "chat" ? "chat" : "agent";
		return this.agent.forward("POST", "/mode", { mode });
	}

	/** 会话与压缩统计：生产巡检与 token 报告使用 */
	@Get("stats")
	stats(): Promise<unknown> {
		return this.agent.forward("GET", "/stats");
	}

	/** 中止当前这一轮生成 */
	@HttpCode(HttpStatus.OK)
	@Post("abort")
	abort(): Promise<unknown> {
		return this.agent.forward("POST", "/abort", {});
	}

	/** 撤回指定用户消息，可附带重发文本与图片/模式 */
	@HttpCode(HttpStatus.ACCEPTED)
	@Post("rewind")
	rewind(@Body() body: RewindBody): Promise<unknown> {
		const images = Array.isArray(body?.images)
			? body.images
				.filter((image) => typeof image?.data === "string" && typeof image?.mimeType === "string")
				.map((image) => ({ type: "image", data: image.data, mimeType: image.mimeType }))
			: [];
		return this.agent.forward("POST", "/rewind", {
			seq: body?.seq,
			text: typeof body?.text === "string" ? body.text : "",
			mode: body?.mode,
			images,
			imagePaths: Array.isArray(body?.imagePaths) ? body.imagePaths : [],
		});
	}

	/** 删除单轮对话或对应助手回复 */
	@HttpCode(HttpStatus.OK)
	@Post("delete")
	deleteMessage(@Body() body: DeleteMessageBody): Promise<unknown> {
		return this.agent.forward("POST", "/delete", {
			seq: body?.seq,
			target: body?.target === "assistant" ? "assistant" : "turn",
		});
	}

	/** 清空全部对话历史 */
	@HttpCode(HttpStatus.OK)
	@Post("clear")
	clear(): Promise<unknown> {
		return this.agent.forward("POST", "/clear", {});
	}

	/** 回应目录信任确认 */
	@Post("confirm")
	confirm(@Body() body: ConfirmBody): Promise<unknown> {
		return this.agent.forward("POST", "/confirm", { ok: !!body?.ok });
	}

	/** 切换模型 / 思考等级 */
	@Post("model")
	model(@Body() body: ModelBody): Promise<unknown> {
		return this.agent.forward("POST", "/model", {
			modelId: body?.modelId,
			thinkingLevel: body?.thinkingLevel,
		});
	}

	/** 自定义模型列表 */
	@Get("models/custom")
	listCustomModels(): Promise<unknown> {
		return this.agent.forward("GET", "/models/custom");
	}

	/** 新增自定义模型 */
	@Post("models/custom")
	createCustomModel(@Body() body: CustomModelBody): Promise<unknown> {
		return this.agent.forward("POST", "/models/custom", body);
	}

	/** 更新自定义模型：originalId 指向被修改的条目 */
	@Put("models/custom")
	updateCustomModel(@Body() body: CustomModelBody): Promise<unknown> {
		return this.agent.forward("PUT", "/models/custom", body);
	}

	/** 删除自定义模型 */
	@Delete("models/custom")
	deleteCustomModel(@Query("id") id?: string): Promise<unknown> {
		const suffix = id ? `?id=${encodeURIComponent(id)}` : "";
		return this.agent.forward("DELETE", `/models/custom${suffix}`);
	}
}
