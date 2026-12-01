/**--------------------------------------------
 * @author lyf
 * @since 2026-11-22
 * @description AI 侧栏模板：富文本文件跳转、彩色 Diff/高亮代码块、智能应用、消息删除/重生成与历史恢复
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { AutoComplete, message, Modal, Select, Tooltip } from 'antd'
import { useAutoRef } from '@/workbench/useAutoRef'
import { Lucide } from '@/components/lucide'
import { RichMessageBody } from './code-render'
import type { FileLocationRef, ParsedCodeBlock } from './code-render'
import {
    applyAllChanges,
    applyChange,
    applyCodeBlockToTarget,
    attachImages,
    connectAgent,
    continueTask,
    deleteAiMessage,
    discardAllChanges,
    discardChange,
    dismissCheckpoint,
    dismissError,
    ensureState,
    focusMessage,
    listTargetFileCandidates,
    openAiFileLocation,
    openCardDiff,
    readAiChat,
    refreshTargetFileCandidates,
    regenerateEdited,
    regenerateMessage,
    removeImage,
    removeReference,
    removeSelection,
    resolveConfirm,
    sendMessage,
    setAiMode,
    setModel,
    setSearchQuery,
    stopRun,
    toggleSearch
} from './logic'
import type { AiCard, AiMessage, AiSelectionRef } from './declare'
import './style.css'

/// 思考等级可选项：与 pi-agent 的 thinkingLevel 对齐
const LEVELS: Array<{ value: string; label: string }> = [
    { value: 'off', label: '关闭思考' },
    { value: 'minimal', label: '极简' },
    { value: 'low', label: '低' },
    { value: 'medium', label: '中' },
    { value: 'high', label: '高' },
    { value: 'xhigh', label: '极高' },
    { value: 'max', label: '最大' }
]

/// 工具对应的图标
const TOOL_ICONS: Record<string, string> = {
    read: 'FileText',
    ls: 'FolderTree',
    grep: 'Search',
    write: 'FilePlus',
    edit: 'Pencil',
    bash: 'Terminal'
}

/// 工具的中文动作名
const TOOL_LABELS: Record<string, string> = {
    read: '读取',
    ls: '列目录',
    grep: '搜索',
    write: '写入',
    edit: '编辑',
    bash: '执行命令'
}

/// 卡片状态对应的文案
const CARD_STATUS: Record<AiCard['status'], string> = {
    staged: '待确认',
    pending: '待应用',
    applied: '已应用',
    discarded: '已取消',
    reverted: '未应用'
}

/**
 * 格式化时间：只显示时分
 * @param ts 时间戳
 * @returns HH:mm
 */
function formatTime(ts: number): string {
    const date = new Date(ts)
    return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

/**
 * 格式化工具耗时
 * @param durationMs 耗时毫秒
 * @returns 展示文本
 */
function formatDuration(durationMs?: number): string {
    if (!durationMs) return ''
    return durationMs >= 1000 ? `${(durationMs / 1000).toFixed(1)}s` : `${durationMs}ms`
}

/**
 * 工具轨迹：一行一个工具，展示动作、目标与耗时
 * @param props 工具列表
 * @returns 轨迹节点
 */
function ToolTrace({ tools }: { tools: NonNullable<AiMessage['tools']> }) {
    if (!tools.length) return null
    return (
        <div className="ai-tools">
            {tools.map(tool => (
                <div key={tool.id} className={`ai-tool ai-tool--${tool.status}`}>
                    <Lucide icon={TOOL_ICONS[tool.name] ?? 'Wrench'} size="0.9em" />
                    <span className="ai-tool__name">{TOOL_LABELS[tool.name] ?? tool.name}</span>
                    {tool.summary ? <span className="ai-tool__summary" title={tool.summary}>{tool.summary}</span> : null}
                    <span className="ai-tool__tail">
                        {tool.status === 'running'
                            ? <Lucide icon="Loader2" size="0.85em" className="ai-spin" />
                            : tool.status === 'error'
                                ? <Lucide icon="X" size="0.85em" />
                                : <Lucide icon="Check" size="0.85em" />}
                        {formatDuration(tool.durationMs)}
                    </span>
                </div>
            ))}
        </div>
    )
}

/**
 * 改动卡片：文件行点击即打开 diff，行尾提供应用 / 确认应用 / 取消
 * @param props 消息标识与卡片
 * @returns 卡片节点
 */
function ChangeCards({ messageId, cards }: { messageId: string; cards: AiCard[] }) {
    if (!cards.length) return null
    return (
        <div className="ai-cards">
            {cards.map(card => {
                const isApplied = card.status === 'applied'
                const isStaged = card.status === 'staged'
                return (
                    <div key={card.path} className="ai-card">
                        <button
                            type="button"
                            className="ai-card__file"
                            title={card.path}
                            onClick={() => openCardDiff(messageId, card.path)}
                        >
                            <Lucide icon="FileDiff" size="0.95em" />
                            <span className="ai-card__name">{card.title}</span>
                            <span className="ai-card__stat ai-card__stat--add">+{card.added}</span>
                            <span className="ai-card__stat ai-card__stat--del">-{card.removed}</span>
                        </button>
                        <span className={`ai-card__status ai-card__status--${card.status}`}>{CARD_STATUS[card.status]}</span>
                        {isApplied ? null : (
                            <span className="ai-card__actions">
                                <button
                                    type="button"
                                    className="ai-card__btn"
                                    onClick={() => void applyChange(messageId, card.path)}
                                >
                                    {isStaged ? '确认应用' : '应用'}
                                </button>
                                {isStaged || card.status === 'pending' ? (
                                    <button
                                        type="button"
                                        className="ai-card__btn"
                                        onClick={() => discardChange(messageId, card.path)}
                                    >
                                        取消
                                    </button>
                                ) : null}
                            </span>
                        )}
                    </div>
                )
            })}
        </div>
    )
}

/**
 * 输入框上方的引用胶囊：文件、代码片段、图片统一成小胶囊，不把全文塞进输入框
 * @returns 胶囊行
 */
function RefChips() {
    const view = useAutoRef(readAiChat)
    if (!view.references.length && !view.selections.length && !view.images.length) return null
    return (
        <div className="ai-chips">
            {view.references.map(ref => (
                <span key={`f-${ref.path}`} className="ai-chip" title={ref.path}>
                    <Lucide icon={ref.kind === 'folder' ? 'Folder' : 'FileText'} size="0.85em" />
                    <span className="ai-chip__text">{ref.name}</span>
                    <button type="button" className="ai-chip__close" onClick={() => removeReference(ref.path)} aria-label="移除">
                        <Lucide icon="X" size="0.75em" />
                    </button>
                </span>
            ))}
            {view.selections.map((item: AiSelectionRef) => (
                <span key={item.id} className="ai-chip ai-chip--code" title={`${item.path}:${item.from}-${item.to}`}>
                    <Lucide icon="Code2" size="0.85em" />
                    <span className="ai-chip__text">{item.name}:{item.from}-{item.to}</span>
                    <button type="button" className="ai-chip__close" onClick={() => removeSelection(item.id)} aria-label="移除">
                        <Lucide icon="X" size="0.75em" />
                    </button>
                </span>
            ))}
            {view.images.map(image => (
                <span key={image.id} className="ai-chip ai-chip--image" title={image.name}>
                    <img className="ai-chip__thumb" src={image.url} alt={image.name} />
                    <span className="ai-chip__text">{image.name}</span>
                    <button type="button" className="ai-chip__close" onClick={() => removeImage(image.id)} aria-label="移除">
                        <Lucide icon="X" size="0.75em" />
                    </button>
                </span>
            ))}
        </div>
    )
}

/**
 * 上下文搜索：面板顶部浮层，命中后跳到对应消息
 * @returns 搜索节点
 */
function SearchPanel() {
    const view = useAutoRef(readAiChat)
    const inputRef = useRef<HTMLInputElement>(null)

    useEffect(() => {
        inputRef.current?.focus()
    }, [])

    return (
        <div className="ai-search">
            <div className="ai-search__bar">
                <Lucide icon="Search" size="0.9em" />
                <input
                    ref={inputRef}
                    className="ai-search__input"
                    value={view.searchQuery}
                    placeholder="搜索对话内容、工具与文件…"
                    onChange={event => setSearchQuery(event.target.value)}
                    onKeyDown={event => {
                        if (event.key === 'Escape') toggleSearch(false)
                        if (event.key === 'Enter' && view.searchHits[0]) focusMessage(view.searchHits[0].messageId)
                    }}
                />
                <button type="button" className="ai-search__close" onClick={() => toggleSearch(false)} aria-label="关闭搜索">
                    <Lucide icon="X" size="0.85em" />
                </button>
            </div>
            {view.searchQuery.trim() ? (
                <div className="ai-search__hits">
                    {view.searchHits.length ? view.searchHits.map(hit => (
                        <button
                            key={hit.id}
                            type="button"
                            className="ai-search__hit"
                            onClick={() => focusMessage(hit.messageId)}
                        >
                            <span className="ai-search__hit-field">{hit.field}</span>
                            <span className="ai-search__hit-text">{hit.snippet}</span>
                        </button>
                    )) : <div className="ai-search__empty">没有匹配的内容</div>}
                </div>
            ) : null}
        </div>
    )
}

/**
 * AI 对话面板：自包含渲染，支持实时流式、历史恢复、单条删除、重新生成、点击跳行、彩色高亮/Diff 与智能应用
 * @returns 面板节点
 */
export function AiChatPanel() {
    const view = useAutoRef(readAiChat)
    const [draft, setDraft] = useState('')
    const [dragging, setDragging] = useState(false)
    const listRef = useRef<HTMLDivElement>(null)
    const textareaRef = useRef<HTMLTextAreaElement>(null)
    const fileRef = useRef<HTMLInputElement>(null)
    const [editing, setEditing] = useState<{ id: string; text: string } | null>(null)
    const [targetPicker, setTargetPicker] = useState<{ block: ParsedCodeBlock; path: string } | null>(null)
    const [showScrollBottom, setShowScrollBottom] = useState(false)
    const stickToBottomRef = useRef(true)

    const fileOptions = useMemo(
        () => (targetPicker ? listTargetFileCandidates().map(value => ({ value })) : []),
        [targetPicker, view.messages]
    )

    const modelSelectOptions = useMemo(() => {
        const nameCounts = new Map<string, number>()
        for (const m of view.availableModels) {
            nameCounts.set(m.name, (nameCounts.get(m.name) ?? 0) + 1)
        }
        return view.availableModels.map(item => {
            const host = item.baseUrl ? item.baseUrl.replace(/^https?:\/\//, '').split('/')[0] : ''
            const dup = (nameCounts.get(item.name) ?? 0) > 1
            const suffix = [item.vision ? '识图' : '', dup && host ? host : ''].filter(Boolean).join(' · ')
            return {
                value: item.configId || item.id,
                label: suffix ? `${item.name} · ${suffix}` : item.name
            }
        })
    }, [view.availableModels])

    const scrollToBottom = useCallback(() => {
        const list = listRef.current
        if (!list) return
        list.scrollTop = list.scrollHeight
        stickToBottomRef.current = true
        setShowScrollBottom(false)
    }, [])

    /// 首次挂载：同步状态并自动恢复上次对话历史 + 连 SSE
    useEffect(() => {
        void ensureState()
        connectAgent()
    }, [])

    /// 挂载、历史水合、面板重新打开、流式增量或消息数量变化时自动吸底
    const lastMessage = view.messages[view.messages.length - 1]
    useLayoutEffect(() => {
        if (view.focusId) return
        if (!stickToBottomRef.current) return
        scrollToBottom()
        const raf = window.requestAnimationFrame(() => {
            if (stickToBottomRef.current) scrollToBottom()
        })
        return () => window.cancelAnimationFrame(raf)
    }, [
        scrollToBottom,
        view.hydratedNonce,
        view.focusId,
        view.messages.length,
        view.sending,
        lastMessage?.content,
        lastMessage?.thinking,
        lastMessage?.tools?.length,
        lastMessage?.cards?.length
    ])

    /// 面板尺寸变化（例如隐藏左侧边栏后重新打开、调整宽窄）时若本就在底部则继续锁定底部
    useEffect(() => {
        const list = listRef.current
        if (!list || typeof ResizeObserver === 'undefined') return
        const observer = new ResizeObserver(() => {
            if (list.clientHeight > 0 && stickToBottomRef.current && !view.focusId) {
                list.scrollTop = list.scrollHeight
            }
        })
        observer.observe(list)
        return () => observer.disconnect()
    }, [view.focusId])

    const handleListScroll = (): void => {
        const list = listRef.current
        if (!list || list.clientHeight <= 0) return
        const distance = list.scrollHeight - list.scrollTop - list.clientHeight
        const near = distance < 80
        stickToBottomRef.current = near
        setShowScrollBottom(!near && list.scrollHeight > list.clientHeight + 120)
    }

    /// 输入框自适应高度
    useEffect(() => {
        const area = textareaRef.current
        if (!area) return
        area.style.height = 'auto'
        area.style.height = `${Math.min(area.scrollHeight, 168)}px`
    }, [draft])

    /// 搜索跳转：滚到目标消息并闪烁高亮
    useEffect(() => {
        if (!view.focusId || !listRef.current) return
        const target = listRef.current.querySelector(`[data-message="${view.focusId}"]`)
        if (target) target.scrollIntoView({ block: 'center', behavior: 'smooth' })
    }, [view.focusNonce, view.focusId])

    const hasAttachments = view.references.length > 0 || view.selections.length > 0 || view.images.length > 0
    const canSend = (Boolean(draft.trim()) || hasAttachments) && !view.sending

    /**
     * 发送：支持带附件/图片空文本发送，发送后清空输入
     */
    const submit = async (): Promise<void> => {
        if (!canSend) return
        const text = draft.trim()
        setDraft('')
        stickToBottomRef.current = true
        await sendMessage(text)
    }

    /**
     * 编辑用户消息并重新发送
     * @param target 目标用户消息
     */
    const resendEdited = async (target: AiMessage): Promise<void> => {
        if (!editing || editing.id !== target.id) return
        const text = editing.text
        setEditing(null)
        await regenerateEdited(target.id, text)
    }

    /**
     * 点击对话中的文件或行号范围引用：打开文件并定位高亮
     */
    const handleOpenLocation = async (ref: FileLocationRef): Promise<void> => {
        const ok = await openAiFileLocation(ref.path, ref.startLine, ref.endLine)
        if (!ok) {
            message.warning(`工作区中未找到文件：${ref.path}`)
        }
    }

    /**
     * 点击代码块「应用」：优先智能局部补丁到目标文件；未指定路径时拉取完整工作区文件供选择；拦截危险整文件覆盖时二次确认
     */
    const handleApplyBlock = async (
        block: ParsedCodeBlock,
        explicitPath?: string,
        forceFullReplace = false
    ): Promise<void> => {
        const res = await applyCodeBlockToTarget(block, explicitPath, forceFullReplace)
        if (res.ok) {
            const modeLabel = res.mode === 'full' ? '预览修改' : '局部补丁预览'
            message.info(`已生成${modeLabel}，请在编辑器顶部点击「确认应用」或「取消应用」`)
            return
        }
        if (res.needsPicker) {
            void refreshTargetFileCandidates()
            setTargetPicker({ block, path: '' })
            return
        }
        if (res.canForceFull) {
            Modal.confirm({
                title: '未能定位局部修改位置',
                content: res.error || '当前代码块为局部片段，无法自动匹配到原文件位置。若继续强行整文件替换，原文件其余内容将被替换；你也可以取消后先在编辑器中框选目标区域再点「应用」。',
                okText: '确认整文件替换',
                okButtonProps: { danger: true },
                cancelText: '取消',
                onOk: () => void handleApplyBlock(block, explicitPath ?? res.path, true)
            })
            return
        }
        if (res.error) {
            message.error(res.error)
        }
    }

    /**
     * 点击模型下拉
     * @param value 模型 id
     */
    const changeModel = (value: string): void => {
        void setModel(value, undefined)
    }

    return (
        <div className="ai-panel">
            {view.searchOpen ? <SearchPanel /> : null}

            <div className="ai-panel__bar">
                <div className="ai-segment" role="tablist">
                    <button
                        type="button"
                        className={`ai-segment__item${view.mode === 'agent' ? ' ai-segment__item--active' : ''}`}
                        onClick={() => setAiMode('agent')}
                        title="可读取并修改工作区文件，改动需确认后应用"
                    >
                        Agent
                    </button>
                    <button
                        type="button"
                        className={`ai-segment__item${view.mode === 'chat' ? ' ai-segment__item--active' : ''}`}
                        onClick={() => setAiMode('chat')}
                        title="只讨论代码，不修改任何文件"
                    >
                        Chat
                    </button>
                </div>
                <Select
                    className="ai-model-select"
                    size="small"
                    value={view.modelConfigId || view.modelId || undefined}
                    placeholder={view.model || '默认模型'}
                    popupMatchSelectWidth={false}
                    options={modelSelectOptions}
                    onChange={changeModel}
                    title="切换模型"
                />
                <Select
                    className="ai-thinking-select"
                    size="small"
                    value={view.thinkingLevel}
                    popupMatchSelectWidth={false}
                    options={LEVELS}
                    onChange={value => void setModel(undefined, value)}
                    title="思考等级"
                />
            </div>

            {view.confirm ? (
                <div className="ai-notice ai-notice--confirm">
                    <Lucide icon="ShieldQuestion" size="0.9em" />
                    <span className="ai-notice__text">{view.confirm}</span>
                    <button type="button" className="ai-notice__btn" onClick={() => void resolveConfirm(false)}>拒绝</button>
                    <button type="button" className="ai-notice__btn ai-notice__btn--primary" onClick={() => void resolveConfirm(true)}>允许</button>
                </div>
            ) : null}

            {view.statusNotice ? (
                <div className="ai-notice ai-notice--info">
                    <Lucide icon="Loader2" size="0.9em" className="ai-spin" />
                    <span className="ai-notice__text" title={view.statusNotice}>{view.statusNotice}</span>
                </div>
            ) : null}

            {view.checkpoint && (view.checkpoint.status === 'interrupted' || view.checkpoint.status === 'loop_aborted') && !view.sending ? (
                <div className="ai-notice ai-notice--checkpoint">
                    <Lucide icon="History" size="0.9em" />
                    <span className="ai-notice__text" title={view.checkpoint.goal}>
                        上次任务已中断（已完成 {view.checkpoint.completedStepsCount} 步）：{view.checkpoint.goal}
                    </span>
                    <button type="button" className="ai-notice__btn ai-notice__btn--primary" onClick={() => void continueTask()}>
                        继续执行
                    </button>
                    <button type="button" className="ai-notice__btn" onClick={dismissCheckpoint}>
                        忽略
                    </button>
                </div>
            ) : null}

            {view.error ? (
                <div className="ai-notice ai-notice--error">
                    <Lucide icon="AlertCircle" size="0.9em" />
                    <span className="ai-notice__text" title={view.error}>{view.error}</span>
                    <button type="button" className="ai-notice__btn" onClick={dismissError}>知道了</button>
                </div>
            ) : null}

            <div className="ai-list" ref={listRef} onScroll={handleListScroll}>
                {view.messages.map((msg, msgIndex) => {
                    const focused = view.focusId === msg.id
                    const flashCls = focused && view.focusNonce
                        ? (view.focusNonce % 2 === 0 ? 'ai-msg--flash-a' : 'ai-msg--flash-b')
                        : ''
                    const isEditing = editing?.id === msg.id
                    const hasPriorUser = msg.role === 'assistant'
                        && view.messages.slice(0, msgIndex).some(prev => prev.role === 'user')
                    return (
                        <div
                            key={msg.id}
                            data-message={msg.id}
                            className={[
                                'ai-msg',
                                `ai-msg--${msg.role}`,
                                isEditing ? 'ai-msg--editing' : '',
                                focused ? 'ai-msg--focus' : '',
                                flashCls
                            ].filter(Boolean).join(' ')}
                        >
                            {msg.role === 'user' ? (
                                <div className={`ai-bubble${isEditing ? ' ai-bubble--editing' : ''}`}>
                                    {msg.refs?.length ? (
                                        <div className="ai-bubble__refs">
                                            {msg.refs.map(ref => (
                                                <button
                                                    key={ref.path}
                                                    type="button"
                                                    className="ai-bubble__ref"
                                                    title={ref.path}
                                                    onClick={() => {
                                                        if (ref.kind === 'file') void openAiFileLocation(ref.path)
                                                    }}
                                                >
                                                    <Lucide icon={ref.kind === 'folder' ? 'Folder' : 'FileText'} size="0.8em" />
                                                    <span>{ref.name}</span>
                                                </button>
                                            ))}
                                        </div>
                                    ) : null}
                                    {msg.selections?.length ? (
                                        <div className="ai-bubble__refs">
                                            {msg.selections.map(item => (
                                                <button
                                                    key={item.id}
                                                    type="button"
                                                    className="ai-bubble__ref ai-bubble__ref--code"
                                                    title={`${item.path}:${item.from}-${item.to}`}
                                                    onClick={() => void openAiFileLocation(item.path, item.from, item.to)}
                                                >
                                                    <Lucide icon="Code2" size="0.8em" />
                                                    <span>{item.name}:{item.from}-{item.to}</span>
                                                </button>
                                            ))}
                                        </div>
                                    ) : null}
                                    {msg.images?.length ? (
                                        <div className="ai-bubble__images">
                                            {msg.images.map(image => (
                                                <img key={image.id} className="ai-bubble__image" src={image.url} alt={image.name} />
                                            ))}
                                        </div>
                                    ) : null}
                                    {editing?.id === msg.id ? (
                                        <div className="ai-bubble__edit">
                                            <textarea
                                                autoFocus
                                                className="ai-bubble__editor"
                                                value={editing.text}
                                                onChange={event => setEditing({ id: msg.id, text: event.target.value })}
                                            />
                                            <div className="ai-bubble__edit-actions">
                                                <button type="button" className="ai-card__btn" onClick={() => setEditing(null)}>取消</button>
                                                <button type="button" className="ai-card__btn ai-card__btn--primary" onClick={() => void resendEdited(msg)}>发送</button>
                                            </div>
                                        </div>
                                    ) : (
                                        <div className="ai-bubble__text">{msg.content}</div>
                                    )}
                                    <div className="ai-msg__meta">
                                        <span>{formatTime(msg.ts)}</span>
                                        {view.sending ? null : (
                                            <span className="ai-msg__ops">
                                                <button
                                                    type="button"
                                                    className="ai-msg__op"
                                                    title="编辑后重新发送"
                                                    onClick={() => setEditing({ id: msg.id, text: msg.content })}
                                                >
                                                    <Lucide icon="Pencil" size="0.85em" /> 编辑
                                                </button>
                                                <button
                                                    type="button"
                                                    className="ai-msg__op ai-msg__op--danger"
                                                    title="删除本轮消息"
                                                    onClick={() => void deleteAiMessage(msg.id)}
                                                >
                                                    <Lucide icon="Trash2" size="0.85em" /> 删除
                                                </button>
                                            </span>
                                        )}
                                    </div>
                                </div>
                            ) : (
                                <div className="ai-reply">
                                    <div className="ai-reply__head">
                                        <span className="ai-reply__avatar">
                                            <Lucide icon="Sparkles" size="0.9em" />
                                        </span>
                                        <span className="ai-reply__name">AI 助手</span>
                                        {msg.summary ? (
                                            <span className="ai-reply__summary">
                                                修改 {msg.summary.files} 个文件
                                                <span className="ai-card__stat ai-card__stat--add">+{msg.summary.added}</span>
                                                <span className="ai-card__stat ai-card__stat--del">-{msg.summary.removed}</span>
                                            </span>
                                        ) : null}
                                        <span className="ai-reply__time">{formatTime(msg.ts)}</span>
                                    </div>

                                    {msg.thinking ? (
                                        <details className="ai-thinking">
                                            <summary>思考过程</summary>
                                            <div className="ai-thinking__body">{msg.thinking}</div>
                                        </details>
                                    ) : null}

                                    <ToolTrace tools={msg.tools ?? []} />

                                    {msg.content ? (
                                        <RichMessageBody
                                            content={msg.content}
                                            onOpenLocation={ref => void handleOpenLocation(ref)}
                                            onApplyBlock={block => void handleApplyBlock(block)}
                                        />
                                    ) : null}
                                    {msg.streaming && !msg.content ? (
                                        <div className="ai-typing">
                                            <span /><span /><span />
                                        </div>
                                    ) : null}

                                    <ChangeCards messageId={msg.id} cards={msg.cards ?? []} />

                                    {msg.cards?.some(card => card.status === 'pending' || card.status === 'staged') ? (
                                        <div className="ai-reply__acts">
                                            <button type="button" className="ai-msg__op" onClick={() => void applyAllChanges()}>
                                                <Lucide icon="CheckCheck" size="0.85em" /> 确认全部应用
                                            </button>
                                            <button type="button" className="ai-msg__op" onClick={() => discardAllChanges()}>
                                                <Lucide icon="Undo2" size="0.85em" /> 全部取消应用
                                            </button>
                                        </div>
                                    ) : null}

                                    {!msg.streaming && !msg.isWelcome && !view.sending ? (
                                        <div className="ai-reply__foot">
                                            {hasPriorUser ? (
                                                <button
                                                    type="button"
                                                    className="ai-msg__op"
                                                    title="重新生成此条回复"
                                                    onClick={() => void regenerateMessage(msg.id)}
                                                >
                                                    <Lucide icon="RotateCcw" size="0.85em" /> 重新生成
                                                </button>
                                            ) : null}
                                            <button
                                                type="button"
                                                className="ai-msg__op ai-msg__op--danger"
                                                title="删除此条回复"
                                                onClick={() => void deleteAiMessage(msg.id)}
                                            >
                                                <Lucide icon="Trash2" size="0.85em" /> 删除
                                            </button>
                                        </div>
                                    ) : null}
                                </div>
                            )}
                        </div>
                    )
                })}
            </div>

            {showScrollBottom ? (
                <button
                    type="button"
                    className="ai-scroll-bottom"
                    title="滚动到最新消息"
                    onClick={scrollToBottom}
                >
                    <Lucide icon="ArrowDown" size="0.9em" />
                    <span>回到底部</span>
                </button>
            ) : null}

            <div
                className={dragging ? 'ai-composer ai-composer--drag' : 'ai-composer'}
                onDragOver={event => {
                    if (Array.from(event.dataTransfer.items).some(item => item.type.startsWith('image/'))) {
                        event.preventDefault()
                        setDragging(true)
                    }
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={event => {
                    setDragging(false)
                    const files = Array.from(event.dataTransfer.files).filter(file => file.type.startsWith('image/'))
                    if (files.length) {
                        event.preventDefault()
                        void attachImages(files)
                    }
                }}
            >
                <RefChips />
                <textarea
                    ref={textareaRef}
                    className="ai-composer__input"
                    value={draft}
                    rows={1}
                    placeholder={view.mode === 'agent'
                        ? '让 AI 改代码，可粘贴或拖拽图片…（Enter 发送，Shift+Enter 换行）'
                        : '和 AI 讨论代码，可粘贴或拖拽图片…（Enter 发送，Shift+Enter 换行）'}
                    onChange={event => setDraft(event.target.value)}
                    onPaste={event => {
                        const files = Array.from(event.clipboardData.files).filter(file => file.type.startsWith('image/'))
                        if (files.length) {
                            event.preventDefault()
                            void attachImages(files)
                        }
                    }}
                    onKeyDown={event => {
                        if (event.key === 'Enter' && !event.shiftKey) {
                            event.preventDefault()
                            void submit()
                        }
                    }}
                />
                <div className="ai-composer__foot">
                    <Tooltip title="上传图片（支持点击、粘贴或拖拽，png / jpg / webp / gif，≤8MB）">
                        <button
                            type="button"
                            className="ai-composer__icon"
                            onClick={() => fileRef.current?.click()}
                            disabled={view.uploading}
                        >
                            <Lucide icon={view.uploading ? 'Loader2' : 'ImagePlus'} size="0.95em" className={view.uploading ? 'ai-spin' : ''} />
                        </button>
                    </Tooltip>
                    <input
                        ref={fileRef}
                        type="file"
                        accept="image/png,image/jpeg,image/webp,image/gif"
                        multiple
                        hidden
                        onChange={event => {
                            if (event.target.files?.length) void attachImages(event.target.files)
                            event.target.value = ''
                        }}
                    />
                    <span className="ai-composer__hint" title={!view.vision && view.images.length ? '当前模型未启用识图（Vision），可在设置中开启或切换识图模型' : undefined}>
                        {!view.vision && view.images.length
                            ? '当前模型未启用识图，将以图片路径发送'
                            : view.mode === 'agent'
                                ? '改动会暂存，确认后生效'
                                : '只读模式，不会改动文件'}
                    </span>
                    {view.sending ? (
                        <button type="button" className="ai-composer__send ai-composer__send--stop" onClick={() => void stopRun()}>
                            <Lucide icon="Square" size="0.9em" />
                            停止
                        </button>
                    ) : (
                        <button
                            type="button"
                            className="ai-composer__send"
                            onClick={() => void submit()}
                            disabled={!canSend}
                        >
                            <Lucide icon="ArrowUp" size="0.9em" />
                            发送
                        </button>
                    )}
                </div>
            </div>

            <Modal
                open={Boolean(targetPicker)}
                title="选择要应用代码的目标文件"
                okText="打开并预览应用"
                cancelText="取消"
                destroyOnHidden
                onCancel={() => setTargetPicker(null)}
                onOk={() => {
                    if (!targetPicker) return
                    const targetPath = targetPicker.path.trim()
                    if (!targetPath) {
                        message.warning('请输入或选择目标文件路径')
                        return
                    }
                    const current = targetPicker
                    setTargetPicker(null)
                    void handleApplyBlock(current.block, targetPath)
                }}
            >
                <div className="ai-target-picker">
                    <p className="ai-target-picker__tip">
                        该代码块未指明文件名且当前未打开编辑器，请选择工作区文件或输入新文件路径：
                    </p>
                    <AutoComplete
                        className="ai-target-picker__input"
                        value={targetPicker?.path ?? ''}
                        options={fileOptions}
                        placeholder="例如 src/index.ts"
                        filterOption={(input, option) =>
                            String(option?.value ?? '').toLowerCase().includes(input.trim().toLowerCase())
                        }
                        onChange={val => setTargetPicker(prev => (prev ? { ...prev, path: val } : null))}
                    />
                </div>
            </Modal>
        </div>
    )
}
