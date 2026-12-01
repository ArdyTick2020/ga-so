/**--------------------------------------------
 * @author lyf
 * @since 2026-11-22
 * @description 公共设置类型契约：模型配置（configId 解耦）、Prompt 模板、三分类日志与外观
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

/// 设置目录节点 key
export const MODEL_SETTINGS_KEY = 'settings.model'
export const PROMPT_SETTINGS_KEY = 'settings.prompt'
export const LOGS_SETTINGS_KEY = 'settings.logs'
export const THEME_SETTINGS_KEY = 'settings.appearance'

/// 设置项 DOM 标识：搜索命中后滚动并聚焦到对应行
export const MODEL_SETTING_ITEM_ID = {
    model: 'model-default',
    thinking: 'model-thinking',
    custom: 'model-custom',
    promptTemplate: 'prompt-template-editor',
    logs: 'logs-manager',
    theme: 'appearance-theme'
} as const

/// 思考等级：与 pi-agent 的取值保持一致
export type ThinkingLevel = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'

/// 思考等级下拉项：值 + 中文标签
export const THINKING_LEVEL_OPTIONS: Array<{ value: ThinkingLevel; label: string }> = [
    { value: 'off', label: '关闭' },
    { value: 'minimal', label: '极简' },
    { value: 'low', label: '低' },
    { value: 'medium', label: '中' },
    { value: 'high', label: '高' },
    { value: 'xhigh', label: '极高' },
    { value: 'max', label: '最大' }
]

/// 可选模型：由 pi-agent 下发，configId 区分同名/同 id 不同配置
export interface ModelOption {
    configId?: string
    id: string
    name: string
    provider: string
    baseUrl?: string
    /// 是否为用户自定义模型
    custom?: boolean
    /// 是否支持图片理解
    vision?: boolean
}

/**
 * 自定义模型：configId 为唯一配置主键，id 为发往上游接口的真实 Model ID
 */
export interface CustomModelEntry {
    configId?: string
    id: string
    name?: string
    baseUrl: string
    apiKey?: string
    contextWindow?: number
    maxTokens?: number
    reasoning?: boolean
    vision?: boolean
}

/// 模型配置快照：来自 /api/agent/state
export interface ModelConfigSnapshot {
    configId: string
    modelId: string
    thinkingLevel: ThinkingLevel
    availableModels: ModelOption[]
    customModels: CustomModelEntry[]
    demo: boolean
}

/// 自定义模型表单值：编辑与新增共用
export interface CustomModelFormValues {
    id: string
    name: string
    baseUrl: string
    apiKey: string
    contextWindow: number
    maxTokens: number
    reasoning: boolean
    vision: boolean
}

/// 自定义模型数值范围：与 pi-agent 的默认值对齐
export const CUSTOM_MODEL_LIMITS = {
    contextWindow: { min: 1024, step: 1024, defaultValue: 65536 },
    maxTokens: { min: 256, step: 256, defaultValue: 8192 }
} as const

/// 动态 Prompt 模板占位符说明
export interface PromptPlaceholderMeta {
    key: string
    token: string
    required: boolean
    description: string
}

/// 动态 Prompt 模板状态
export interface PromptTemplateSnapshot {
    template: string
    defaultTemplate: string
    updatedAt: string
    isDefault: boolean
    placeholders: PromptPlaceholderMeta[]
    warnings: string[]
}

/// 三分类日志
export type LogCategoryKey = 'operation' | 'runtime' | 'ai'

export interface LogFileItem {
    category: LogCategoryKey
    name: string
    date: string
    size: number
    updatedAt: string
}

export interface LogCategoryGroup {
    key: LogCategoryKey
    label: string
    suffix: string
    description: string
    files: LogFileItem[]
}

export interface LogPreviewData {
    name: string
    content: string
    truncated: boolean
    totalSize: number
}
