import type { AgentTool } from "@earendil-works/pi-agent-core";
export interface McpServerConfig {
    name: string;
    command: string;
    args?: string[];
    env?: Record<string, string>;
}
/**
 * 最小 MCP stdio 客户端：initialize → tools/list → tools/call。
 * 只接入工具能力，不实现 resources / prompts。
 */
export declare class McpClient {
    private proc;
    private nextId;
    private pending;
    private buffer;
    private readonly name;
    private constructor();
    static connect(server: McpServerConfig): Promise<McpClient>;
    private onData;
    private call;
    private notify;
    listTools(): Promise<AgentTool[]>;
    close(): void;
}
/** 批量连接多个 MCP server，汇总工具；连接失败的 server 跳过并告警 */
export declare function connectMcpServers(servers?: McpServerConfig[]): Promise<{
    tools: AgentTool[];
    errors: string[];
}>;
