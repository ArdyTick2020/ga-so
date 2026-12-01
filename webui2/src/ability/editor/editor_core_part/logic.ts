/**--------------------------------------------
 * @author lyf
 * @since 2026-11-22
 * @description 编辑器草稿状态：内存草稿、请求读写、外盘热同步、行范围高亮跳转与外观扩展
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

import { javascript } from '@codemirror/lang-javascript'
import { json } from '@codemirror/lang-json'
import { css } from '@codemirror/lang-css'
import { html } from '@codemirror/lang-html'
import { EditorSelection, EditorState, RangeSetBuilder, StateEffect, StateField } from '@codemirror/state'
import type { Extension } from '@codemirror/state'
import { Decoration, EditorView } from '@codemirror/view'
import type { DecorationSet } from '@codemirror/view'
import { indentUnit } from '@codemirror/language'
import { onRef } from '@/utils'
import { ContentRegistry } from '@/workbench/content'
import { readSettings } from '@/store'
import { extractDiffHunks } from '../shared/diff'
import { onWorkspaceChanged, readFileContent, writeFileContent } from '../request'
import type { EditorDraft } from './declare'

/// 未保存草稿：页签切走再切回来内容不丢
const drafts = new Map<string, EditorDraft>()

/// 本地存储前缀：后端不可用时兜底，避免刷新丢失未保存内容
const SAVED_PREFIX = 'ardy.workbench.draft:'

/// 自动保存的防抖时长（毫秒）
const AUTO_SAVE_DELAY = 500

/// 自动保存定时器：按文档 key 分开，切换文件时互不影响
const saveTimers = new Map<string, number>()

/// 取消暂存回滚原文时屏蔽一次 autoSave，避免触发 PUT 与删除新建文件竞态
const suppressAutoSave = new Set<string>()

/// 正在写盘的文档：避免自己触发的 WS 变更事件反过来刷新视图光标
const selfSavingKeys = new Set<string>()

/// 已挂载的编辑器视图：只有激活文档会挂载，应用 AI 改动时若视图在则直接替换
const views = new Map<string, EditorView>()

/// 当前激活文档的元信息：AI 面板据此带上文件上下文
let activeDoc: { key: string; name: string; ext: string } | null = null

/// 待执行的行范围跳转：视图尚未挂载时先缓存，挂载后立即滚动并高亮
const pendingReveals = new Map<string, { startLine: number; endLine: number }>()
const revealTimers = new Map<string, number>()

/// 行范围跳转高亮效果与状态字段
export const setLineRevealEffect = StateEffect.define<{ fromLine: number; toLine: number } | null>()

const jumpLineMark = Decoration.line({ attributes: { class: 'cm-jump-highlight' } })

export const lineRevealExtension: Extension = StateField.define<DecorationSet>({
    create() {
        return Decoration.none
    },
    update(value, tr) {
        if (tr.docChanged) value = Decoration.none
        else value = value.map(tr.changes)
        for (const effect of tr.effects) {
            if (!effect.is(setLineRevealEffect)) continue
            if (!effect.value) return Decoration.none
            const builder = new RangeSetBuilder<Decoration>()
            const fromLine = Math.max(1, Math.min(tr.state.doc.lines, effect.value.fromLine))
            const toLine = Math.max(fromLine, Math.min(tr.state.doc.lines, effect.value.toLine))
            for (let ln = fromLine; ln <= toLine; ln += 1) {
                const lineInfo = tr.state.doc.line(ln)
                builder.add(lineInfo.from, lineInfo.from, jumpLineMark)
            }
            return builder.finish()
        }
        return value
    },
    provide: field => EditorView.decorations.from(field)
})

let diskSyncWired = false

/**
 * 初始化外部磁盘变更监听：未脏且无待确认暂存的已打开文件自动同步磁盘最新内容
 */
export function initEditorWatchSync(): void {
    if (diskSyncWired) return
    diskSyncWired = true
    onWorkspaceChanged(event => {
        for (const fileKey of event.files) {
            if (selfSavingKeys.has(fileKey)) continue
            if (stagedEdits.has(fileKey)) continue
            const draft = drafts.get(fileKey)
            if (!draft || draft.dirty) continue
            void (async () => {
                try {
                    const fresh = await readFileContent(fileKey)
                    if (stagedEdits.has(fileKey)) return
                    const cur = drafts.get(fileKey)
                    if (!cur || cur.dirty || cur.text === fresh.content) return
                    cur.text = fresh.content
                    const view = views.get(fileKey)
                    if (view && view.state.doc.toString() !== fresh.content) {
                        suppressAutoSave.add(fileKey)
                        try {
                            view.dispatch({
                                changes: { from: 0, to: view.state.doc.length, insert: fresh.content }
                            })
                            cur.dirty = false
                            ContentRegistry.update?.(fileKey, { dirty: false })
                        } finally {
                            clearSaveTimer(fileKey)
                            suppressAutoSave.delete(fileKey)
                        }
                    }
                } catch {
                    // 文件被外盘删除或正在写入时跳过
                }
            })()
        }
    })
}

/**
 * 读取已保存文本：本地存储里没有返回 null
 * @param docKey 文档标识
 * @returns 已保存文本或 null
 */
function readSaved(docKey: string): string | null {
    try {
        return window.localStorage.getItem(SAVED_PREFIX + docKey)
    } catch {
        return null
    }
}

/**
 * 把文本写入本地存储：配额不足等异常直接忽略
 * @param docKey 文档标识
 * @param text 文本
 */
function writeSaved(docKey: string, text: string): void {
    try {
        window.localStorage.setItem(SAVED_PREFIX + docKey, text)
    } catch {
        // 隐私模式或配额不足时只保留内存草稿
    }
}

/**
 * 清掉本地兜底文本：服务端读写成功后不再需要
 * @param docKey 文档标识
 */
function clearSaved(docKey: string): void {
    try {
        window.localStorage.removeItem(SAVED_PREFIX + docKey)
    } catch {
        // 隐私模式下忽略
    }
}

/**
 * 取消待执行的自动保存
 * @param docKey 文档标识
 */
function clearSaveTimer(docKey: string): void {
    const timer = saveTimers.get(docKey)
    if (timer === undefined) return
    window.clearTimeout(timer)
    saveTimers.delete(docKey)
}

/**
 * 读取草稿文本：内存草稿 → 本地兜底文本，依次兜底
 * @param docKey 文档标识
 * @returns 草稿文本，取不到为空串
 */
export function readDraft(docKey: string): string {
    const draft = drafts.get(docKey)
    if (draft) return draft.text
    return readSaved(docKey) ?? ''
}

/**
 * 载入文件内容：内存已有草稿时直接复用，否则向后端读取
 * 读取失败时回退到本地兜底文本，避免白屏
 * @param docKey 文档标识
 */
export async function loadDraft(docKey: string): Promise<void> {
    if (drafts.has(docKey)) return
    try {
        const file = await readFileContent(docKey)
        drafts.set(docKey, { text: file.content, dirty: false })
        clearSaved(docKey)
    } catch (cause) {
        const saved = readSaved(docKey)
        drafts.set(docKey, { text: saved ?? '', dirty: saved !== null })
        console.error('读取文件失败', cause)
    }
}

/**
 * 保存草稿：写入后端并清掉页签脏点；失败时保留脏点与本地兜底
 * @param docKey 文档标识
 * @param text 文本，缺省取内存草稿
 */
export async function saveDraft(docKey: string, text?: string): Promise<void> {
    const draft = drafts.get(docKey)
    const value = text ?? draft?.text
    if (value === undefined) return

    clearSaveTimer(docKey)
    selfSavingKeys.add(docKey)
    try {
        await writeFileContent(docKey, value)
        clearSaved(docKey)
        if (!draft) return
        draft.text = value
        if (!draft.dirty) return
        draft.dirty = false
        ContentRegistry.update?.(docKey, { dirty: false })
    } catch (cause) {
        writeSaved(docKey, value)
        if (draft) {
            draft.text = value
            draft.dirty = true
        }
        console.error('保存文件失败', cause)
    } finally {
        window.setTimeout(() => selfSavingKeys.delete(docKey), 400)
    }
}

/**
 * 写入草稿：首次改动时把页签标脏，并按「自动保存」开关安排保存
 * @param docKey 文档标识
 * @param text 最新文本
 */
export function writeDraft(docKey: string, text: string): void {
    const draft = drafts.get(docKey)
    if (!draft) {
        drafts.set(docKey, { text, dirty: true })
        ContentRegistry.update?.(docKey, { dirty: true })
    } else {
        draft.text = text
        if (!draft.dirty) {
            draft.dirty = true
            ContentRegistry.update?.(docKey, { dirty: true })
        }
    }

    clearSaveTimer(docKey)
    // AI 待确认改动未落定或正在回滚时不自动保存，避免「取消」失效或与删文件竞态
    if (stagedEdits.has(docKey) || suppressAutoSave.has(docKey)) return
    if (!readSettings().editor.autoSave) return
    const timer = window.setTimeout(() => {
        saveTimers.delete(docKey)
        void saveDraft(docKey)
    }, AUTO_SAVE_DELAY)
    saveTimers.set(docKey, timer)
}

/**
 * 丢弃草稿：关闭页签时回收；自动保存开启时先把未保存内容写回后端
 * @param docKey 文档标识
 */
export function dropDraft(docKey: string): void {
    clearSaveTimer(docKey)
    const draft = drafts.get(docKey)
    // 有待确认改动或正在回滚时不自动保存，避免把未确认文本写进文件
    const onDiscard = stagedDiscard.get(docKey)
    if (!stagedEdits.has(docKey) && !suppressAutoSave.has(docKey) && draft?.dirty && readSettings().editor.autoSave) {
        void saveDraft(docKey)
    }
    drafts.delete(docKey)
    // 页签关闭后不再保留该文档的待确认改动，并通知面板标记为已放弃
    if (forgetStagedEdit(docKey)) {
        bumpStaged()
        onDiscard?.()
    }
}

/**
 * 记录当前激活文档：切换页签时由装配层调用，AI 面板据此取文件上下文
 * @param doc 文档元信息，null 表示当前没有激活文档
 */
export function setActiveDocument(doc: { key: string; name: string; ext: string } | null): void {
    activeDoc = doc
}

/**
 * 当前激活文档 key
 * @returns 文档 key，没有激活文档为空串
 */
export function activeDocKey(): string {
    return activeDoc?.key ?? ''
}

/**
 * 读取激活文档的完整上下文
 * @returns 文件 key / 名称 / 扩展名与当前草稿文本，无激活文档时为 null
 */
export function readActiveDocument(): { key: string; name: string; ext: string; text: string } | null {
    if (!activeDoc) return null
    return { ...activeDoc, text: readDraft(activeDoc.key) }
}

/**
 * 登记编辑器视图：挂载时写入，供应用改动与行跳转时操作
 * @param docKey 文档标识
 * @param view 编辑器视图
 */
export function registerEditorView(docKey: string, view: EditorView): void {
    views.set(docKey, view)
}

/**
 * 注销编辑器视图：仅当登记的仍是同一个实例时移除，避免误删新视图
 * @param docKey 文档标识
 * @param view 卸载的编辑器视图
 */
export function unregisterEditorView(docKey: string, view: EditorView): void {
    if (views.get(docKey) === view) views.delete(docKey)
}

/**
 * 在已挂载的编辑器视图上执行行范围跳转与高亮闪烁
 */
function applyRevealOnView(docKey: string, view: EditorView, startLine: number, endLine: number): void {
    const totalLines = view.state.doc.lines
    const fromLine = Math.max(1, Math.min(totalLines, startLine))
    const toLine = Math.max(fromLine, Math.min(totalLines, endLine))
    const fromInfo = view.state.doc.line(fromLine)
    const toInfo = view.state.doc.line(toLine)
    const selection = fromLine === toLine
        ? EditorSelection.single(fromInfo.from)
        : EditorSelection.single(fromInfo.from, toInfo.to)

    view.dispatch({
        selection,
        effects: [
            EditorView.scrollIntoView(fromInfo.from, { y: 'center' }),
            setLineRevealEffect.of({ fromLine, toLine })
        ]
    })
    view.focus()

    const prevTimer = revealTimers.get(docKey)
    if (prevTimer !== undefined) window.clearTimeout(prevTimer)
    const timer = window.setTimeout(() => {
        revealTimers.delete(docKey)
        const currentView = views.get(docKey)
        if (currentView) currentView.dispatch({ effects: setLineRevealEffect.of(null) })
    }, 2600)
    revealTimers.set(docKey, timer)
}

/**
 * 跳转到指定文档的目标行或行范围：视图已挂载则立即滚动高亮，否则写入挂起队列待挂载时执行
 */
export function revealEditorLines(docKey: string, startLine?: number, endLine?: number): void {
    if (!startLine || startLine < 1) return
    const targetEnd = endLine && endLine >= startLine ? endLine : startLine
    const view = views.get(docKey)
    if (view) {
        pendingReveals.delete(docKey)
        applyRevealOnView(docKey, view, startLine, targetEnd)
        return
    }
    pendingReveals.set(docKey, { startLine, endLine: targetEnd })
}

/**
 * 编辑器视图挂载后消费挂起的行范围跳转
 */
export function consumePendingReveal(docKey: string, view: EditorView): void {
    const req = pendingReveals.get(docKey)
    if (!req) return
    pendingReveals.delete(docKey)
    window.requestAnimationFrame(() => {
        if (views.get(docKey) === view) {
            applyRevealOnView(docKey, view, req.startLine, req.endLine)
        }
    })
}

/**
 * 读取某个已打开文档的当前选区（用于替换局部代码）
 */
export function readEditorSelection(docKey: string): { from: number; to: number; empty: boolean } | null {
    const view = views.get(docKey)
    if (!view) return null
    const sel = view.state.selection.main
    return { from: sel.from, to: sel.to, empty: sel.empty }
}

/**
 * 应用整段文本：视图已挂载时全文替换（保留撤销栈），否则只写草稿，待下次激活时载入
 * 替换会触发 updateListener，脏位与自动保存沿用编辑器既有行为
 * @param docKey 文档标识
 * @param text 新文本
 */
export function applyEditorText(docKey: string, text: string): void {
    const view = views.get(docKey)
    if (view) {
        view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } })
        return
    }
    writeDraft(docKey, text)
}

/**
 * 关闭编辑器页签：交由内容区统一回收，会触发页签的 onClose（清理草稿与待确认改动）
 * @param docKey 文档标识
 */
export function closeEditorFile(docKey: string): void {
    ContentRegistry.close?.(docKey)
    ContentRegistry.close?.(`diff:${docKey}`)
}

/**
 * 按路径前缀关闭所有受影响的编辑器与 diff 页签（目录删除 / 重命名时使用）
 * @param prefixPath 目录或文件 key
 */
export function closeEditorFilesByPrefix(prefixPath: string): void {
    const keys = new Set<string>([
        prefixPath,
        ...drafts.keys(),
        ...stagedEdits.keys()
    ])
    for (const key of keys) {
        if (key === prefixPath || key.startsWith(`${prefixPath}/`)) {
            closeEditorFile(key)
        }
    }
}

/**
 * 将 AI 回复中的代码片段应用到当前激活的编辑器页签并进入二次确认态：
 * 若当前编辑器有选区则替换选区，否则替换全文，并在编辑器顶部显示「确认应用 / 取消应用」
 * @param code 要应用的代码文本
 * @returns 是否成功暂存
 */
export function stageCodeToActiveEditor(code: string): boolean {
    if (!activeDoc) return false
    const key = activeDoc.key
    const title = activeDoc.name
    const view = views.get(key)
    const currentText = view ? view.state.doc.toString() : readDraft(key)
    let after = code
    if (view) {
        const sel = view.state.selection.main
        if (!sel.empty) {
            after = currentText.slice(0, sel.from) + code + currentText.slice(sel.to)
        }
    }
    const existing = stagedEdits.get(key)
    stageEditorText({
        path: key,
        title,
        before: existing?.before ?? currentText,
        after
    })
    ContentRegistry.activate?.(key)
    return true
}

/**
 * 编辑器外观扩展：字号、缩进宽度与自动换行，可整体热替换
 * @param fontSize 正文字号（px）
 * @param tabSize Tab 宽度（空格数）
 * @param wordWrap 是否自动换行
 * @returns 外观相关的扩展
 */
export function appearanceExtension(fontSize: number, tabSize: number, wordWrap: boolean): Extension {
    return [
        EditorState.tabSize.of(tabSize),
        indentUnit.of(' '.repeat(tabSize)),
        EditorView.theme({
            '&': { fontSize: `${fontSize}px` }
        }),
        wordWrap ? EditorView.lineWrapping : []
    ]
}

/// AI 待确认改动：写入编辑器但不落盘，顶部浮条提供应用 / 取消
export interface StagedEdit {
    path: string
    title: string
    before: string
    after: string
    wasDirty?: boolean
}

/// 暂存改动所需的入参
export interface StagedEditInput {
    path: string
    title: string
    after: string
    /** 改动前全文；缺省回落到当前草稿（AI 全量改写必须显式传入，避免把空草稿当成基线） */
    before?: string
    onApply?: () => void
    onDiscard?: () => void
}

/// 待确认改动按文件存放：不同文件可以同时等待确认
const stagedEdits = new Map<string, StagedEdit>()

/// 确认与取消的回调：由 AI 面板注册，用于回写消息状态
const stagedApply = new Map<string, () => void>()
const stagedDiscard = new Map<string, () => void>()

/// 待确认改动的版本号：驱动编辑器顶部浮条刷新
const stagedState = onRef({
    version: 0 as number
})

/// 跨文件 / 跨变更块导航游标
export interface StagedChangePoint {
    path: string
    title: string
    hunkIndex: number
    oldStart: number
    newStart: number
    newEnd: number
    header: string
}

const changeNavState = onRef({
    activeIndex: 0 as number,
    activePath: '' as string,
    activeHunkIndex: 0 as number,
    focusNonce: 0 as number
})

let stagedNavigator: {
    openDiff?: (edit: StagedEdit) => void
    openFile?: (path: string, startLine: number, endLine: number) => Promise<boolean | void> | void
} = {}

/**
 * 注册改动导航回调（由 editor_core_part/index.tsx 在装配时注入）
 */
export function registerStagedNavigator(handlers: {
    openDiff?: (edit: StagedEdit) => void
    openFile?: (path: string, startLine: number, endLine: number) => Promise<boolean | void> | void
}): void {
    stagedNavigator = handlers
}

/**
 * 通知待确认改动已变化
 */
function bumpStaged(): void {
    stagedState.version = Number(stagedState.version) + 1
    if (!stagedEdits.size) {
        changeNavState.activeIndex = 0
        changeNavState.activePath = ''
        changeNavState.activeHunkIndex = 0
        changeNavState.focusNonce = 0
    }
}

/**
 * 枚举全部待确认改动中的变更块（跨文件按修改顺序拼接）
 */
export function listStagedChangePoints(): StagedChangePoint[] {
    Number(stagedState.version)
    const points: StagedChangePoint[] = []
    for (const edit of stagedEdits.values()) {
        const hunks = extractDiffHunks(edit.before, edit.after, 3)
        if (hunks.length > 0) {
            for (const hunk of hunks) {
                points.push({
                    path: edit.path,
                    title: edit.title,
                    hunkIndex: hunk.index,
                    oldStart: hunk.oldStart,
                    newStart: hunk.newStart,
                    newEnd: Math.max(hunk.newStart, hunk.newStart + Math.max(0, hunk.newLines - 1)),
                    header: hunk.header
                })
            }
        } else if (edit.before !== edit.after) {
            points.push({
                path: edit.path,
                title: edit.title,
                hunkIndex: 0,
                oldStart: 1,
                newStart: 1,
                newEnd: 1,
                header: '@@ -1,1 +1,1 @@'
            })
        }
    }
    return points
}

/**
 * 读取当前变更导航状态（带响应订阅）
 */
export function readStagedNavState(): {
    activeIndex: number
    activePath: string
    activeHunkIndex: number
    focusNonce: number
    total: number
    current: StagedChangePoint | null
} {
    const points = listStagedChangePoints()
    const total = points.length
    const focusNonce = Number(changeNavState.focusNonce)
    const rawIndex = Number(changeNavState.activeIndex)
    const activeIndex = total > 0 ? Math.max(0, Math.min(total - 1, rawIndex)) : 0
    return {
        activeIndex,
        activePath: String(changeNavState.activePath),
        activeHunkIndex: Number(changeNavState.activeHunkIndex),
        focusNonce,
        total,
        current: total > 0 ? points[activeIndex] : null
    }
}

/**
 * 跳转到指定索引的变更块；若当前正在浏览 Diff 页签或指定 diff 模式，则在 Diff 中切换定位
 */
export function jumpToStagedChange(index: number, mode: 'auto' | 'diff' | 'editor' = 'auto'): void {
    const points = listStagedChangePoints()
    if (!points.length) return
    const targetIdx = ((index % points.length) + points.length) % points.length
    const point = points[targetIdx]
    const edit = stagedEdits.get(point.path)
    if (!edit) return

    changeNavState.activeIndex = targetIdx
    changeNavState.activePath = point.path
    changeNavState.activeHunkIndex = point.hunkIndex
    changeNavState.focusNonce = Number(changeNavState.focusNonce) + 1

    const currentActiveKey = ContentRegistry.activeKey?.() ?? ''
    const useDiff = mode === 'diff' || (mode === 'auto' && currentActiveKey.startsWith('diff:'))
    if (useDiff && stagedNavigator.openDiff) {
        stagedNavigator.openDiff(edit)
        return
    }
    if (stagedNavigator.openFile) {
        void stagedNavigator.openFile(point.path, point.newStart, point.newEnd)
    } else {
        revealEditorLines(point.path, point.newStart, point.newEnd)
    }
}

/**
 * 上一处 / 下一处变更块跳转（支持跨文件循环定位）
 */
export function navigateStagedChange(delta: number, mode: 'auto' | 'diff' | 'editor' = 'auto'): void {
    const points = listStagedChangePoints()
    if (!points.length) return
    const hasFocused = Number(changeNavState.focusNonce) > 0
    const cur = Number(changeNavState.activeIndex)
    const nextIdx = hasFocused ? cur + delta : delta >= 0 ? 0 : points.length - 1
    jumpToStagedChange(nextIdx, mode)
}

/**
 * 当用户点击某个文件胶囊查看 Diff 时，把游标同步到该文件的第一处变更
 */
export function focusStagedFileChange(path: string): void {
    const points = listStagedChangePoints()
    const idx = points.findIndex(pt => pt.path === path)
    if (idx < 0) return
    changeNavState.activeIndex = idx
    changeNavState.activePath = points[idx].path
    changeNavState.activeHunkIndex = points[idx].hunkIndex
    changeNavState.focusNonce = Number(changeNavState.focusNonce) + 1
}

/**
 * 读取待确认改动：渲染期读取即建立订阅
 * @param path 文档 key
 * @returns 待确认改动，无则为 null
 */
export function readStagedEdit(path: string): StagedEdit | null {
    Number(stagedState.version)
    return stagedEdits.get(path) ?? null
}

/**
 * 读取全部待确认改动：按暂存顺序返回，供顶部确认条与 AI 面板汇总
 * @returns 待确认改动列表
 */
export function readStagedEdits(): StagedEdit[] {
    Number(stagedState.version)
    return [...stagedEdits.values()]
}

/**
 * 当前是否有待确认改动
 * @returns 是否有
 */
export function hasStagedEdits(): boolean {
    Number(stagedState.version)
    return stagedEdits.size > 0
}

/**
 * 一次应用全部待确认改动：逐个落盘，失败的文件保留待确认
 * @returns 成功应用的数量
 */
export async function applyAllStagedEdits(): Promise<number> {
    const paths = [...stagedEdits.keys()]
    let applied = 0
    for (const path of paths) {
        if (!stagedEdits.has(path)) continue
        try {
            await applyStagedEdit(path)
            applied += 1
        } catch {
            // 单个失败不影响其余文件
        }
    }
    return applied
}

/**
 * 一次取消全部待确认改动：恢复基线文本，按后进先出避免同文件多次覆盖
 * @returns 取消的数量
 */
export function discardAllStagedEdits(): number {
    const paths = [...stagedEdits.keys()].reverse()
    let discarded = 0
    for (const path of paths) {
        if (!stagedEdits.has(path)) continue
        discardStagedEdit(path)
        discarded += 1
    }
    return discarded
}

/**
 * 暂存 AI 改动：直接把新文本写入编辑器缓冲区，等待用户确认
 * 暂存期间该文档暂停自动保存
 * @param input 目标文件、标题、新文本与确认回调
 */
export function stageEditorText(input: StagedEditInput): void {
    const previous = stagedEdits.get(input.path)
    const wasDirty = previous ? !!previous.wasDirty : Boolean(drafts.get(input.path)?.dirty)
    stagedEdits.set(input.path, {
        path: input.path,
        title: input.title,
        // 同一文件再次改动时保留最初的基线，取消可回到本轮 AI 之前
        before: previous?.before ?? input.before ?? readDraft(input.path),
        after: input.after,
        wasDirty
    })
    if (input.onApply) stagedApply.set(input.path, input.onApply)
    if (input.onDiscard) stagedDiscard.set(input.path, input.onDiscard)
    applyEditorText(input.path, input.after)
    bumpStaged()
}

/**
 * 应用待确认改动：落盘后清理暂存并通知面板
 * @param path 文档 key
 */
export async function applyStagedEdit(path: string): Promise<void> {
    if (!stagedEdits.has(path)) return
    // 落盘当前草稿而非快照：暂存后用户可能又手改过，应用应以编辑器里的最新内容为准
    await saveDraft(path)
    stagedEdits.delete(path)
    const done = stagedApply.get(path)
    stagedApply.delete(path)
    stagedDiscard.delete(path)
    ContentRegistry.close?.(`diff:${path}`)
    bumpStaged()
    done?.()
}

/**
 * 取消待确认改动：恢复暂存前的文本并通知面板，同时禁止触发竞态自动保存
 * @param path 文档 key
 */
export function discardStagedEdit(path: string): void {
    const edit = stagedEdits.get(path)
    if (!edit) return
    stagedEdits.delete(path)
    const done = stagedDiscard.get(path)
    stagedApply.delete(path)
    stagedDiscard.delete(path)

    suppressAutoSave.add(path)
    clearSaveTimer(path)
    try {
        applyEditorText(path, edit.before)
        if (!edit.wasDirty) {
            const draft = drafts.get(path)
            if (draft) {
                draft.text = edit.before
                draft.dirty = false
            }
            ContentRegistry.update?.(path, { dirty: false })
        }
    } finally {
        clearSaveTimer(path)
        suppressAutoSave.delete(path)
    }

    ContentRegistry.close?.(`diff:${path}`)
    bumpStaged()
    done?.()
}

/**
 * 丢弃某文档的待确认记录（关闭页签时用，不触发回调）
 * @param path 文档 key
 * @returns 是否有记录被清理
 */
function forgetStagedEdit(path: string): boolean {
    if (!stagedEdits.delete(path)) return false
    stagedApply.delete(path)
    stagedDiscard.delete(path)
    return true
}

/**
 * 按文件扩展名取语法解析器
 * @param ext 文件扩展名（不带点）
 * @returns CodeMirror 语言扩展，未知类型返回空数组（无高亮）
 */
export function languageFor(ext?: string): Extension {
    switch ((ext ?? '').toLowerCase()) {
        case 'ts':
            return javascript({ typescript: true })
        case 'tsx':
            return javascript({ typescript: true, jsx: true })
        case 'jsx':
            return javascript({ jsx: true })
        case 'js':
        case 'mjs':
        case 'cjs':
            return javascript()
        case 'json':
            return json()
        case 'css':
            return css()
        case 'html':
            return html()
        default:
            return []
    }
}
