/**
 * 文件读取缓存：按 路径 + mtime + size 命中，文件改动后自动失效。
 * 同时支持上下文级切片去重跟踪，防止 AI 在压缩/循环中重复读取同一未变更文件片段造成上下文膨胀。
 */
export declare class ReadCache {
    private readonly map;
    private readonly activeSlices;
    get(file: string): string | undefined;
    set(file: string, text: string): void;
    invalidate(file?: string): void;
    /**
     * 检查并登记当前活跃上下文中的文件读取范围：
     * 若同一文件+行号范围在内容未变化的情况下已被读过且仍在活跃视图中，返回 duplicate: true 供工具拦截重复输出。
     */
    trackSlice(file: string, start: number, end: number): {
        duplicate: boolean;
        hits: number;
    };
    /** 当上下文压缩裁剪掉部分历史时，只保留仍在活跃尾部内的读取记录，其余允许再次按需重读 */
    pruneInactiveSlices(keptFilesInTail: Set<string>): void;
    clearSlices(): void;
    get size(): number;
}
