export declare const MAX_LINES = 2000;
export declare const MAX_BYTES: number;
export declare function resolvePath(p: string, cwd: string): string;
export interface Truncated {
    text: string;
    truncated: boolean;
}
/** 按行数 + 字节数双重截断，超限时保留头部并提示 */
export declare function truncate(text: string, maxLines?: number, maxBytes?: number): Truncated;
/** 文件不存在时抛出清晰错误 */
export declare function assertExists(file: string): void;
export declare function isBinary(buf: Buffer): boolean;
