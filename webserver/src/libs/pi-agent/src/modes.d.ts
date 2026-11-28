export type Mode = "default" | "plan" | "review";
export declare const MODES: Record<Mode, {
    label: string;
    readOnly: boolean;
    systemPrompt: string;
}>;
/** 按模式过滤可用工具：只读模式下只保留 read */
export declare function filterToolsByMode<T extends {
    name: string;
}>(tools: T[], mode: Mode): T[];
