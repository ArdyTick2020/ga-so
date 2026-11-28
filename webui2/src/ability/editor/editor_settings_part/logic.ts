/**--------------------------------------------
 * @author lyf
 * @since 2026-11-22
 * @description 编辑器设置逻辑：目录节点与搜索索引
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

import type { SettingsCatalogNode, SettingsSearchNode } from '@/ability/core/settings'
import { EDITOR_SETTINGS_KEY, EDITOR_SETTING_ITEM_ID } from './declare'

/// 设置目录里的「编辑器」节点：挂到根级，本身即内容页
export const EDITOR_SETTINGS_NODE: SettingsCatalogNode = {
    key: EDITOR_SETTINGS_KEY,
    label: '编辑器',
    isFile: true
}

/// 搜索索引里的一项：key 唯一，target 指向内容页，itemId 定位到具体行
interface EditorSearchItem {
    key: string
    label: string
    itemId: string
}

/// 可搜索的设置项：顺序即搜索结果的顺序
const SEARCH_ITEMS: EditorSearchItem[] = [
    { key: 'settings.editor.autoSave', label: '修改后自动保存', itemId: EDITOR_SETTING_ITEM_ID.autoSave },
    { key: 'settings.editor.fontSize', label: '字号', itemId: EDITOR_SETTING_ITEM_ID.fontSize },
    { key: 'settings.editor.tabSize', label: 'Tab 宽度', itemId: EDITOR_SETTING_ITEM_ID.tabSize },
    { key: 'settings.editor.wordWrap', label: '自动换行', itemId: EDITOR_SETTING_ITEM_ID.wordWrap }
]

/**
 * 组装搜索节点：父节点只提供路径，子节点带 target 才会出现在下拉里
 * @returns 一棵可铺平的搜索树
 */
export function editorSettingsSearchNodes(): SettingsSearchNode[] {
    return [
        {
            key: EDITOR_SETTINGS_KEY,
            label: '编辑器',
            children: SEARCH_ITEMS.map(item => ({
                key: item.key,
                label: item.label,
                target: EDITOR_SETTINGS_KEY,
                itemId: item.itemId
            }))
        }
    ]
}
