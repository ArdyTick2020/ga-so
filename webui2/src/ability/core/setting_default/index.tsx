/**--------------------------------------------
 * @author lyf
 * @since 2026-11-22
 * @description 公共设置-模型配置装配：把目录节点、内容页与搜索索引注册进设置弹窗
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

import { SettingsRegistry } from '@/ability/core/settings'
import { MODEL_SETTINGS_KEY, THEME_SETTINGS_KEY } from './declare'
import {
    MODEL_SETTINGS_NODE,
    THEME_SETTINGS_NODE,
    modelSettingsSearchNodes,
    themeSettingsSearchNodes
} from './logic'
import { ModelSettingsTemplete, ThemeSettingsTemplete } from './templete'

/// 注册只做一次：模块被多处引用时不会重复追加目录 / 内容 / 搜索
let registered = false

/**
 * 注册模型配置：目录挂到根级，内容按选中 key 渲染
 */
export function registerModelSettings(): void {
    if (registered) return
    registered = true

    SettingsRegistry.sections = [
        ...(SettingsRegistry.sections ?? []),
        { parent: '', node: MODEL_SETTINGS_NODE },
        { parent: '', node: THEME_SETTINGS_NODE }
    ]

    SettingsRegistry.content = [
        ...(SettingsRegistry.content ?? []),
        ({ selectedKey }) => {
            if (selectedKey === MODEL_SETTINGS_KEY) return <ModelSettingsTemplete />
            if (selectedKey === THEME_SETTINGS_KEY) return <ThemeSettingsTemplete />
            return null
        }
    ]

    SettingsRegistry.searchIndex = [
        ...(SettingsRegistry.searchIndex ?? []),
        modelSettingsSearchNodes,
        themeSettingsSearchNodes
    ]
}

/// 公共设置随模块加载即注册，不依赖编辑器挂载
registerModelSettings()

export { MODEL_SETTINGS_KEY, MODEL_SETTING_ITEM_ID } from './declare'
export { MODEL_SETTINGS_NODE, modelSettingsSearchNodes } from './logic'
export { ModelSettingsTemplete } from './templete'
