/**--------------------------------------------
 * @author lyf
 * @since 2026-11-22
 * @description 编辑器设置类型契约：目录节点 key、设置项 DOM 标识与面板视图属性
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

/// 设置目录里「编辑器」节点的 key
export const EDITOR_SETTINGS_KEY = 'settings.editor'

/// 设置项的 DOM 标识：搜索命中后滚动并聚焦到对应行
export const EDITOR_SETTING_ITEM_ID = {
    autoSave: 'editor-auto-save',
    fontSize: 'editor-font-size',
    tabSize: 'editor-tab-size',
    wordWrap: 'editor-word-wrap'
} as const

/// 设置项行的公共属性：统一由模板层透传
export interface EditorSettingRowProps {
    /// 行的 DOM 标识，供搜索结果定位
    itemId: string
    /// 设置项名称
    label: string
    /// 设置项说明
    description: string
}
