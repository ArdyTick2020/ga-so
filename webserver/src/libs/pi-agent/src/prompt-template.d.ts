import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { type ContinuationAnalysis, type TaskCheckpointStore } from "./task-checkpoint.ts";
export interface PromptPlaceholderSpec {
    key: string;
    token: string;
    required: boolean;
    description: string;
}
export declare const PROMPT_PLACEHOLDERS: PromptPlaceholderSpec[];
export declare const DEFAULT_PROMPT_TEMPLATE: string;
export interface PromptTemplateConfig {
    template: string;
    updatedAt: string;
    isDefault: boolean;
}
export interface ExternalFileAttachment {
    path: string;
    name?: string;
    kind?: "file" | "folder";
}
export interface ExternalSelectionAttachment {
    path: string;
    name?: string;
    from: number;
    to: number;
    code: string;
}
export interface ExternalDependenciesInput {
    refs?: ExternalFileAttachment[];
    selections?: ExternalSelectionAttachment[];
    imagePaths?: string[];
    nonVisionImageNotice?: boolean;
}
/**
 * 动态 Prompt 模板管理器与上下文相关性检索器：
 * - 单一配置真源：<dataDir>/prompt-template.json
 * - 请求发送前在内存中瞬态组装完整 Prompt，绝不回写 session.jsonl 或 UI 对话记录
 */
export declare class PromptTemplateManager {
    private readonly file;
    private config;
    constructor(dataDir: string);
    private load;
    getState(): {
        template: string;
        defaultTemplate: string;
        updatedAt: string;
        isDefault: boolean;
        placeholders: PromptPlaceholderSpec[];
        warnings: string[];
    };
    validate(template: string): {
        valid: boolean;
        warnings: string[];
        sanitized: string;
    };
    save(template: string): {
        template: string;
        defaultTemplate: string;
        updatedAt: string;
        isDefault: boolean;
        placeholders: PromptPlaceholderSpec[];
        warnings: string[];
    };
    reset(): {
        template: string;
        defaultTemplate: string;
        updatedAt: string;
        isDefault: boolean;
        placeholders: PromptPlaceholderSpec[];
        warnings: string[];
    };
    formatExternalDependencies(deps?: ExternalDependenciesInput): string;
    /**
     * 基于相关性 + 近期未完成度检索真正相关的历史片段，避免“开头+结尾”机械截取漏掉近期中断任务或误关联旧任务。
     */
    retrieveRelevantHistory(userInput: string, historyMessages: AgentMessage[], deps: ExternalDependenciesInput | undefined, continuation: ContinuationAnalysis): string;
    /**
     * 依据当前模板在请求发送前动态组装内部 Prompt（纯内存态，不入库）。
     */
    assembleRequestPrompt(params: {
        rawUserInput: string;
        historyMessages: AgentMessage[];
        deps?: ExternalDependenciesInput;
        checkpointStore: TaskCheckpointStore;
        forceContinue?: boolean;
        extraRecoveryNote?: string;
    }): {
        assembledPrompt: string;
        continuation: ContinuationAnalysis;
    };
}
