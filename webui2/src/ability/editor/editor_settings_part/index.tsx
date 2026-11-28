/**--------------------------------------------
 * @author lyf
 * @since 2026-11-22
 * @description 编辑器设置装配：把目录节点、内容页与搜索索引注册进设置弹窗
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

import { SettingsRegistry } from '@/ability/core/settings'
import { EDITOR_SETTINGS_KEY } from './declare'
import { EDITOR_SETTINGS_NODE, editorSettingsSearchNodes } from './logic'
import { EditorSettingsTemplete } from './templete'

/// 注册只做一次：模块被多处引用时不会重复追加目录 / 内容 / 搜索
let registered = false

/**
 * 注册编辑器设置：目录挂到根级，内容按选中 key 渲染
 */
export function registerEditorSettings(): void {
    if (registered) return
    registered = true

    SettingsRegistry.sections = [
        ...(SettingsRegistry.sections ?? []),
        { parent: '', node: EDITOR_SETTINGS_NODE }
    ]

    SettingsRegistry.content = [
        ...(SettingsRegistry.content ?? []),
        ({ selectedKey }) => (selectedKey === EDITOR_SETTINGS_KEY ? <EditorSettingsTemplete /> : null)
    ]

    SettingsRegistry.searchIndex = [
        ...(SettingsRegistry.searchIndex ?? []),
        editorSettingsSearchNodes
    ]
}

export { EDITOR_SETTINGS_KEY, EDITOR_SETTING_ITEM_ID } from './declare'
export { EDITOR_SETTINGS_NODE, editorSettingsSearchNodes } from './logic'
export { EditorSettingsTemplete } from './templete'
