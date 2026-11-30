/**--------------------------------------------
 * @author lyf
 * @since 2026-11-22
 * @description 全局设置存储：各能力包的设置项统一持久化到 localStorage，模块加载时即读取
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

import { onRef } from '@/utils'

/// 编辑器字号可选范围
export const EDITOR_FONT_SIZE_RANGE = { min: 10, max: 24 } as const

/// 编辑器 Tab 宽度可选范围
export const EDITOR_TAB_SIZE_RANGE = { min: 1, max: 8 } as const

/// 编辑器设置
export interface EditorSettings {
    /** 修改后自动保存（写入本地存储） */
    autoSave: boolean
    /** 正文字号，单位 px */
    fontSize: number
    /** Tab 宽度，空格数 */
    tabSize: number
    /** 自动换行 */
    wordWrap: boolean
}

/// 工作区设置
export interface WorkspaceSettings {
    /** 上次打开的工作区根目录 key，空串表示没有 */
    rootKey: string
}

/// 全部设置
export interface WorkbenchSettings {
    editor: EditorSettings
    workspace: WorkspaceSettings
}

/// 本地存储键：设置项全部放在这个键下
export const SETTINGS_STORAGE_KEY = 'ardy.workbench.settings'

/// 缺省设置：首次访问或存储不可用时使用
const DEFAULT_SETTINGS: WorkbenchSettings = {
    editor: {
        autoSave: true,
        fontSize: 14,
        tabSize: 4,
        wordWrap: false
    },
    workspace: {
        rootKey: ''
    }
}

/// 版本号只负责驱动订阅，设置本体不装箱
const state = onRef({
    version: 0 as number
})

/**
 * 深拷贝缺省设置，避免调用方改到常量
 * @returns 新的缺省设置对象
 */
function cloneDefaults(): WorkbenchSettings {
    return {
        editor: { ...DEFAULT_SETTINGS.editor },
        workspace: { ...DEFAULT_SETTINGS.workspace }
    }
}

/**
 * 判断是不是普通对象
 * @param value 待判断的值
 * @returns 是否为对象
 */
function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null
}

/**
 * 数值字段取整并夹到范围内
 * @param value 原始值
 * @param fallback 类型不符时的回退值
 * @param range 可选范围
 * @returns 可用的数值
 */
function normalizeNumber(value: unknown, fallback: number, range: { min: number; max: number }): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
    return Math.min(range.max, Math.max(range.min, Math.round(value)))
}

/**
 * 规范化本地数据：缺字段回退默认值，类型不符也回退
 * @param raw 解析后的本地数据
 * @returns 结构完整的设置
 */
function normalize(raw: unknown): WorkbenchSettings {
    const defaults = cloneDefaults()
    if (!isRecord(raw)) return defaults

    const editor = isRecord(raw.editor) ? raw.editor : {}
    const workspace = isRecord(raw.workspace) ? raw.workspace : {}

    return {
        editor: {
            autoSave: typeof editor.autoSave === 'boolean' ? editor.autoSave : defaults.editor.autoSave,
            fontSize: normalizeNumber(editor.fontSize, defaults.editor.fontSize, EDITOR_FONT_SIZE_RANGE),
            tabSize: normalizeNumber(editor.tabSize, defaults.editor.tabSize, EDITOR_TAB_SIZE_RANGE),
            wordWrap: typeof editor.wordWrap === 'boolean' ? editor.wordWrap : defaults.editor.wordWrap
        },
        workspace: {
            rootKey: typeof workspace.rootKey === 'string' ? workspace.rootKey : defaults.workspace.rootKey
        }
    }
}

/**
 * 从本地存储读取设置
 * @returns 规范化后的设置，读取失败用缺省值
 */
function loadSettings(): WorkbenchSettings {
    try {
        const raw = window.localStorage.getItem(SETTINGS_STORAGE_KEY)
        if (!raw) return cloneDefaults()
        return normalize(JSON.parse(raw))
    } catch {
        return cloneDefaults()
    }
}

/// 当前设置：模块加载时即读取，页面刷新后仍是最新一次保存的值
let current: WorkbenchSettings = loadSettings()

/**
 * 把当前设置写回本地存储
 */
function persistSettings(): void {
    try {
        window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(current))
    } catch {
        // 隐私模式或配额不足时忽略，内存里的设置仍然生效
    }
}

/**
 * 读取全部设置：渲染期读取即建立订阅
 * @returns 当前设置
 */
export function readSettings(): WorkbenchSettings {
    Number(state.version)
    return current
}

/**
 * 更新编辑器设置：数值字段夹到可选范围内，并立即持久化
 * @param patch 需要改动的字段
 */
export function updateEditorSettings(patch: Partial<EditorSettings>): void {
    current = {
        ...current,
        editor: {
            ...current.editor,
            ...patch,
            fontSize: normalizeNumber(
                patch.fontSize ?? current.editor.fontSize,
                current.editor.fontSize,
                EDITOR_FONT_SIZE_RANGE
            ),
            tabSize: normalizeNumber(
                patch.tabSize ?? current.editor.tabSize,
                current.editor.tabSize,
                EDITOR_TAB_SIZE_RANGE
            )
        }
    }
    persistSettings()
    state.version = Number(state.version) + 1
}

/**
 * 读取上次打开的工作区根目录 key
 * @returns 根目录 key，没有为空串
 */
export function readWorkspaceRootKey(): string {
    Number(state.version)
    return current.workspace.rootKey
}

/**
 * 记录上次打开的工作区根目录 key
 * @param rootKey 目录节点 key
 */
export function writeWorkspaceRootKey(rootKey: string): void {
    if (current.workspace.rootKey === rootKey) return
    current = { ...current, workspace: { ...current.workspace, rootKey } }
    persistSettings()
    state.version = Number(state.version) + 1
}
