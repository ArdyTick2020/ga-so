import type { AgentMessage } from "@earendil-works/pi-agent-core";
/**
 * 会话持久化 + 快照备份/回滚 + Markdown 导出。
 * 存储目录布局：
 *   <dir>/session.jsonl          当前会话（每条消息一行 JSON）
 *   <dir>/snapshots/             历史快照（备份）
 */
export declare class SessionStore {
    readonly dir: string;
    private readonly maxSnapshots;
    constructor(dir: string, maxSnapshots?: number);
    private get sessionFile();
    /** 读取当前会话；无文件返回空数组 */
    load(): AgentMessage[];
    /** 全量落盘当前会话（每条消息一行 JSON） */
    save(messages: AgentMessage[]): void;
    /** 打一个快照备份；超出上限时丢弃最旧的 */
    backup(messages: AgentMessage[], tag?: string): string;
    /** 列出可用快照（新→旧） */
    listSnapshots(): string[];
    /** 按文件名或序号回滚，返回恢复出的消息列表 */
    rollback(snapshotRef: string | number): AgentMessage[];
    private prune;
    /** 导出为安全规范的 Markdown 文本（兼容超长内容、嵌套代码块、工具输出与错误信息） */
    exportMarkdown(messages: AgentMessage[]): string;
    /** 导出到指定 md 文件 */
    exportToFile(messages: AgentMessage[], outPath: string): void;
}
