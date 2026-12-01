import * as http from "node:http";
import { type MiniPiRuntime } from "./agent-factory.ts";
import type { Mode } from "./modes.ts";
export interface AgentApiServerOptions {
    /** 监听端口，0 表示由系统分配 */
    port: number;
    /** 监听地址，默认 127.0.0.1 */
    host?: string;
    demo: boolean;
    modelId?: string;
    mode?: Mode;
    /** 工作目录：工具执行的 cwd */
    cwd: string;
    /** 数据目录：会话、统计、自定义模型、信任记录、日志 */
    dataDir: string;
    /** 沙箱根：设置后工具无法读写该目录之外的内容 */
    sandboxRoot?: string;
    /** 非 /api 的 GET 请求交给它处理（旧 Web UI 静态托管用） */
    handleStatic?: (req: http.IncomingMessage, res: http.ServerResponse, urlPath: string) => void;
    /** 服务就绪回调：实际端口 */
    onReady?: (port: number) => void;
}
export interface AgentApiServer {
    runtime: MiniPiRuntime;
    server: http.Server;
    port: number;
    close(): Promise<void>;
}
export declare function createAgentApiServer(options: AgentApiServerOptions): Promise<AgentApiServer>;
