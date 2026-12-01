import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Post, Put, Query, Res } from "@nestjs/common";
import type { Response } from "express";
import { SkipTransform } from "../../../common/skip-transform.decorator";
import { AgentService } from "./agent.service";

/// 图片入参：base64 与 mime，支持多图
export interface PromptImageBody {
	data?: string;
	mimeType?: string;
}

/// 独立用户依赖入参（与历史上下文检索隔离）
export interface PromptDependenciesBody {
	refs?: Array<{ path: string; name?: string; kind?: "file" | "folder" }>;
	selections?: Array<{ path: string; name?: string; from: number; to: number; code: string }>;
}

/// 启动一轮对话的入参
export interface PromptBody {
	text?: string;
	/** 对话模式：chat 只读，agent 可改文件 */
	mode?: string;
	/** 用户显式附带的文件/代码片段依赖 */
	deps?: PromptDependenciesBody;
	/** 图片：仅视觉模型会真正收到，非视觉模型由子进程降级为路径说明 */
	images?: PromptImageBody[];
	/** 图片在工作区中的相对路径，降级时写进提示词 */
	imagePaths?: string[];
}

/// 续接任务入参
export interface ContinueBody {
	text?: string;
	mode?: string;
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
	deps?: PromptDependenciesBody;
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
	configId?: string;
	provider?: string;
	modelId?: string;
	thinkingLevel?: string;
}

/// 新增 / 更新自定义模型的入参
export interface CustomModelBody {
	configId?: string;
	originalConfigId?: string;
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

/// 更新 Prompt 模板入参
export interface PromptTemplateBody {
	template?: string;
}

function formatExportStamp(now = new Date()): string {
	const p = (n: number) => String(n).padStart(2, "0");
	return `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
}

/**
 * pi-agent 接口转发：/api/agent/* → 子进程 /api/*
 */
@Controller("agent")
export class AgentController {
	constructor(private readonly agent: AgentService) {}

	@Get("health")
	health(): { ok: boolean } {
		return { ok: this.agent.isReady() };
	}

	@Get("state")
	state(): Promise<unknown> {
		return this.agent.forward("GET", "/state");
	}

	/** 导出完整对话历史（Markdown + 结构化消息） */
	@Get("export")
	exportHistory(): Promise<unknown> {
		return this.agent.forward("GET", "/export");
	}

	/** 直接以附件流形式下载完整 Markdown 对话文件，规避 JSON 信封放大与超时风险 */
	@SkipTransform()
	@Get("export/download")
	async downloadExportMarkdown(@Query("filename") filename: string | undefined, @Res() res: Response): Promise<void> {
		const data = (await this.agent.forward("GET", "/export")) as { markdown?: string };
		const markdown = typeof data?.markdown === "string" ? data.markdown : "";
		const base = (filename && filename.trim().replace(/[^a-zA-Z0-9._\-\u4e00-\u9fff]+/g, "-")) || `chat-history-${formatExportStamp()}.md`;
		const finalName = base.toLowerCase().endsWith(".md") ? base : `${base}.md`;
		const buf = Buffer.from(markdown, "utf8");
		res.setHeader("Content-Type", "text/markdown; charset=utf-8");
		res.setHeader("Content-Disposition", `attachment; filename="${encodeURIComponent(finalName)}"`);
		res.setHeader("Content-Length", String(buf.length));
		res.send(buf);
	}

	@SkipTransform()
	@Get("events")
	events(@Res() res: Response): Promise<void> {
		return this.agent.pipeEvents(res);
	}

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
			deps: body?.deps,
			images,
			imagePaths: Array.isArray(body?.imagePaths) ? body.imagePaths : [],
		});
	}

	/** 从断点精确续接未完成/中断任务 */
	@HttpCode(HttpStatus.ACCEPTED)
	@Post("continue")
	continueTask(@Body() body?: ContinueBody): Promise<unknown> {
		return this.agent.forward("POST", "/continue", {
			text: typeof body?.text === "string" ? body.text : "继续",
			mode: body?.mode,
		});
	}

	@HttpCode(HttpStatus.OK)
	@Post("mode")
	mode(@Body() body: ModeBody): Promise<unknown> {
		const mode = body?.mode === "chat" ? "chat" : "agent";
		return this.agent.forward("POST", "/mode", { mode });
	}

	@Get("stats")
	stats(): Promise<unknown> {
		return this.agent.forward("GET", "/stats");
	}

	@HttpCode(HttpStatus.OK)
	@Post("abort")
	abort(): Promise<unknown> {
		return this.agent.forward("POST", "/abort", {});
	}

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
			deps: body?.deps,
			images,
			imagePaths: Array.isArray(body?.imagePaths) ? body.imagePaths : [],
		});
	}

	@HttpCode(HttpStatus.OK)
	@Post("delete")
	deleteMessage(@Body() body: DeleteMessageBody): Promise<unknown> {
		return this.agent.forward("POST", "/delete", {
			seq: body?.seq,
			target: body?.target === "assistant" ? "assistant" : "turn",
		});
	}

	@HttpCode(HttpStatus.OK)
	@Post("clear")
	clear(): Promise<unknown> {
		return this.agent.forward("POST", "/clear", {});
	}

	@Post("confirm")
	confirm(@Body() body: ConfirmBody): Promise<unknown> {
		return this.agent.forward("POST", "/confirm", { ok: !!body?.ok });
	}

	@Post("model")
	model(@Body() body: ModelBody): Promise<unknown> {
		return this.agent.forward("POST", "/model", {
			configId: body?.configId,
			provider: body?.provider,
			modelId: body?.modelId,
			thinkingLevel: body?.thinkingLevel,
		});
	}

	@Get("models/custom")
	listCustomModels(): Promise<unknown> {
		return this.agent.forward("GET", "/models/custom");
	}

	@Post("models/custom")
	createCustomModel(@Body() body: CustomModelBody): Promise<unknown> {
		return this.agent.forward("POST", "/models/custom", body);
	}

	@Put("models/custom")
	updateCustomModel(@Body() body: CustomModelBody): Promise<unknown> {
		return this.agent.forward("PUT", "/models/custom", body);
	}

	@Delete("models/custom")
	deleteCustomModel(@Query("configId") configId?: string, @Query("id") id?: string): Promise<unknown> {
		const params = new URLSearchParams();
		if (configId) params.set("configId", configId);
		if (id) params.set("id", id);
		const qs = params.toString();
		return this.agent.forward("DELETE", `/models/custom${qs ? `?${qs}` : ""}`);
	}

	/** 动态 Prompt 模板获取 / 保存 / 重置 */
	@Get("prompt-template")
	getPromptTemplate(): Promise<unknown> {
		return this.agent.forward("GET", "/prompt-template");
	}

	@Put("prompt-template")
	savePromptTemplate(@Body() body: PromptTemplateBody): Promise<unknown> {
		return this.agent.forward("PUT", "/prompt-template", {
			template: typeof body?.template === "string" ? body.template : "",
		});
	}

	@HttpCode(HttpStatus.OK)
	@Post("prompt-template/reset")
	resetPromptTemplate(): Promise<unknown> {
		return this.agent.forward("POST", "/prompt-template/reset", {});
	}
}
