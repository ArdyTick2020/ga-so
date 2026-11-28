/**--------------------------------------------
 * @author lyf
 * @since 2026-11-22
 * @description 编辑器类型契约：草稿与编辑器视图属性
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

/// 草稿条目：文本与脏位
export interface EditorDraft {
    text: string
    dirty: boolean
}

/**
 * 编辑器视图属性
 * - {@link docKey} 文档标识，草稿按它存取
 * - {@link ext} 文件扩展名，用于选择语法高亮语言
 */
export interface CodeEditorProps {
    docKey: string
    ext?: string
}
