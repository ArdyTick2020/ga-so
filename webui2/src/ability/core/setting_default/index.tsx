/**--------------------------------------------
 * @author lyf
 * @since 2026-11-22
 * @description 公共设置装配：注册模型配置、Prompt 模板、系统日志与外观节点到设置弹窗
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

import { SettingsRegistry } from '@/ability/core/settings'
import {
    LOGS_SETTINGS_KEY,
    MODEL_SETTINGS_KEY,
    PROMPT_SETTINGS_KEY,
    THEME_SETTINGS_KEY
} from './declare'
import {
    LOGS_SETTINGS_NODE,
    MODEL_SETTINGS_NODE,
    PROMPT_SETTINGS_NODE,
    THEME_SETTINGS_NODE,
    logsSettingsSearchNodes,
    modelSettingsSearchNodes,
    promptSettingsSearchNodes,
    themeSettingsSearchNodes
} from './logic'
import {
    LogsSettingsTemplete,
    ModelSettingsTemplete,
    PromptSettingsTemplete,
    ThemeSettingsTemplete
} from './templete'

/// 注册只做一次：模块被多处引用时不会重复追加目录 / 内容 / 搜索
let registered = false

/**
 * 注册公共设置节点：目录挂到根级，内容按选中 key 渲染
 */
export function registerModelSettings(): void {
    if (registered) return
    registered = true

    SettingsRegistry.sections = [
        ...(SettingsRegistry.sections ?? []),
        { parent: '', node: MODEL_SETTINGS_NODE },
        { parent: '', node: PROMPT_SETTINGS_NODE },
        { parent: '', node: LOGS_SETTINGS_NODE },
        { parent: '', node: THEME_SETTINGS_NODE }
    ]

    SettingsRegistry.content = [
        ...(SettingsRegistry.content ?? []),
        ({ selectedKey }) => {
            if (selectedKey === MODEL_SETTINGS_KEY) return <ModelSettingsTemplete />
            if (selectedKey === PROMPT_SETTINGS_KEY) return <PromptSettingsTemplete />
            if (selectedKey === LOGS_SETTINGS_KEY) return <LogsSettingsTemplete />
            if (selectedKey === THEME_SETTINGS_KEY) return <ThemeSettingsTemplete />
            return null
        }
    ]

    SettingsRegistry.searchIndex = [
        ...(SettingsRegistry.searchIndex ?? []),
        modelSettingsSearchNodes,
        promptSettingsSearchNodes,
        logsSettingsSearchNodes,
        themeSettingsSearchNodes
    ]
}

/// 公共设置随模块加载即注册，不依赖编辑器挂载
registerModelSettings()

export {
    LOGS_SETTINGS_KEY,
    MODEL_SETTINGS_KEY,
    MODEL_SETTING_ITEM_ID,
    PROMPT_SETTINGS_KEY,
    THEME_SETTINGS_KEY
} from './declare'
export {
    LOGS_SETTINGS_NODE,
    MODEL_SETTINGS_NODE,
    PROMPT_SETTINGS_NODE,
    THEME_SETTINGS_NODE,
    logsSettingsSearchNodes,
    modelSettingsSearchNodes,
    promptSettingsSearchNodes,
    themeSettingsSearchNodes
} from './logic'
export {
    LogsSettingsTemplete,
    ModelSettingsTemplete,
    PromptSettingsTemplete,
    ThemeSettingsTemplete
} from './templete'
