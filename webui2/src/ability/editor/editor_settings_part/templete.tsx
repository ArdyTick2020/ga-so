/**--------------------------------------------
 * @author lyf
 * @since 2026-11-22
 * @description 编辑器设置渲染：自动保存、字号、Tab 宽度与自动换行
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

import type { ReactNode } from 'react'
import { InputNumber, Switch } from 'antd'
import { useAutoRef } from '@/workbench/useAutoRef'
import {
    EDITOR_FONT_SIZE_RANGE,
    EDITOR_TAB_SIZE_RANGE,
    readSettings,
    updateEditorSettings
} from '@/store'
import { EDITOR_SETTING_ITEM_ID } from './declare'
import type { EditorSettingRowProps } from './declare'
import './style.css'

/**
 * 设置项行：左侧名称与说明，右侧控件
 * @param props 行标题、说明、DOM 标识与控件
 * @returns 行节点
 */
function SettingRow({ itemId, label, description, control }: EditorSettingRowProps & { control: ReactNode }) {
    return (
        <div className="editor-settings__row" data-setting-id={itemId} tabIndex={-1}>
            <div className="editor-settings__text">
                <span className="editor-settings__name">{label}</span>
                <span className="editor-settings__desc">{description}</span>
            </div>
            <div className="editor-settings__control">{control}</div>
        </div>
    )
}

/**
 * 编辑器设置内容页：读写全局设置存储，改动立即持久化
 * @returns 设置内容节点
 */
export function EditorSettingsTemplete() {
    /// 渲染期读取设置：任何一处改动都会让本页与编辑器同步刷新
    const { autoSave, fontSize, tabSize, wordWrap } = useAutoRef(() => readSettings().editor)

    return (
        <div className="editor-settings">
            <h3 className="editor-settings__title">编辑器</h3>

            <SettingRow
                itemId={EDITOR_SETTING_ITEM_ID.autoSave}
                label="修改后自动保存"
                description="停止输入后自动写入本地存储；关闭后使用 Ctrl+S 保存"
                control={(
                    <Switch
                        checked={autoSave}
                        onChange={checked => updateEditorSettings({ autoSave: checked })}
                    />
                )}
            />

            <SettingRow
                itemId={EDITOR_SETTING_ITEM_ID.fontSize}
                label="字号"
                description="编辑器正文字号，单位 px"
                control={(
                    <InputNumber
                        min={EDITOR_FONT_SIZE_RANGE.min}
                        max={EDITOR_FONT_SIZE_RANGE.max}
                        step={1}
                        value={fontSize}
                        addonAfter="px"
                        onChange={value => {
                            if (value === null) return
                            updateEditorSettings({ fontSize: value })
                        }}
                    />
                )}
            />

            <SettingRow
                itemId={EDITOR_SETTING_ITEM_ID.tabSize}
                label="Tab 宽度"
                description="缩进与 Tab 键使用的空格数"
                control={(
                    <InputNumber
                        min={EDITOR_TAB_SIZE_RANGE.min}
                        max={EDITOR_TAB_SIZE_RANGE.max}
                        step={1}
                        value={tabSize}
                        onChange={value => {
                            if (value === null) return
                            updateEditorSettings({ tabSize: value })
                        }}
                    />
                )}
            />

            <SettingRow
                itemId={EDITOR_SETTING_ITEM_ID.wordWrap}
                label="自动换行"
                description="超长行折行显示；关闭时保持单行，由横向滚动查看"
                control={(
                    <Switch
                        checked={wordWrap}
                        onChange={checked => updateEditorSettings({ wordWrap: checked })}
                    />
                )}
            />
        </div>
    )
}
