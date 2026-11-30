import { Module } from "@nestjs/common";
import { LspController } from "./lsp.controller";
import { LspService } from "./lsp.service";

/** LSP 模块：工作区符号索引 + 补全 */
@Module({
	controllers: [LspController],
	providers: [LspService],
	exports: [LspService],
})
export class LspModule {}
