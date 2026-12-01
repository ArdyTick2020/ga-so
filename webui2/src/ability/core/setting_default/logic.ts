/**--------------------------------------------
 * @author lyf
 * @since 2026-11-22
 * @description 公共设置逻辑：模型配置（configId）、Prompt 模板接口、三分类日志管理与搜索索引
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

import { onRef } from '@/utils'
import { del, get, http, post, put } from '@/ability/core/request'
import type { SettingsCatalogNode, SettingsSearchNode } from '@/ability/core/settings'
import {
    LOGS_SETTINGS_KEY,
    MODEL_SETTINGS_KEY,
    MODEL_SETTING_ITEM_ID,
    PROMPT_SETTINGS_KEY,
    THEME_SETTINGS_KEY,
    THINKING_LEVEL_OPTIONS
} from './declare'
import type {
    CustomModelEntry,
    LogCategoryGroup,
    LogCategoryKey,
    LogPreviewData,
    ModelConfigSnapshot,
    ModelOption,
    PromptTemplateSnapshot,
    ThinkingLevel
} from './declare'

/// 版本号只负责驱动订阅，配置本体不装箱，避免整份状态被代理包裹
const state = onRef({
    version: 0 as number,
    loading: false as boolean,
    error: '' as string
})

/// 最近一次拉取到的模型配置：未加载时为 null
let config: ModelConfigSnapshot | null = null

/// /api/agent/state 中用到的字段
interface AgentStateResponse {
    configId?: string
    modelId?: string
    thinkingLevel?: string
    availableModels?: ModelOption[]
    customModels?: CustomModelEntry[]
    demo?: boolean
}

function bump(): void {
    state.version = Number(state.version) + 1
}

function normalizeLevel(value: string | undefined): ThinkingLevel {
    const hit = THINKING_LEVEL_OPTIONS.find(option => option.value === value)
    return hit ? hit.value : 'off'
}

export function readModelConfig(): ModelConfigSnapshot | null {
    Number(state.version)
    return config
}

export function isModelConfigLoading(): boolean {
    Number(state.version)
    return Number(state.loading) === 1
}

export function readModelConfigError(): string {
    Number(state.version)
    return String(state.error)
}

export async function refreshModelConfig(): Promise<void> {
    if (Number(state.loading) === 1) return
    state.loading = true
    bump()
    try {
        const raw = await get<AgentStateResponse>('/agent/state')
        config = {
            configId: typeof raw.configId === 'string' ? raw.configId : '',
            modelId: typeof raw.modelId === 'string' ? raw.modelId : '',
            thinkingLevel: normalizeLevel(raw.thinkingLevel),
            availableModels: Array.isArray(raw.availableModels) ? raw.availableModels : [],
            customModels: Array.isArray(raw.customModels) ? raw.customModels : [],
            demo: !!raw.demo
        }
        state.error = ''
    } catch (cause) {
        state.error = cause instanceof Error ? cause.message : '读取模型配置失败'
    } finally {
        state.loading = false
        bump()
    }
}

/**
 * 切换当前模型（按 configId 精准切换，解决同 modelId 多配置串位问题）
 */
export async function selectModel(selection: string): Promise<void> {
    const found = config?.availableModels.find(item => item.configId === selection)
        ?? config?.availableModels.find(item => item.id === selection)
    await post('/agent/model', {
        configId: found?.configId ?? selection,
        provider: found?.provider,
        modelId: found?.id ?? selection
    })
    await refreshModelConfig()
}

export async function selectThinkingLevel(level: ThinkingLevel): Promise<void> {
    await post('/agent/model', { thinkingLevel: level })
    await refreshModelConfig()
}

export async function createCustomModel(entry: CustomModelEntry): Promise<void> {
    await post('/agent/models/custom', entry)
    await refreshModelConfig()
}

export async function updateCustomModel(originalConfigId: string, entry: CustomModelEntry): Promise<void> {
    await put('/agent/models/custom', {
        originalConfigId,
        originalId: originalConfigId,
        model: {
            ...entry,
            configId: originalConfigId
        }
    })
    await refreshModelConfig()
}

export async function deleteCustomModel(configIdOrId: string): Promise<void> {
    await del('/agent/models/custom', {
        params: { configId: configIdOrId, id: configIdOrId }
    })
    await refreshModelConfig()
}

// ---------------------------------------------------------------------------
// 动态 Prompt 模板 API
// ---------------------------------------------------------------------------

export async function fetchPromptTemplate(): Promise<PromptTemplateSnapshot> {
    return get<PromptTemplateSnapshot>('/agent/prompt-template')
}

export async function savePromptTemplate(template: string): Promise<PromptTemplateSnapshot> {
    return put<PromptTemplateSnapshot>('/agent/prompt-template', { template })
}

export async function resetPromptTemplate(): Promise<PromptTemplateSnapshot> {
    return post<PromptTemplateSnapshot>('/agent/prompt-template/reset', {})
}

// ---------------------------------------------------------------------------
// 三分类日志管理 API（操作日志 / 服务运行日志 / AI 执行日志）
// ---------------------------------------------------------------------------

export async function fetchLogCategories(): Promise<LogCategoryGroup[]> {
    const res = await get<{ categories?: LogCategoryGroup[] }>('/logs')
    return Array.isArray(res.categories) ? res.categories : []
}

export async function previewLogFile(category: LogCategoryKey, name: string): Promise<LogPreviewData> {
    return get<LogPreviewData>('/logs/preview', { params: { category, name } })
}

function saveBlobDownload(blob: Blob, filename: string): void {
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = filename
    anchor.style.display = 'none'
    document.body.appendChild(anchor)
    anchor.click()
    document.body.removeChild(anchor)
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

export async function downloadSingleLogFile(category: LogCategoryKey, name: string): Promise<void> {
    const res = await http.get<Blob>('/logs/download', {
        params: { category, name },
        responseType: 'blob'
    })
    saveBlobDownload(res.data, name)
}

export async function exportLogsZip(category: LogCategoryKey, names: string[]): Promise<string> {
    const res = await http.post<Blob>('/logs/export-zip', { category, names }, {
        responseType: 'blob'
    })
    const disposition = String(res.headers['content-disposition'] ?? '')
    const match = /filename="([^"]+)"/i.exec(disposition)
    const stamp = new Date().toISOString().slice(0, 10)
    const filename = match?.[1] || `logs-${category}-${stamp}.zip`
    saveBlobDownload(res.data, filename)
    return filename
}

export async function deleteLogFiles(category: LogCategoryKey, names: string[]): Promise<{ deleted: string[]; missing: string[] }> {
    return del<{ deleted: string[]; missing: string[] }>('/logs', {
        data: { category, names }
    })
}

// ---------------------------------------------------------------------------
// 设置目录与搜索索引
// ---------------------------------------------------------------------------

interface ModelSearchItem {
    key: string
    label: string
    itemId: string
}

const SEARCH_ITEMS: ModelSearchItem[] = [
    { key: 'settings.model.default', label: '默认模型', itemId: MODEL_SETTING_ITEM_ID.model },
    { key: 'settings.model.thinking', label: '思考等级', itemId: MODEL_SETTING_ITEM_ID.thinking },
    { key: 'settings.model.custom', label: '自定义模型', itemId: MODEL_SETTING_ITEM_ID.custom }
]

export const MODEL_SETTINGS_NODE: SettingsCatalogNode = {
    key: MODEL_SETTINGS_KEY,
    label: '模型配置',
    isFile: true
}

export const PROMPT_SETTINGS_NODE: SettingsCatalogNode = {
    key: PROMPT_SETTINGS_KEY,
    label: 'Prompt 模板',
    isFile: true
}

export const LOGS_SETTINGS_NODE: SettingsCatalogNode = {
    key: LOGS_SETTINGS_KEY,
    label: '系统日志',
    isFile: true
}

export const THEME_SETTINGS_NODE: SettingsCatalogNode = {
    key: THEME_SETTINGS_KEY,
    label: '外观',
    isFile: true
}

export function themeSettingsSearchNodes(): SettingsSearchNode[] {
    const items: SettingsSearchNode[] = [
        {
            key: 'settings.appearance.theme',
            label: '主题',
            target: THEME_SETTINGS_KEY,
            itemId: MODEL_SETTING_ITEM_ID.theme
        }
    ]
    return [
        {
            key: THEME_SETTINGS_KEY,
            label: '外观',
            children: items
        }
    ]
}

export function promptSettingsSearchNodes(): SettingsSearchNode[] {
    const items: SettingsSearchNode[] = [
        {
            key: 'settings.prompt.template',
            label: '动态请求 Prompt 模板与占位符',
            target: PROMPT_SETTINGS_KEY,
            itemId: MODEL_SETTING_ITEM_ID.promptTemplate
        }
    ]
    return [
        {
            key: PROMPT_SETTINGS_KEY,
            label: 'Prompt 模板',
            children: items
        }
    ]
}

export function logsSettingsSearchNodes(): SettingsSearchNode[] {
    const items: SettingsSearchNode[] = [
        {
            key: 'settings.logs.manager',
            label: '操作日志 / 服务运行日志 / AI 执行日志',
            target: LOGS_SETTINGS_KEY,
            itemId: MODEL_SETTING_ITEM_ID.logs
        }
    ]
    return [
        {
            key: LOGS_SETTINGS_KEY,
            label: '系统日志',
            children: items
        }
    ]
}

export function modelSettingsSearchNodes(): SettingsSearchNode[] {
    return [
        {
            key: MODEL_SETTINGS_KEY,
            label: '模型配置',
            children: SEARCH_ITEMS.map(item => ({
                key: item.key,
                label: item.label,
                target: MODEL_SETTINGS_KEY,
                itemId: item.itemId
            }))
        }
    ]
}
