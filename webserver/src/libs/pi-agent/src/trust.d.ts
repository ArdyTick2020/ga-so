/** 目录信任确认：未信任目录下的写操作/命令执行需先确认，确认后持久化标记。 */
export declare class TrustStore {
    private readonly file;
    private trusted;
    constructor(dataDir: string);
    private read;
    private persist;
    isTrusted(dir: string): boolean;
    trust(dir: string): void;
    /**
     * 确认是否放行。
     * @param confirm TUI 回调：返回 true 表示用户同意
     */
    ensureTrusted(dir: string, confirm: (msg: string) => Promise<boolean>): Promise<boolean>;
}
