export type AiLogLevel = "INFO" | "WARN" | "ERROR";
export declare function redactText(raw: string): string;
export declare function sanitizeLogValue(value: unknown, depth?: number): unknown;
/**
 * AI 执行日志记录器：
 * - 按日期落盘到 `<dataDir>/logs/ai/YYYY-MM-DD-ai.log`
 * - 自动对 API Key / Bearer Token / 敏感字段脱敏
 * - 当当日日志文件在设置页被用户删除时自动重建目录与文件继续写入，不中断运行
 */
export declare class AiExecutionLogger {
    private readonly aiDir;
    constructor(dataDir: string);
    log(level: AiLogLevel, event: string, detail?: Record<string, unknown>): void;
}
