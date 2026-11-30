/**--------------------------------------------
 * @author lyf
 * @since 2026-11-22
 * @description 公共设置-模型配置类型契约：模型、等级、自定义模型与表单值
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

/// 设置目录里「模型配置」节点的 key
export const MODEL_SETTINGS_KEY = 'settings.model'

/// 设置目录里「外观」节点的 key
export const THEME_SETTINGS_KEY = 'settings.appearance'

/// 设置项的 DOM 标识：搜索命中后滚动并聚焦到对应行
export const MODEL_SETTING_ITEM_ID = {
    model: 'model-default',
    thinking: 'model-thinking',
    custom: 'model-custom',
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

/// 可选模型：由 pi-agent 下发，前端只消费展示字段
export interface ModelOption {
    id: string
    name: string
    provider: string
    /// 是否为用户自定义模型
    custom?: boolean
    /// 是否支持图片理解
    vision?: boolean
}

/**
 * 自定义模型：id 用于拼出 provider 前缀，baseUrl 必填
 * - {@link apiKey} 为空时沿用环境变量里的密钥
 */
export interface CustomModelEntry {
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
