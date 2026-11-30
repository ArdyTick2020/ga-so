import { Agent } from "@earendil-works/pi-agent-core";
import { createModels } from "@earendil-works/pi-ai";
import { ReadCache } from "./cache.ts";
import { TrustStore } from "./trust.ts";
import { SessionStore } from "./persistence.ts";
import { StatsLogger } from "./stats.ts";
import { type McpServerConfig } from "./mcp.ts";
import { type Mode } from "./modes.ts";
import { CacheLedger, PrefixTracker, VolatileScratch } from "./cache-layers.ts";
export interface MiniPiOptions {
    cwd: string;
    dataDir: string;
    /** demo 模式：脚本化假模型，不联网、不需要 key */
    demo?: boolean;
    modelId?: string;
    mode?: Mode;
    mcpServers?: McpServerConfig[];
    /** 信任确认回调（TUI 注入）；非交互默认放行 */
    confirm?: (msg: string) => Promise<boolean>;
    /** 沙箱根：设置后文件工具与 bash 只能操作该目录内的内容 */
    sandboxRoot?: string;
    /** 上下文压缩发生后的回调：供前端在工具列表里展示压缩记录 */
    onContextBreak?: (info: {
        kind: "summary" | "prune";
        pruned: number;
        ratio: number;
        durationMs: number;
    }) => void;
}
export interface MiniPiRuntime {
    agent: Agent;
    store: SessionStore;
    stats: StatsLogger;
    trust: TrustStore;
    cache: ReadCache;
    mode: Mode;
    mcpErrors: string[];
    /** 模型注册表：运行时按 providerId + model id 查找/切换模型 */
    models: ReturnType<typeof createModels>;
    providerId: string;
    /** 缓存命中记账账本 */
    ledger: CacheLedger;
    /** 前缀指纹跟踪：识别前缀重建导致的缓存断裂 */
    tracker: PrefixTracker;
    /** 本轮草稿区（临时推理/计划，不落持久日志） */
    scratch: VolatileScratch;
}
/** 组装完整运行时：模型 + 四工具 + MCP + 缓存 + 信任闸门 + 超时 + 重试 + 压缩 + 持久化钩子 */
export declare function buildAgent(opts: MiniPiOptions): Promise<MiniPiRuntime>;
