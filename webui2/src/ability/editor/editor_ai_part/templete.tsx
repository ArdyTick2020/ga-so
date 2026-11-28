/**--------------------------------------------
 * @author lyf
 * @since 2026-11-22
 * @description AI 侧栏模板：模式切换、胶囊引用、图片上传、流式消息、工具轨迹、改动卡片与上下文搜索
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

import { useEffect, useMemo, useRef, useState } from 'react'
import { Select, Tooltip } from 'antd'
import { useAutoRef } from '@/workbench/useAutoRef'
import { Lucide } from '@/components/lucide'
import {
    applyAllChanges,
    applyChange,
    attachImages,
    connectAgent,
    discardAllChanges,
    discardChange,
    dismissError,
    ensureState,
    focusMessage,
    openCardDiff,
    readAiChat,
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
    write: 'FilePlus',
    edit: 'Pencil',
    bash: 'Terminal'
}

/// 工具的中文动作名
const TOOL_LABELS: Record<string, string> = {
    read: '读取',
    write: '写入',
    edit: '编辑',
    bash: '执行命令'
}

/// 卡片状态对应的文案
const CARD_STATUS: Record<AiCard['status'], string> = {
    staged: '待确认',
    pending: '待确认',
    applied: '已应用',
    discarded: '已取消',
    reverted: '已回滚'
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
 * 渲染消息正文：识别代码围栏，其余内容按保留换行的纯文本展示，避免富文本注入
 * @param props 正文
 * @returns 分段节点
 */
function MessageBody({ content }: { content: string }) {
    const blocks = useMemo(() => {
        const parts: Array<{ code: boolean; lang: string; text: string }> = []
        const pattern = /```([a-zA-Z0-9+#.-]*)\n([\s\S]*?)(?:```|$)/g
        let last = 0
        let match: RegExpExecArray | null = pattern.exec(content)
        while (match) {
            if (match.index > last) parts.push({ code: false, lang: '', text: content.slice(last, match.index) })
            parts.push({ code: true, lang: match[1] || '', text: match[2].replace(/\n$/, '') })
            last = match.index + match[0].length
            match = pattern.exec(content)
        }
        if (last < content.length) parts.push({ code: false, lang: '', text: content.slice(last) })
        return parts
    }, [content])

    return (
        <div className="ai-msg__content">
            {blocks.map((block, index) => block.code ? (
                <pre key={index} className="ai-msg__code">
                    {block.lang ? <span className="ai-msg__code-lang">{block.lang}</span> : null}
                    <code>{block.text}</code>
                </pre>
            ) : (
                <span key={index} className="ai-msg__text">{block.text}</span>
            ))}
        </div>
    )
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
 * 改动卡片：文件行点击即打开 diff，行尾提供应用 / 取消
 * @param props 消息标识与卡片
 * @returns 卡片节点
 */
function ChangeCards({ messageId, cards }: { messageId: string; cards: AiCard[] }) {
    if (!cards.length) return null
    return (
        <div className="ai-cards">
            {cards.map(card => {
                const done = card.status === 'applied' || card.status === 'discarded' || card.status === 'reverted'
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
                        {done ? null : (
                            <span className="ai-card__actions">
                                <button
                                    type="button"
                                    className="ai-card__btn"
                                    onClick={() => void applyChange(messageId, card.path)}
                                >
                                    应用
                                </button>
                                <button
                                    type="button"
                                    className="ai-card__btn"
                                    onClick={() => discardChange(messageId, card.path)}
                                >
                                    取消
                                </button>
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
 * AI 对话面板：自包含渲染，不依赖外部 mock 组件
 * @returns 面板节点
 */
export function AiChatPanel() {
    const view = useAutoRef(readAiChat)
    const [draft, setDraft] = useState('')
    const listRef = useRef<HTMLDivElement>(null)
    const textareaRef = useRef<HTMLTextAreaElement>(null)
    const fileRef = useRef<HTMLInputElement>(null)
    const [editing, setEditing] = useState<{ id: string; text: string } | null>(null)

    /// 首次挂载：拉状态并连 SSE
    useEffect(() => {
        void ensureState()
        connectAgent()
    }, [])

    /// 有新内容时贴底滚动：仅在用户本就靠近底部时跟随，避免打断回看
    useEffect(() => {
        const list = listRef.current
        if (!list) return
        const nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 120
        if (nearBottom) list.scrollTop = list.scrollHeight
    }, [view.messages.length, view.sending, view.messages[view.messages.length - 1]?.content])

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

    /**
     * 发送：空内容不触发，发送后清空输入
     */
    const submit = async (): Promise<void> => {
        const text = draft.trim()
        if (!text || view.sending) return
        setDraft('')
        await sendMessage(text)
    }

    /**
     * 编辑用户消息并重新发送
     * @param message 目标用户消息
     */
    const resendEdited = async (message: AiMessage): Promise<void> => {
        if (!editing || editing.id !== message.id) return
        const text = editing.text
        setEditing(null)
        await regenerateEdited(message.id, text)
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
                    value={view.modelId || undefined}
                    placeholder={view.model || '默认模型'}
                    popupMatchSelectWidth={false}
                    options={view.availableModels.map(item => ({ value: item.id, label: item.name }))}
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

            {view.error ? (
                <div className="ai-notice ai-notice--error">
                    <Lucide icon="AlertCircle" size="0.9em" />
                    <span className="ai-notice__text" title={view.error}>{view.error}</span>
                    <button type="button" className="ai-notice__btn" onClick={dismissError}>知道了</button>
                </div>
            ) : null}

            <div className="ai-list" ref={listRef}>
                {view.messages.map(message => {
                    const focused = view.focusId === message.id
                    return (
                        <div
                            key={message.id}
                            data-message={message.id}
                            className={[
                                'ai-msg',
                                `ai-msg--${message.role}`,
                                focused ? 'ai-msg--focus' : '',
                                focused && view.focusNonce ? 'ai-msg--flash' : ''
                            ].filter(Boolean).join(' ')}
                        >
                            {message.role === 'user' ? (
                                <div className="ai-bubble">
                                    {message.refs?.length ? (
                                        <div className="ai-bubble__refs">
                                            {message.refs.map(ref => (
                                                <span key={ref.path} className="ai-bubble__ref" title={ref.path}>
                                                    <Lucide icon={ref.kind === 'folder' ? 'Folder' : 'FileText'} size="0.8em" />
                                                    {ref.name}
                                                </span>
                                            ))}
                                        </div>
                                    ) : null}
                                    {message.selections?.length ? (
                                        <div className="ai-bubble__refs">
                                            {message.selections.map(item => (
                                                <span key={item.id} className="ai-bubble__ref ai-bubble__ref--code" title={`${item.path}:${item.from}-${item.to}`}>
                                                    <Lucide icon="Code2" size="0.8em" />
                                                    {item.name}:{item.from}-{item.to}
                                                </span>
                                            ))}
                                        </div>
                                    ) : null}
                                    {message.images?.length ? (
                                        <div className="ai-bubble__images">
                                            {message.images.map(image => (
                                                <img key={image.id} className="ai-bubble__image" src={image.url} alt={image.name} />
                                            ))}
                                        </div>
                                    ) : null}
                                    {editing?.id === message.id ? (
                                        <div className="ai-bubble__edit">
                                            <textarea
                                                className="ai-bubble__editor"
                                                value={editing.text}
                                                onChange={event => setEditing({ id: message.id, text: event.target.value })}
                                            />
                                            <div className="ai-bubble__edit-actions">
                                                <button type="button" className="ai-card__btn" onClick={() => setEditing(null)}>取消</button>
                                                <button type="button" className="ai-card__btn ai-card__btn--primary" onClick={() => void resendEdited(message)}>发送</button>
                                            </div>
                                        </div>
                                    ) : (
                                        <div className="ai-bubble__text">{message.content}</div>
                                    )}
                                    <div className="ai-msg__meta">
                                        <span>{formatTime(message.ts)}</span>
                                        {view.sending ? null : (
                                            <span className="ai-msg__ops">
                                                <button
                                                    type="button"
                                                    className="ai-msg__op"
                                                    title="编辑后重新发送"
                                                    onClick={() => setEditing({ id: message.id, text: message.content })}
                                                >
                                                    <Lucide icon="Pencil" size="0.8em" />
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
                                        {message.summary ? (
                                            <span className="ai-reply__summary">
                                                修改 {message.summary.files} 个文件
                                                <span className="ai-card__stat ai-card__stat--add">+{message.summary.added}</span>
                                                <span className="ai-card__stat ai-card__stat--del">-{message.summary.removed}</span>
                                            </span>
                                        ) : null}
                                        <span className="ai-reply__time">{formatTime(message.ts)}</span>
                                    </div>

                                    {message.thinking ? (
                                        <details className="ai-thinking">
                                            <summary>思考过程</summary>
                                            <div className="ai-thinking__body">{message.thinking}</div>
                                        </details>
                                    ) : null}

                                    <ToolTrace tools={message.tools ?? []} />

                                    {message.content ? <MessageBody content={message.content} /> : null}
                                    {message.streaming && !message.content ? (
                                        <div className="ai-typing">
                                            <span /><span /><span />
                                        </div>
                                    ) : null}

                                    <ChangeCards messageId={message.id} cards={message.cards ?? []} />

                                    {message.cards?.some(card => card.status === 'pending' || card.status === 'staged') ? (
                                        <div className="ai-reply__acts">
                                            <button type="button" className="ai-msg__op" onClick={() => void applyAllChanges()}>
                                                <Lucide icon="CheckCheck" size="0.85em" /> 全部应用
                                            </button>
                                            <button type="button" className="ai-msg__op" onClick={() => discardAllChanges()}>
                                                <Lucide icon="Undo2" size="0.85em" /> 全部取消
                                            </button>
                                        </div>
                                    ) : null}

                                    {message.failed ? (
                                        <button type="button" className="ai-msg__op" onClick={() => void regenerateMessage(message.id)}>
                                            <Lucide icon="RotateCcw" size="0.85em" /> 重试
                                        </button>
                                    ) : null}
                                </div>
                            )}
                        </div>
                    )
                })}
            </div>

            <div className="ai-composer">
                <RefChips />
                <textarea
                    ref={textareaRef}
                    className="ai-composer__input"
                    value={draft}
                    rows={1}
                    placeholder={view.mode === 'agent' ? '让 AI 改代码…（Enter 发送，Shift+Enter 换行）' : '和 AI 讨论代码…（Enter 发送，Shift+Enter 换行）'}
                    onChange={event => setDraft(event.target.value)}
                    onKeyDown={event => {
                        if (event.key === 'Enter' && !event.shiftKey) {
                            event.preventDefault()
                            void submit()
                        }
                    }}
                />
                <div className="ai-composer__foot">
                    <Tooltip title="上传图片（png / jpg / webp / gif，≤8MB）">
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
                    <span className="ai-composer__hint">
                        {view.mode === 'agent' ? '改动会暂存，确认后生效' : '只读模式，不会改动文件'}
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
                            disabled={!draft.trim()}
                        >
                            <Lucide icon="ArrowUp" size="0.9em" />
                            发送
                        </button>
                    )}
                </div>
            </div>
        </div>
    )
}
