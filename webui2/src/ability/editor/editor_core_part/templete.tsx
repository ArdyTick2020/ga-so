/**--------------------------------------------
 * @author lyf
 * @since 2026-11-22
 * @description 编辑器渲染：CodeMirror 6 + LSP 补全 + 内联 diff + 顶部二次确认 + 框选右键菜单
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

import { useEffect, useRef, useState } from 'react'
import { message } from 'antd'
import { acceptCompletion, autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap } from '@codemirror/autocomplete'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { Compartment, EditorState } from '@codemirror/state'
import {
    EditorView,
    crosshairCursor,
    drawSelection,
    dropCursor,
    highlightActiveLine,
    highlightActiveLineGutter,
    highlightSpecialChars,
    keymap,
    lineNumbers,
    placeholder,
    rectangularSelection,
    tooltips
} from '@codemirror/view'
import { bracketMatching, HighlightStyle, indentOnInput, syntaxHighlighting } from '@codemirror/language'
import { highlightSelectionMatches, searchKeymap } from '@codemirror/search'
import { tags as t } from '@lezer/highlight'
import { useAutoRef } from '@/workbench/useAutoRef'
import { readTheme } from '@/ability/core/theme'
import { showContextMenu } from '@/components/context-menu'
import type { ContextMenuItem } from '@/components/context-menu'
import { readSettings } from '@/store'
import { emitSelectionToChat } from '../shared/bus'
import { diffStat } from '../shared/diff'
import { canFormat, formatText } from '../shared/format'
import { createLspSource } from './lsp'
import { diffMarkEffect, inlineDiffExtension, setDiffMark } from './diff-decorations'
import { openDiffTab } from './diff-tab'
import type { CodeEditorProps } from './declare'
import {
    appearanceExtension,
    applyStagedEdit,
    consumePendingReveal,
    discardStagedEdit,
    languageFor,
    lineRevealExtension,
    readDraft,
    readStagedEdit,
    readStagedEdits,
    registerEditorView,
    saveDraft,
    unregisterEditorView,
    writeDraft
} from './logic'
import './style.css'

/// 语法高亮：配色对齐 IntelliJ IDEA，色值由 style.css 中的变量按明暗主题给出
const IDEA_HIGHLIGHT = HighlightStyle.define([
    { tag: [t.keyword, t.controlKeyword, t.moduleKeyword, t.operatorKeyword, t.definitionKeyword], color: 'var(--idea-keyword)' },
    { tag: [t.string, t.character, t.regexp, t.attributeValue], color: 'var(--idea-string)' },
    { tag: [t.number, t.integer, t.float], color: 'var(--idea-number)' },
    { tag: [t.bool, t.null, t.atom], color: 'var(--idea-keyword)' },
    { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: 'var(--idea-comment)', fontStyle: 'italic' },
    { tag: t.escape, color: 'var(--idea-escape)' },
    { tag: [t.function(t.variableName), t.function(t.propertyName)], color: 'var(--idea-function)' },
    { tag: [t.typeName, t.className, t.namespace], color: 'var(--idea-type)' },
    { tag: t.tagName, color: 'var(--idea-tag)' },
    { tag: t.attributeName, color: 'var(--idea-attribute)' },
    { tag: t.propertyName, color: 'var(--idea-property)' },
    { tag: [t.annotation, t.meta], color: 'var(--idea-annotation)' },
    { tag: [t.link, t.url], color: 'var(--idea-link)', textDecoration: 'underline' },
    { tag: t.operator, color: 'var(--idea-operator)' },
    { tag: [t.heading, t.strong], color: 'var(--idea-type)', fontWeight: 'bold' },
    { tag: t.emphasis, fontStyle: 'italic' },
    { tag: t.invalid, color: 'var(--wb-color-error)' }
])

/**
 * 编辑器主题工厂：同步暗黑标记，使 tooltip / selection 等内部默认样式正确切换
 * @param dark 是否暗黑模式
 */
function buildEditorTheme(dark: boolean) {
    return EditorView.theme({
        '&': { height: '100%', backgroundColor: 'transparent', color: 'var(--wb-text-color)' },
        '&.cm-focused': { outline: 'none' },
        '.cm-scroller': { fontFamily: "'JetBrains Mono', 'Cascadia Code', Consolas, 'Liberation Mono', monospace", lineHeight: '1.65' },
        '.cm-gutters': { backgroundColor: 'transparent', color: 'var(--wb-text-color-secondary)', borderRight: 'none' },
        '.cm-activeLine': { backgroundColor: 'var(--wb-hover-bg)' },
        '.cm-activeLineGutter': { backgroundColor: 'transparent' },
        '.cm-content': { caretColor: 'var(--wb-color-focus)' },
        '.cm-cursor': { borderLeftColor: 'var(--wb-color-focus)' },
        '.cm-selectionBackground': { backgroundColor: 'color-mix(in srgb, var(--wb-color-focus) 22%, transparent)' },
        '&.cm-focused .cm-selectionBackground': { backgroundColor: 'color-mix(in srgb, var(--wb-color-focus) 28%, transparent)' },
        '.cm-placeholder': { color: 'var(--wb-text-color-secondary)' },
        // 行号槽：固定窄列，露出 diff 的 +/- 而不让正文左右跳动
        '.cm-diff-gutter': { width: 'calc(12px * var(--wb-scale))', minWidth: 'calc(12px * var(--wb-scale))' }
    }, { dark })
}

/**
 * 把选中文本写进剪贴板
 * @param text 文本
 */
async function copyText(text: string): Promise<void> {
    try {
        await navigator.clipboard.writeText(text)
        message.success('已复制')
    } catch {
        message.warning('浏览器拦截了剪贴板访问，请用 Ctrl+C')
    }
}

/**
 * 打开框选右键菜单：复制 / 剪切 / 粘贴 / 全选 / 格式化 / 添加到对话
 * @param event 原生事件
 * @param view 编辑器视图
 * @param docKey 文档 key
 */
function openSelectionMenu(event: MouseEvent, view: EditorView, docKey: string): void {
    event.preventDefault()
    const selection = view.state.selection.main
    const hasSelection = !selection.empty
    const text = view.state.sliceDoc(selection.from, selection.to)
    const ext = docKey.slice(docKey.lastIndexOf('.') + 1)
    const startLine = view.state.doc.lineAt(selection.from).number
    let endLine = view.state.doc.lineAt(selection.to).number
    // 整行选中到下一行第 0 列时，不把下一空行算进结束行号
    if (hasSelection && selection.to > selection.from) {
        const endLineInfo = view.state.doc.lineAt(selection.to)
        if (endLineInfo.from === selection.to && endLine > startLine) {
            endLine -= 1
        }
    }
    const headLine = view.state.doc.lineAt(selection.head).number

    const items: ContextMenuItem[] = [
        {
            key: 'copy',
            label: hasSelection ? '复制' : '复制当前行',
            icon: 'Copy',
            shortcut: 'Ctrl+C',
            onSelect: () => {
                const value = hasSelection ? text : view.state.doc.lineAt(selection.head).text
                void copyText(value)
            }
        },
        {
            key: 'cut',
            label: '剪切',
            icon: 'Scissors',
            shortcut: 'Ctrl+X',
            disabled: !hasSelection,
            onSelect: () => {
                void copyText(text)
                view.dispatch({ changes: { from: selection.from, to: selection.to }, selection: { anchor: selection.from } })
            }
        },
        {
            key: 'paste',
            label: '粘贴',
            icon: 'ClipboardPaste',
            shortcut: 'Ctrl+V',
            onSelect: () => {
                void (async () => {
                    try {
                        const clip = await navigator.clipboard.readText()
                        if (clip) view.dispatch(view.state.replaceSelection(clip))
                    } catch {
                        message.warning('浏览器拦截了剪贴板访问，请用 Ctrl+V')
                    }
                })()
            }
        },
        { key: 'divider-1', divider: true },
        {
            key: 'select-all',
            label: '全选',
            icon: 'Maximize',
            shortcut: 'Ctrl+A',
            onSelect: () => view.dispatch({ selection: { anchor: 0, head: view.state.doc.length } })
        },
        {
            key: 'format',
            label: hasSelection ? '格式化选中' : '格式化全文',
            icon: 'Code2',
            disabled: !canFormat(ext),
            onSelect: () => {
                const from = hasSelection ? selection.from : 0
                const to = hasSelection ? selection.to : view.state.doc.length
                void (async () => {
                    try {
                        const formatted = await formatText(view.state.sliceDoc(from, to), ext, hasSelection)
                        view.dispatch({ changes: { from, to, insert: formatted } })
                        message.success('已格式化')
                    } catch (error) {
                        message.error(error instanceof Error ? error.message : '格式化失败')
                    }
                })()
            }
        },
        { key: 'divider-2', divider: true },
        {
            key: 'add-to-chat',
            label: hasSelection ? `添加到对话（${startLine}-${endLine} 行）` : '添加当前行到对话',
            icon: 'MessageSquarePlus',
            onSelect: () => {
                const code = hasSelection ? text : view.state.doc.lineAt(selection.head).text
                emitSelectionToChat({
                    path: docKey,
                    name: docKey.split('/').pop() || docKey,
                    from: hasSelection ? startLine : headLine,
                    to: hasSelection ? endLine : headLine,
                    code
                })
            }
        }
    ]

    showContextMenu(event, items, docKey.split('/').pop() || docKey)
}

/**
 * CodeMirror 编辑器：挂载时创建实例，卸载时销毁
 * 外观设置与主题通过 Compartment 热替换，不重建视图
 * @param props 文档标识与文件扩展名
 * @returns 编辑器宿主节点
 */
export function CodeEditor({ docKey, ext }: CodeEditorProps) {
    const hostRef = useRef<HTMLDivElement>(null)
    const viewRef = useRef<EditorView | null>(null)
    const appearanceRef = useRef(new Compartment())
    const themeCompartmentRef = useRef(new Compartment())
    const [applying, setApplying] = useState(false)

    /// 渲染期读取外观设置与明暗主题
    const { fontSize, tabSize, wordWrap } = useAutoRef(() => readSettings().editor)
    const themeMode = useAutoRef(() => readTheme())

    /// 当前文档的 AI 待确认改动：用于内联 diff 高亮与多文件逐个确认
    const staged = useAutoRef(() => readStagedEdit(docKey))
    const stagedCount = useAutoRef(() => readStagedEdits().length)

    useEffect(() => {
        const host = hostRef.current
        if (!host) return

        const appearance = appearanceRef.current
        const themeComp = themeCompartmentRef.current
        const settings = readSettings().editor
        const isDark = readTheme() === 'dark'
        const view = new EditorView({
            parent: host,
            state: EditorState.create({
                doc: readDraft(docKey),
                extensions: [
                    lineNumbers(),
                    highlightActiveLineGutter(),
                    highlightSpecialChars(),
                    history(),
                    drawSelection(),
                    dropCursor(),
                    EditorState.allowMultipleSelections.of(true),
                    indentOnInput(),
                    bracketMatching(),
                    closeBrackets(),
                    // 浮层挂到 body 并 fixed 定位，防止被父级 overflow: hidden 裁切
                    tooltips({ parent: document.body, position: 'fixed' }),
                    autocompletion({
                        override: [createLspSource(docKey, ext)],
                        activateOnTyping: true,
                        activateOnTypingDelay: 40,
                        interactionDelay: 40,
                        maxRenderedOptions: 20
                    }),
                    rectangularSelection(),
                    crosshairCursor(),
                    highlightActiveLine(),
                    highlightSelectionMatches(),
                    languageFor(ext),
                    syntaxHighlighting(IDEA_HIGHLIGHT),
                    placeholder('开始输入…'),
                    themeComp.of(buildEditorTheme(isDark)),
                    inlineDiffExtension,
                    lineRevealExtension,
                    appearance.of(appearanceExtension(settings.fontSize, settings.tabSize, settings.wordWrap)),
                    keymap.of([
                        ...closeBracketsKeymap,
                        ...defaultKeymap,
                        ...searchKeymap,
                        ...historyKeymap,
                        ...completionKeymap,
                        // Tab 优先接受补全候选，无补全浮窗时再缩进
                        { key: 'Tab', run: acceptCompletion },
                        indentWithTab,
                        {
                            key: 'Mod-s',
                            preventDefault: true,
                            run: target => {
                                void saveDraft(docKey, target.state.doc.toString())
                                return true
                            }
                        }
                    ]),
                    EditorView.domEventHandlers({
                        contextmenu: (event, current) => {
                            openSelectionMenu(event, current, docKey)
                            return true
                        }
                    }),
                    EditorView.updateListener.of(update => {
                        if (update.docChanged) writeDraft(docKey, update.state.doc.toString())
                    })
                ]
            })
        })
        viewRef.current = view
        registerEditorView(docKey, view)

        // 初始若已有待确认改动，立即上色
        const initial = readStagedEdit(docKey)
        if (initial) view.dispatch({ effects: diffMarkEffect(initial.before, initial.after) })
        // 消费跨文件跳转定位请求
        consumePendingReveal(docKey, view)

        view.focus()

        return () => {
            viewRef.current = null
            unregisterEditorView(docKey, view)
            view.destroy()
        }
    }, [docKey, ext])

    /// 设置变化：只替换外观扩展，保留光标位置与撤销栈
    useEffect(() => {
        const view = viewRef.current
        if (!view) return
        view.dispatch({
            effects: appearanceRef.current.reconfigure(appearanceExtension(fontSize, tabSize, wordWrap))
        })
    }, [fontSize, tabSize, wordWrap])

    /// 明暗主题切换：同步更新 CodeMirror 暗黑标记
    useEffect(() => {
        const view = viewRef.current
        if (!view) return
        view.dispatch({
            effects: themeCompartmentRef.current.reconfigure(buildEditorTheme(themeMode === 'dark'))
        })
    }, [themeMode])

    /// 待确认改动变化：重算内联 diff；取消 / 应用后清除
    useEffect(() => {
        const view = viewRef.current
        if (!view) return
        if (!staged) {
            view.dispatch({ effects: setDiffMark.of(null) })
            return
        }
        view.dispatch({ effects: diffMarkEffect(staged.before, staged.after) })
    }, [staged?.before, staged?.after, Boolean(staged)])

    const singleStats = staged ? diffStat(staged.before, staged.after) : null

    const confirmCurrent = async (): Promise<void> => {
        if (!staged || applying) return
        setApplying(true)
        try {
            await applyStagedEdit(docKey)
        } finally {
            setApplying(false)
        }
    }

    return (
        <div className="editor-core-shell">
            {staged && stagedCount > 1 && singleStats ? (
                <div className="editor-core__stage">
                    <span className="editor-core__stage-label">
                        当前文件待确认（+{singleStats.added} / -{singleStats.removed}）
                    </span>
                    <span className="editor-core__stage-actions">
                        <button
                            type="button"
                            className="editor-core__stage-btn"
                            onClick={() => openDiffTab({
                                path: staged.path,
                                title: staged.title,
                                before: staged.before,
                                after: staged.after
                            })}
                        >
                            对比差异
                        </button>
                        <button
                            type="button"
                            className="editor-core__stage-btn"
                            onClick={() => discardStagedEdit(docKey)}
                            disabled={applying}
                        >
                            取消应用
                        </button>
                        <button
                            type="button"
                            className="editor-core__stage-btn editor-core__stage-btn--primary"
                            onClick={() => void confirmCurrent()}
                            disabled={applying}
                        >
                            {applying ? '应用中…' : '确认应用'}
                        </button>
                    </span>
                </div>
            ) : null}
            <div className="editor-core" ref={hostRef} />
        </div>
    )
}
