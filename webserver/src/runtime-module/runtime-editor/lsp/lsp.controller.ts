import { Body, Controller, Get, HttpCode, Post } from "@nestjs/common";
import { LspService } from "./lsp.service";
import type { CompleteRequest, CompleteResponse } from "./lsp.types";

/**
 * LSP 补全接口：
 * - POST /lsp/complete 前端随每次按键（防抖后）请求，带上当前缓冲
 * - GET  /lsp/status   返回索引规模，供健康检查与冒烟测试使用
 */
@Controller("lsp")
export class LspController {
	constructor(private readonly lsp: LspService) {}

	/** 补全：只依赖当前缓冲与光标，不做跨请求状态 */
	@Post("complete")
	@HttpCode(200)
	complete(@Body() body: CompleteRequest): Promise<CompleteResponse> {
		return this.lsp.complete(body ?? {});
	}

	/** 索引状态 */
	@Get("status")
	status(): { ok: true; files: number; symbols: number } {
		const stats = this.lsp.stats();
		return { ok: true, files: stats.files, symbols: stats.symbols };
	}
}
