/**
 * Kernel 层规范：MCP 服务器连接配置契约（propmt-6 职责审计后保留，spec §5）。
 * JSON-RPC 子进程连接、工具发现与桥接实现位于 other/kernel/mcp.ts。
 */
export interface McpServerConfig {
	name: string;
	command: string;
	args?: string[];
	env?: Record<string, string>;
}
