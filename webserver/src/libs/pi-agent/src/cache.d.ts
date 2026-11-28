/**
 * 文件读取缓存：按 路径 + mtime + size 命中，文件改动后自动失效。
 * 减少重复读盘（工具链反复 read 同一文件时复用）。
 */
export declare class ReadCache {
    private readonly map;
    get(file: string): string | undefined;
    set(file: string, text: string): void;
    invalidate(file?: string): void;
    get size(): number;
}
