/**--------------------------------------------
 * @author lyf
 * @since 2026-11-22
 * @description 公共设置-模型配置逻辑：模型状态缓存、切换与自定义模型增删改
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

import { onRef } from '@/utils'
import { del, get, post, put } from '@/ability/core/request'
import type { SettingsCatalogNode, SettingsSearchNode } from '@/ability/core/settings'
import {
    MODEL_SETTINGS_KEY,
    MODEL_SETTING_ITEM_ID,
    THEME_SETTINGS_KEY,
    THINKING_LEVEL_OPTIONS
} from './declare'
import type {
    CustomModelEntry,
    ModelConfigSnapshot,
    ModelOption,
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

/// /api/agent/state 中用到的字段：其余字段由 AI 面板消费
interface AgentStateResponse {
    modelId?: string
    thinkingLevel?: string
    availableModels?: ModelOption[]
    customModels?: CustomModelEntry[]
    demo?: boolean
}

/// 通知所有读取过模型配置的组件重新渲染
function bump(): void {
    state.version = Number(state.version) + 1
}

/**
 * 归一化思考等级：后端出现未知值时回落到 off
 * @param value 原始等级
 * @returns 合法等级
 */
function normalizeLevel(value: string | undefined): ThinkingLevel {
    const hit = THINKING_LEVEL_OPTIONS.find(option => option.value === value)
    return hit ? hit.value : 'off'
}

/**
 * 读取模型配置：渲染期读取即建立订阅
 * @returns 配置快照，未加载到为 null
 */
export function readModelConfig(): ModelConfigSnapshot | null {
    Number(state.version)
    return config
}

/**
 * 读取是否正在加载
 * @returns 是否加载中
 */
export function isModelConfigLoading(): boolean {
    Number(state.version)
    return Number(state.loading) === 1
}

/**
 * 读取最近一次错误
 * @returns 错误信息，正常时为空串
 */
export function readModelConfigError(): string {
    Number(state.version)
    return String(state.error)
}

/**
 * 拉取模型配置：状态接口同时带出可选模型、自定义模型与当前选择
 */
export async function refreshModelConfig(): Promise<void> {
    // onRef 会把原始值装箱，判断前先拆箱，否则恒真
    if (Number(state.loading) === 1) return
    state.loading = true
    bump()
    try {
        const raw = await get<AgentStateResponse>('/agent/state')
        config = {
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
 * 切换当前模型
 * @param modelId 目标模型 id
 */
export async function selectModel(modelId: string): Promise<void> {
    await post('/agent/model', { modelId })
    await refreshModelConfig()
}

/**
 * 切换思考等级
 * @param level 目标等级
 */
export async function selectThinkingLevel(level: ThinkingLevel): Promise<void> {
    await post('/agent/model', { thinkingLevel: level })
    await refreshModelConfig()
}

/**
 * 新增自定义模型
 * @param entry 模型配置
 */
export async function createCustomModel(entry: CustomModelEntry): Promise<void> {
    await post('/agent/models/custom', entry)
    await refreshModelConfig()
}

/**
 * 更新自定义模型
 * @param originalId 被修改条目的原 id
 * @param entry 新的模型配置
 */
export async function updateCustomModel(originalId: string, entry: CustomModelEntry): Promise<void> {
    await put('/agent/models/custom', { originalId, model: entry })
    await refreshModelConfig()
}

/**
 * 删除自定义模型
 * @param id 模型 id
 */
export async function deleteCustomModel(id: string): Promise<void> {
    await del('/agent/models/custom', { params: { id } })
    await refreshModelConfig()
}

/// 搜索索引里的一项：key 唯一，target 指向内容页，itemId 定位到具体行
interface ModelSearchItem {
    key: string
    label: string
    itemId: string
}

/// 可搜索的设置项：顺序即搜索结果的顺序
const SEARCH_ITEMS: ModelSearchItem[] = [
    { key: 'settings.model.default', label: '默认模型', itemId: MODEL_SETTING_ITEM_ID.model },
    { key: 'settings.model.thinking', label: '思考等级', itemId: MODEL_SETTING_ITEM_ID.thinking },
    { key: 'settings.model.custom', label: '自定义模型', itemId: MODEL_SETTING_ITEM_ID.custom }
]

/// 设置目录里的「模型配置」节点：挂到根级，本身即内容页
export const MODEL_SETTINGS_NODE: SettingsCatalogNode = {
    key: MODEL_SETTINGS_KEY,
    label: '模型配置',
    isFile: true
}

/// 设置目录里的「外观」节点：主题切换
export const THEME_SETTINGS_NODE: SettingsCatalogNode = {
    key: THEME_SETTINGS_KEY,
    label: '外观',
    isFile: true
}

/**
 * 外观的搜索节点
 * @returns 可铺平的搜索树
 */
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

/**
 * 组装搜索节点：父节点只提供路径，子节点带 target 才会出现在下拉里
 * @returns 一棵可铺平的搜索树
 */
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
