/**--------------------------------------------
 * @author lyf
 * @since 2026-11-22
 * @description AI 侧栏逻辑：pi-agent SSE 流式对话、历史自动恢复、单条删除/清空/重新生成、智能代码应用
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

import { onRef } from '@/utils'
import { ContentRegistry } from '@/workbench/content'
import { get, post } from '@/ability/core/request'
import {
    createEntry,
    deleteEntry,
    fetchWorkspaceFileList,
    findWorkspaceNode,
    listIndexedFiles,
    readFileContent,
    readWorkspace,
    refreshWorkspace,
    resolveWorkspaceFile,
    resolveWorkspaceKey,
    writeFileContent
} from '../request'
import {
    applyStagedEdit,
    closeDiffTab,
    closeEditorFile,
    discardStagedEdit,
    openDiffTab,
    openEditorFile,
    openFileAtLocation,
    readActiveDocument,
    readDraft,
    readEditorSelection,
    readStagedEdits,
    stageCodeToActiveEditor,
    stageEditorText
} from '../editor_core_part'
import { diffLines, diffStat } from '../shared/diff'
import { applyCodeBlockToBaseline } from './code-render'
import type { ParsedCodeBlock } from './code-render'
import type {
    AiCard,
    AiChatView,
    AiFileRef,
    AiImageRef,
    AiMessage,
    AiMode,
    AiModelOption,
    AiSearchHit,
    AiSelectionRef,
    AiTaskCheckpoint,
    AiTool,
    ChangeStatus
} from './declare'

/// 模式存储键：下次打开沿用上次选择
const MODE_KEY = 'ardy.workbench.ai-mode'

/// 会改动文件的工具：执行前记录原文件，执行后回收改动
const WRITE_TOOLS = new Set(['write', 'edit'])

/// 单次消息最多携带的图片数
const MAX_IMAGES = 6

/// 单张图片来源上限：8MB，与后端一致
const MAX_IMAGE_BYTES = 8 * 1024 * 1024

/// 搜索命中上限：过多会拖慢面板
const MAX_HITS = 30

/// 会话状态
interface AiState {
    messages: AiMessage[]
    sending: boolean
    busy: boolean
    mode: AiMode
    connected: boolean
    error: string
    statusNotice: string
    confirm: string
    checkpoint: AiTaskCheckpoint | null
    model: string
    modelId: string
    modelConfigId: string
    availableModels: AiModelOption[]
    thinkingLevel: string
    references: AiFileRef[]
    selections: AiSelectionRef[]
    images: AiImageRef[]
    uploading: boolean
    searchOpen: boolean
    searchQuery: string
    searchHits: AiSearchHit[]
    focusId: string
    focusNonce: number
    hydratedNonce: number
    vision: boolean
    cwd: string
    revision: number
}

interface SerializedAssistantPart {
    type?: string
    text?: string
    name?: string
    arguments?: Record<string, unknown>
}

interface SerializedMessage {
    role?: string
    text?: string
    seq?: number
    timestamp?: number
    parts?: SerializedAssistantPart[]
    errorMessage?: string | null
    toolName?: string
    isError?: boolean
}

/// /api/agent/state 的关键字段
interface AgentState {
    model?: string
    modelId?: string
    configId?: string
    availableModels?: AiModelOption[]
    thinkingLevel?: string
    busy?: boolean
    cwd?: string
    vision?: boolean
    taskCheckpoint?: {
        taskId?: string
        goal?: string
        status?: AiTaskCheckpoint['status']
        interruptReason?: string
        completedSteps?: unknown[]
        updatedAt?: number
    } | null
    messages?: SerializedMessage[]
}

/// SSE 事件负载
interface EventPayload {
    text?: string
    toolName?: string
    args?: Record<string, unknown>
    /** 写类工具执行前原文，由 agent 同步附带 */
    before?: string
    exists?: boolean
    isError?: boolean
    durationMs?: number
    messages?: SerializedMessage[]
    model?: string
    modelId?: string
    configId?: string
    thinkingLevel?: string
    availableModels?: AiModelOption[]
    vision?: boolean
    message?: string
    attempt?: number
    maxAttempts?: number
    delayMs?: number
    errorMessage?: string
    reason?: string
    attempts?: number
    checkpoint?: AgentState['taskCheckpoint']
}

/// 欢迎语：仅在对话为空时展示
function makeWelcome(): AiMessage {
    return {
        id: 'welcome',
        role: 'assistant',
        isWelcome: true,
        content: '我是你的编码助手。可以读取工作区代码与图片，直接改文件并给出 diff。Agent 模式会暂存改动，等你确认应用；Chat 模式只讨论、不改文件。',
        ts: Date.now()
    }
}

/**
 * 读取上次使用的模式
 * @returns 模式，缺省为 agent
 */
const restoreMode = (): AiMode => {
    try {
        return window.localStorage.getItem(MODE_KEY) === 'chat' ? 'chat' : 'agent'
    } catch {
        return 'agent'
    }
}

/// 会话状态：改属性即触发订阅，revision 驱动模板重渲
const state = (onRef<AiState>({
    messages: [makeWelcome()],
    sending: false,
    busy: false,
    mode: restoreMode(),
    connected: false,
    error: '',
    statusNotice: '',
    confirm: '',
    checkpoint: null,
    model: '',
    modelId: '',
    modelConfigId: '',
    availableModels: [],
    thinkingLevel: 'off',
    references: [],
    selections: [],
    images: [],
    uploading: false,
    searchOpen: false,
    searchQuery: '',
    searchHits: [],
    focusId: '',
    focusNonce: 0,
    hydratedNonce: 0,
    vision: false,
    cwd: '',
    revision: 0
}) as unknown as { toJSON(): AiState }).toJSON()

/**
 * 自增版本号：所有写操作结束后调用一次即可刷新面板
 */
const bump = (): void => {
    state.revision += 1
}

/**
 * 生成消息标识
 * @returns 唯一标识
 */
const nextId = (): string => `ai-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`

/// 当前轮助手消息 id：delta / 工具事件都往这里写
let activeAssistant = ''

/// 本地会话开始前，服务端已有的用户消息数（已全量恢复历史后归零）
let baseUserSeq = 0

/// 是否已与服务端同步过一次基础状态
let baseReady = false

/// 状态同步中的请求：并发调用只发一次
let loading: Promise<void> | null = null

/// SSE 连接
let source: EventSource | null = null

/// 写工具执行前的内容快照：key → 原文
const beforeText = new Map<string, string>()

/// 写工具执行前文件是否存在：新建文件取消时用于删除
const beforeExists = new Map<string, boolean>()

/// 正在执行的写工具：tool_end 只带工具名，靠栈回溯目标文件
const runningWrites: Array<{ name: string; key: string }> = []

/// 本轮被写工具改过的文件
const touchedKeys = new Set<string>()

/// 事件处理队列：文件快照读取是异步的，串行执行保证顺序
let workQueue: Promise<void> = Promise.resolve()

/**
 * 顺序执行事件处理
 * @param task 处理函数
 */
function enqueue(task: () => Promise<void> | void): void {
    workQueue = workQueue.then(task).catch((error) => {
        state.error = error instanceof Error ? error.message : String(error)
        bump()
    })
}

/**
 * 读取当前对话模式
 * @returns agent 或 chat
 */
export function readAiMode(): AiMode {
    return state.mode
}

/**
 * 切换对话模式并持久化：同时通知后端换工具集
 * @param mode 目标模式
 */
export function setAiMode(mode: AiMode): void {
    if (state.mode === mode) return
    state.mode = mode
    try {
        window.localStorage.setItem(MODE_KEY, mode)
    } catch {
        // 隐私模式下写入失败不影响本次切换
    }
    bump()
    void post('/agent/mode', { mode }).catch(() => {
        // 运行中切换失败会在下一轮 prompt 里再次下发，这里不打扰用户
    })
}

/**
 * 把模型返回的路径换算成工作区节点 key
 * 绝对路径需落在工作区内，相对路径按 agent 工作目录解析
 * @param raw 工具参数里的路径
 * @returns 节点 key，无法换算为 null
 */
function toKey(raw: unknown): string | null {
    if (typeof raw !== 'string' || !raw) return null
    const workspace = readWorkspace()
    const rootKey = workspace?.rootKey || workspace?.tree?.key || ''
    if (!rootKey) return null

    const cwd = state.cwd.replace(/\\/g, '/').replace(/\/+$/, '')
    let target = raw.replace(/\\/g, '/')
    if (cwd && (target === cwd || target.startsWith(`${cwd}/`))) {
        const rel = target.slice(cwd.length).replace(/^\/+/, '')
        return rel ? `${rootKey}/${rel}` : rootKey
    }
    // 工作区之外的绝对路径不参与拦截
    if (/^(?:[a-zA-Z]:\/|\/)/.test(target)) return null
    target = target.replace(/^\.\//, '').replace(/^\/+/, '')
    return target ? `${rootKey}/${target}` : rootKey
}

/**
 * 工作区 key 换算成发给 agent 的相对路径：key 以虚拟根开头，工具按 cwd 读取
 * @param key 工作区文件 key
 * @returns 相对工作区根的路径
 */
function refPromptPath(key: string): string {
    const workspace = readWorkspace()
    const rootKey = workspace?.rootKey || workspace?.tree?.key || ''
    if (rootKey && key === rootKey) return '.'
    return rootKey && key.startsWith(`${rootKey}/`) ? key.slice(rootKey.length + 1) : key
}

/**
 * 工具的一行摘要：优先展示文件名或命令
 * @param name 工具名
 * @param args 工具参数
 * @returns 摘要文本
 */
function toolSummary(name: string, args: Record<string, unknown>): string {
    if (name === 'bash' && typeof args.command === 'string') return args.command
    if (name === 'grep' && typeof args.pattern === 'string') return args.pattern
    if (typeof args.path === 'string') {
        const key = toKey(args.path)
        return key ? key.split('/').pop() || key : args.path
    }
    if (typeof args.query === 'string') return args.query
    return ''
}

/**
 * 解析持久化恢复的用户消息，将上下文包装段落还原为清爽的引用胶囊
 */
function parseStoredUserMessage(rawText: string): {
    content: string
    refs: AiFileRef[]
    selections: AiSelectionRef[]
} {
    let remaining = rawText.replace(/\n\n用户附带了图片（路径：[^\n）]+）[^\n]*/g, '').trim()
    const refs: AiFileRef[] = []
    const selections: AiSelectionRef[] = []

    const refMatch = /^请参考以下[^\n]+：\n((?:- [^\n]+\n?)+)(?:\n\n)?/.exec(remaining)
    if (refMatch) {
        const lines = refMatch[1].trim().split('\n')
        for (const line of lines) {
            const p = line.replace(/^- /, '').trim()
            if (!p) continue
            const isDir = p.endsWith('/')
            const clean = p.replace(/\/$/, '')
            const key = resolveWorkspaceKey(clean)
            refs.push({
                path: key || clean,
                name: clean.split('/').pop() || clean,
                kind: isDir ? 'folder' : 'file'
            })
        }
        remaining = remaining.slice(refMatch[0].length).trim()
    }

    const selMatch = /^用户框选了以下代码：\n([\s\S]*?)(?:\n\n([\s\S]*))?$/.exec(remaining)
    if (selMatch && selMatch[1].includes('```')) {
        const blockSection = selMatch[1]
        const fenceRe = /```[^\n]*\n\/\/ ([^\n:]+):(\d+)-(\d+)\n([\s\S]*?)\n```/g
        let m: RegExpExecArray | null = fenceRe.exec(blockSection)
        let matchedAny = false
        while (m) {
            matchedAny = true
            const filePath = resolveWorkspaceKey(m[1]) || m[1]
            selections.push({
                id: nextId(),
                path: filePath,
                name: m[1].split('/').pop() || m[1],
                from: Number(m[2]),
                to: Number(m[3]),
                code: m[4]
            })
            m = fenceRe.exec(blockSection)
        }
        if (matchedAny) {
            remaining = (selMatch[2] ?? '').trim()
        }
    }

    return {
        content: remaining || '请查看附加的上下文',
        refs,
        selections
    }
}

/**
 * 把后端 session.jsonl 序列化出来的历史消息恢复成前端消息列表
 * 合并同一轮内的多条 assistant / toolResult，确保刷新/重开应用后历史完整呈现
 */
function hydrateMessages(serverMessages: SerializedMessage[]): AiMessage[] {
    const out: AiMessage[] = []
    let currentAssistant: AiMessage | null = null

    for (const item of serverMessages) {
        if (!item) continue
        const ts = typeof item.timestamp === 'number' ? item.timestamp : Date.now()
        if (item.role === 'user') {
            currentAssistant = null
            const raw = typeof item.text === 'string' ? item.text : ''
            const parsed = parseStoredUserMessage(raw)
            out.push({
                id: nextId(),
                role: 'user',
                content: parsed.content,
                rawPrompt: raw,
                ts,
                seq: typeof item.seq === 'number' ? item.seq : undefined,
                ...(parsed.refs.length ? { refs: parsed.refs } : {}),
                ...(parsed.selections.length ? { selections: parsed.selections } : {})
            })
            continue
        }

        if (item.role === 'assistant') {
            if (!currentAssistant) {
                currentAssistant = {
                    id: nextId(),
                    role: 'assistant',
                    content: '',
                    ts,
                    tools: []
                }
                out.push(currentAssistant)
            } else {
                currentAssistant.ts = ts
            }

            const parts = Array.isArray(item.parts) ? item.parts : []
            for (const part of parts) {
                if (part.type === 'thinking' && part.text) {
                    currentAssistant.thinking = (currentAssistant.thinking ?? '') + part.text
                } else if (part.type === 'toolCall' && part.name) {
                    const tool: AiTool = {
                        id: nextId(),
                        name: part.name,
                        summary: toolSummary(part.name, part.arguments ?? {}),
                        status: 'done'
                    }
                    currentAssistant.tools = [...(currentAssistant.tools ?? []), tool]
                } else if (part.type === 'text' && part.text) {
                    currentAssistant.content += part.text
                }
            }
            if (item.errorMessage) {
                currentAssistant.failed = true
                if (!currentAssistant.content) {
                    currentAssistant.content = `请求失败：${item.errorMessage}`
                }
            }
            continue
        }

        if (item.role === 'toolResult' && currentAssistant?.tools?.length) {
            const tools = currentAssistant.tools
            const match = tools.slice().reverse().find(t => t.name === item.toolName) ?? tools[tools.length - 1]
            if (match && item.isError) match.status = 'error'
        }
    }

    return out.filter(msg => (
        msg.role === 'user'
        || Boolean(msg.content)
        || Boolean(msg.thinking)
        || Boolean(msg.tools?.length)
        || Boolean(msg.failed)
    ))
}

/**
 * 清空本轮拦截状态
 */
function resetCapture(): void {
    beforeText.clear()
    beforeExists.clear()
    runningWrites.length = 0
    touchedKeys.clear()
}

/**
 * 找到当前轮的助手消息，没有就新建
 * @returns 助手消息
 */
function ensureActive(): AiMessage {
    const message = state.messages.find(item => item.id === activeAssistant)
    if (message) return message
    const created: AiMessage = {
        id: nextId(),
        role: 'assistant',
        content: '',
        ts: Date.now(),
        streaming: true,
        tools: []
    }
    state.messages.push(created)
    activeAssistant = created.id
    return created
}

/**
 * 追加一条用户消息：按服务端历史推算 seq
 * @param text 用户输入
 * @param meta 本条的引用与图片
 */
function pushUser(
    text: string,
    meta: { refs?: AiFileRef[]; selections?: AiSelectionRef[]; images?: AiImageRef[]; rawPrompt?: string }
): void {
    const count = state.messages.filter(item => item.role === 'user').length
    state.messages.push({
        id: nextId(),
        role: 'user',
        content: text,
        rawPrompt: meta.rawPrompt,
        ts: Date.now(),
        seq: baseUserSeq + count,
        ...(meta.refs?.length ? { refs: meta.refs } : {}),
        ...(meta.selections?.length ? { selections: meta.selections } : {}),
        ...(meta.images?.length ? { images: meta.images } : {})
    })
}

/**
 * 新建当前轮的助手消息
 */
function startAssistant(): void {
    const created: AiMessage = {
        id: nextId(),
        role: 'assistant',
        content: '',
        ts: Date.now(),
        streaming: true,
        tools: []
    }
    state.messages.push(created)
    activeAssistant = created.id
}

/**
 * 丢弃被移除消息遗留的待确认改动：编辑器回到改动前
 * @param removed 将被移除的消息
 */
function dropCards(removed: AiMessage[]): void {
    removed.forEach(message => {
        message.cards?.forEach(card => {
            if (card.status === 'staged') discardStagedEdit(card.path)
        })
    })
}

/**
 * 把服务端的用户消息序号同步到本地消息
 * @param serverMessages 服务端序列化消息
 */
function syncSeq(serverMessages: Array<{ role?: string; seq?: number }>): void {
    const seqs = serverMessages
        .filter(item => item && item.role === 'user' && Number.isInteger(item.seq))
        .map(item => Number(item.seq))
    const locals = state.messages.filter(item => item.role === 'user')
    const offset = seqs.length - locals.length
    if (offset < 0) return
    locals.forEach((local, index) => {
        local.seq = seqs[offset + index]
    })
}

/**
 * 更新某张改动卡片的状态
 * @param messageId 消息标识
 * @param path 文件 key
 * @param status 新状态
 */
function setCardStatus(messageId: string, path: string, status: ChangeStatus): void {
    const card = state.messages.find(item => item.id === messageId)?.cards?.find(item => item.path === path)
    if (card) card.status = status
    bump()
}

/**
 * 把服务端状态写进面板：首次启动自动恢复完整历史消息
 * @param info /api/agent/state 返回值
 */
function toCheckpointView(raw: AgentState['taskCheckpoint'] | undefined): AiTaskCheckpoint | null {
    if (!raw || !raw.taskId || !raw.status) return null
    return {
        taskId: raw.taskId,
        goal: String(raw.goal ?? ''),
        status: raw.status,
        interruptReason: raw.interruptReason,
        completedStepsCount: Array.isArray(raw.completedSteps) ? raw.completedSteps.length : 0,
        updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : Date.now()
    }
}

function applyState(info: AgentState): void {
    if (typeof info.model === 'string') state.model = info.model
    if (typeof info.modelId === 'string') state.modelId = info.modelId
    if (typeof info.configId === 'string') state.modelConfigId = info.configId
    if (Array.isArray(info.availableModels)) state.availableModels = info.availableModels
    if (typeof info.thinkingLevel === 'string') state.thinkingLevel = info.thinkingLevel
    if (typeof info.cwd === 'string') state.cwd = info.cwd
    if (typeof info.vision === 'boolean') state.vision = info.vision
    if (info.taskCheckpoint !== undefined) state.checkpoint = toCheckpointView(info.taskCheckpoint)
    state.busy = !!info.busy
    if (!baseReady) {
        const serverMsgs = Array.isArray(info.messages) ? info.messages : []
        const restored = hydrateMessages(serverMsgs)
        if (restored.length) {
            state.messages = restored
        } else {
            state.messages = [makeWelcome()]
        }
        baseUserSeq = 0
        baseReady = true
        state.hydratedNonce += 1
    }
    bump()
}

/**
 * 同步基础状态：模型列表、工作区根与历史对话恢复
 */
export async function ensureState(): Promise<void> {
    if (baseReady) return
    if (loading) return loading
    loading = (async () => {
        try {
            // 先确保工作区根存在，方便恢复消息里的文件路径高亮与引用胶囊
            if (!readWorkspace()) {
                await refreshWorkspace()
            }
            const info = await get<AgentState>('/agent/state')
            applyState(info)
        } catch (error) {
            state.error = error instanceof Error ? error.message : '读取 AI 状态失败'
            bump()
        } finally {
            loading = null
        }
    })()
    return loading
}

/**
 * 取消新建文件的改动：关闭页签并删除文件，避免工作区残留
 * @param key 文件 key
 * @param created 是否为本次新建
 */
async function removeCreatedFile(key: string, created: boolean): Promise<void> {
    if (!created) return
    try {
        closeEditorFile(key)
        await deleteEntry(key)
    } catch {
        // 文件已不存在或仍在占用时忽略
    }
    await refreshWorkspace()
}

/**
 * 把服务端广播出的改动回滚到磁盘，并在 Agent 模式下暂存进编辑器
 * @param messageId 当前轮助手消息 id
 */
async function settleWrites(messageId: string): Promise<void> {
    const keys = [...touchedKeys]
    touchedKeys.clear()
    runningWrites.length = 0
    if (!keys.length) {
        beforeText.clear()
        beforeExists.clear()
        return
    }

    await refreshWorkspace()
    const mode = state.mode
    const message = state.messages.find(item => item.id === messageId)
    const cards: AiCard[] = []

    for (const key of keys) {
        const before = beforeText.get(key) ?? ''
        const existed = beforeExists.get(key) ?? true
        beforeText.delete(key)
        beforeExists.delete(key)
        let after = ''
        try {
            after = (await readFileContent(key)).content
        } catch {
            after = ''
        }
        if (after === before) continue

        // 磁盘立即回滚：改动只保留在编辑器缓冲区或卡片里；新建文件直接删掉
        try {
            // 新建文件保留空占位以便编辑器打开；取消时再由 onDiscard 删除
            await writeFileContent(key, existed ? before : '')
        } catch {
            // 回滚失败不阻断展示，卡片仍可用于应用 / 取消
        }

        const stat = diffStat(before, after)
        const card: AiCard = {
            path: key,
            title: key.split('/').pop() || key,
            before,
            after,
            diff: diffLines(before, after),
            status: mode === 'agent' ? 'pending' : 'reverted',
            created: !existed,
            added: stat.added,
            removed: stat.removed
        }

        if (mode === 'agent') {
            let node = findWorkspaceNode(key)
            if (!node) {
                await refreshWorkspace()
                node = findWorkspaceNode(key)
            }
            if (node) {
                await openEditorFile(node)
                ContentRegistry.activate?.(key)
                stageEditorText({
                    path: key,
                    title: node.name,
                    before,
                    after,
                    onApply: () => setCardStatus(messageId, key, 'applied'),
                    onDiscard: () => {
                        void removeCreatedFile(key, !existed)
                        setCardStatus(messageId, key, 'discarded')
                    }
                })
                card.status = 'staged'
            }
        }
        cards.push(card)
    }

    if (message && cards.length) {
        message.cards = [...(message.cards ?? []), ...cards]
        message.summary = {
            files: message.cards.length,
            added: message.cards.reduce((sum, card) => sum + card.added, 0),
            removed: message.cards.reduce((sum, card) => sum + card.removed, 0)
        }
    }
    bump()
}

/// 处理 turn_start
function onTurnStart(): void {
    enqueue(() => {
        state.busy = true
        state.sending = true
        state.error = ''
        state.statusNotice = ''
        ensureActive().streaming = true
        bump()
    })
}

/// 处理 delta
function onDelta(payload: EventPayload): void {
    const text = typeof payload.text === 'string' ? payload.text : ''
    if (!text) return
    enqueue(() => {
        state.statusNotice = ''
        const message = ensureActive()
        message.content += text
        message.streaming = true
        bump()
    })
}

/// 处理 thinking_delta：推理模型的思考过程，单独存一份供折叠展示
function onThinking(payload: EventPayload): void {
    const text = typeof payload.text === 'string' ? payload.text : ''
    if (!text) return
    enqueue(() => {
        state.statusNotice = ''
        const message = ensureActive()
        message.thinking = (message.thinking ?? '') + text
        message.streaming = true
        bump()
    })
}

/// 处理 tool_start：写工具先抓取执行前原文
function onToolStart(payload: EventPayload): void {
    const name = String(payload.toolName ?? '')
    const args = payload.args && typeof payload.args === 'object' ? payload.args : {}
    enqueue(async () => {
        const message = ensureActive()
        message.tools = [...(message.tools ?? []), {
            id: nextId(),
            name,
            summary: toolSummary(name, args),
            status: 'running'
        }]
        bump()

        if (!WRITE_TOOLS.has(name)) return
        const key = toKey(args.path)
        if (!key) return
        if (!beforeText.has(key)) {
            // 优先使用 agent 在执行前同步抓取的原文，避免异步读取时文件已被写掉
            if (typeof payload.before === 'string') {
                beforeText.set(key, payload.before)
                beforeExists.set(key, payload.exists !== false)
            } else {
                try {
                    beforeText.set(key, (await readFileContent(key)).content)
                    beforeExists.set(key, true)
                } catch {
                    // 文件尚不存在：按空内容记录，取消时删除
                    beforeText.set(key, '')
                    beforeExists.set(key, false)
                }
            }
        }
        runningWrites.push({ name, key })
    })
}

/// 处理 tool_end：标记工具结果并登记改动文件
function onToolEnd(payload: EventPayload): void {
    const name = String(payload.toolName ?? '')
    const isError = !!payload.isError
    const durationMs = Number(payload.durationMs ?? 0)
    enqueue(() => {
        const message = state.messages.find(item => item.id === activeAssistant)
        const tool = message?.tools?.slice().reverse().find(item => item.name === name && item.status === 'running')
        if (tool) {
            tool.status = isError ? 'error' : 'done'
            tool.durationMs = durationMs
        }
        if (WRITE_TOOLS.has(name)) {
            for (let i = runningWrites.length - 1; i >= 0; i -= 1) {
                if (runningWrites[i].name !== name) continue
                const [item] = runningWrites.splice(i, 1)
                if (!isError) touchedKeys.add(item.key)
                break
            }
        }
        bump()
    })
}

/// 处理 turn_end：把服务端序号与检查点同步到本地消息
function onTurnEnd(payload: EventPayload): void {
    enqueue(() => {
        if (Array.isArray(payload.messages)) syncSeq(payload.messages)
        if (payload.checkpoint !== undefined) state.checkpoint = toCheckpointView(payload.checkpoint)
        bump()
    })
}

/// 处理 agent_end：收尾本轮
function onAgentEnd(payload?: EventPayload): void {
    enqueue(async () => {
        state.statusNotice = ''
        if (payload?.checkpoint !== undefined) state.checkpoint = toCheckpointView(payload.checkpoint)
        const message = state.messages.find(item => item.id === activeAssistant)
        if (message) message.streaming = false
        bump()

        const messageId = activeAssistant
        activeAssistant = ''
        // 先回收本轮写文件，再放开输入框，避免用户中途发送打乱快照
        await settleWrites(messageId)
        dropEmpty()
        state.sending = false
        state.busy = false
        bump()
    })
}

/// 处理 agent_error：展示错误并收尾
function onAgentError(payload: EventPayload): void {
    const text = String(payload.message ?? '模型调用失败')
    enqueue(async () => {
        state.statusNotice = ''
        state.error = text
        if (payload.checkpoint !== undefined) state.checkpoint = toCheckpointView(payload.checkpoint)
        const message = state.messages.find(item => item.id === activeAssistant)
        if (message) {
            message.streaming = false
            message.failed = true
            if (!message.content) message.content = `请求失败：${text}`
        }
        bump()

        const messageId = activeAssistant
        activeAssistant = ''
        await settleWrites(messageId)
        dropEmpty()
        state.sending = false
        state.busy = false
        bump()
    })
}

/// 处理 model_changed
function onModelChanged(payload: EventPayload): void {
    if (typeof payload.model === 'string') state.model = payload.model
    if (typeof payload.modelId === 'string') state.modelId = payload.modelId
    if (typeof payload.configId === 'string') state.modelConfigId = payload.configId
    if (typeof payload.thinkingLevel === 'string') state.thinkingLevel = payload.thinkingLevel
    if (typeof payload.vision === 'boolean') state.vision = payload.vision
    bump()
}

/// 处理 models_changed
function onModelsChanged(payload: EventPayload): void {
    if (Array.isArray(payload.availableModels)) state.availableModels = payload.availableModels
    if (typeof payload.model === 'string') state.model = payload.model
    if (typeof payload.modelId === 'string') state.modelId = payload.modelId
    if (typeof payload.configId === 'string') state.modelConfigId = payload.configId
    bump()
}

/// 处理 stream_retry：网络抖动 / 断流自动重连提示
function onStreamRetry(payload: EventPayload): void {
    const attempt = Number(payload.attempt ?? 1)
    const max = Number(payload.maxAttempts ?? 3)
    state.statusNotice = `连接波动，正在自动重试 (${attempt}/${max})…`
    bump()
}

/// 处理 reasonix_recovering：Reasonix 检测到停滞/循环后的自动纠偏提示
function onReasonixRecovering(payload: EventPayload): void {
    const attempt = Number(payload.attempt ?? 1)
    const max = Number(payload.maxAttempts ?? 2)
    const reason = payload.reason ? ` (${payload.reason})` : ''
    state.statusNotice = `检测到输出循环或卡顿${reason}，正在自动纠偏恢复 (${attempt}/${max})…`
    bump()
}

/// 处理 reasonix_halted：自动纠偏达到上限，暂停执行等待用户确认继续或更换策略
function onReasonixHalted(payload: EventPayload): void {
    state.statusNotice = ''
    if (payload.checkpoint !== undefined) state.checkpoint = toCheckpointView(payload.checkpoint)
    const reason = payload.reason ? `（${payload.reason}）` : ''
    state.error = `已触发死循环保护${reason}，自动重试已停止；你可以点击「继续执行」或调整提示词`
    bump()
}

/// 处理 task_checkpoint：实时同步中断恢复检查点
function onTaskCheckpoint(payload: EventPayload): void {
    if (payload.checkpoint !== undefined) {
        state.checkpoint = toCheckpointView(payload.checkpoint)
        bump()
    }
}

/// 处理 mode_changed：后端切换后同步本地开关
function onModeChanged(payload: EventPayload): void {
    const mode = (payload as unknown as { agentMode?: string }).agentMode
    if (mode !== 'chat' && mode !== 'agent') return
    state.mode = mode
    bump()
}

/// 处理 confirm_request：目录信任确认
function onConfirmRequest(payload: EventPayload): void {
    state.confirm = String(payload.message ?? '是否信任当前目录并继续？')
    bump()
}

/**
 * 移除没有任何内容的空助手消息
 */
function dropEmpty(): void {
    const last = state.messages[state.messages.length - 1]
    if (!last || last.role !== 'assistant' || last.isWelcome) return
    if (last.content || last.thinking || last.tools?.length || last.cards?.length || last.failed) return
    state.messages.pop()
}

/**
 * 建立 SSE 连接：只连一次，后续复用
 */
export function connectAgent(): void {
    if (source) return
    const stream = new EventSource('/api/agent/events')
    source = stream

    stream.onopen = () => {
        state.connected = true
        bump()
    }
    stream.onerror = () => {
        state.connected = false
        bump()
    }

    const listen = (name: string, handler: (payload: EventPayload) => void): void => {
        stream.addEventListener(name, (event) => {
            let payload: EventPayload = {}
            try {
                payload = JSON.parse((event as MessageEvent).data) as EventPayload
            } catch {
                payload = {}
            }
            handler(payload)
        })
    }

    listen('hello', () => {
        state.connected = true
        bump()
    })
    listen('turn_start', onTurnStart)
    listen('delta', onDelta)
    listen('thinking_delta', onThinking)
    listen('stream_retry', onStreamRetry)
    listen('reasonix_recovering', onReasonixRecovering)
    listen('reasonix_halted', onReasonixHalted)
    listen('task_checkpoint', onTaskCheckpoint)
    listen('tool_start', onToolStart)
    listen('tool_end', onToolEnd)
    listen('turn_end', onTurnEnd)
    listen('agent_end', onAgentEnd)
    listen('agent_error', onAgentError)
    listen('model_changed', onModelChanged)
    listen('models_changed', onModelsChanged)
    listen('mode_changed', onModeChanged)
    listen('confirm_request', onConfirmRequest)
}

/**
 * 组装外部依赖上下文：只作为结构化 deps 传递给后端瞬态上下文，绝不混入用户输入正文
 */
function buildDepsPayload(refs: AiFileRef[], selections: AiSelectionRef[]) {
    return {
        refs: refs.map(item => ({
            path: refPromptPath(item.path),
            name: item.name,
            kind: item.kind
        })),
        selections: selections.map(item => ({
            path: refPromptPath(item.path),
            name: item.name,
            from: item.from,
            to: item.to,
            code: item.code
        }))
    }
}

/**
 * 去掉欢迎语：当用户发出第一条真实对话时移除欢迎占位消息
 */
function stripWelcome(): void {
    if (state.messages.length === 1 && state.messages[0].isWelcome) {
        state.messages.splice(0, 1)
    }
}

/**
 * 发送消息：交给 pi-agent，回复通过 SSE 流式回来；支持纯附件/纯图片发送
 * 用户正文与外部引用依赖严格分离（text 为纯净输入，deps 走独立字段）
 * @param message 用户输入
 */
export async function sendMessage(message: string): Promise<void> {
    const text = message.trim()
    const refs = [...state.references]
    const selections = [...state.selections]
    const images = [...state.images]
    if ((!text && !refs.length && !selections.length && !images.length) || state.sending || state.busy) return
    const cleanText = text || (images.length ? `已发送 ${images.length} 张图片` : '请查看附加的上下文内容并处理。')
    const deps = buildDepsPayload(refs, selections)

    connectAgent()
    await ensureState()
    stripWelcome()
    resetCapture()
    pushUser(cleanText, { refs, selections, images, rawPrompt: cleanText })
    state.references = []
    state.selections = []
    state.images = []
    startAssistant()
    state.sending = true
    state.error = ''
    state.statusNotice = ''
    bump()

    try {
        await post('/agent/prompt', {
            text: cleanText,
            deps,
            mode: state.mode,
            imagePaths: images.map(item => item.path),
            // 视觉模型才带二进制；纯文本模型由后端降级为路径说明，避免无谓的大请求
            images: state.vision
                ? images.map(item => ({
                    data: item.dataUrl.split(',')[1] ?? '',
                    mimeType: item.dataUrl.slice(5, item.dataUrl.indexOf(';'))
                }))
                : []
        })
    } catch (error) {
        failRun(error)
    }
}

/**
 * 续接被中断的未完成任务：基于服务端 TaskCheckpoint 恢复进度，不再重复已完成步骤
 */
export async function continueTask(hint?: string): Promise<void> {
    if (state.sending || state.busy) return
    connectAgent()
    await ensureState()
    stripWelcome()
    resetCapture()
    startAssistant()
    state.sending = true
    state.error = ''
    state.statusNotice = '正在恢复中断任务进度…'
    bump()

    try {
        await post('/agent/continue', {
            text: hint?.trim() || '继续执行未完成的任务',
            mode: state.mode
        })
    } catch (error) {
        failRun(error)
    }
}

export function dismissCheckpoint(): void {
    state.checkpoint = null
    bump()
}

/**
 * 停止当前一轮：通知 agent 中断，收尾仍走 agent_end
 */
export async function stopRun(): Promise<void> {
    if (!state.sending && !state.busy) return
    try {
        await post('/agent/abort', {})
    } catch (error) {
        state.error = error instanceof Error ? error.message : '停止失败'
        bump()
    }
}

/**
 * 引用文件或目录到输入框：胶囊只显示名称
 * @param path 工作区节点 key
 * @param name 显示名，缺省取路径末段
 * @param kind 节点类型，缺省为文件
 */
export function addReference(path: string, name?: string, kind: 'file' | 'folder' = 'file'): void {
    if (!path || state.references.some(item => item.path === path)) return
    state.references = [...state.references, {
        path,
        name: name || path.split('/').pop() || path,
        kind
    }]
    bump()
}

/**
 * 移除已引用的文件
 * @param path 工作区文件 key
 */
export function removeReference(path: string): void {
    state.references = state.references.filter(item => item.path !== path)
    bump()
}

/**
 * 添加编辑器框选的代码片段
 * @param input 片段信息
 */
export function addSelectionRef(input: { path: string; name: string; from: number; to: number; code: string }): void {
    const trimmed = input.code.replace(/\s+$/, '')
    if (!trimmed.trim()) return
    const exists = state.selections.some(item => item.path === input.path && item.from === input.from && item.to === input.to)
    if (exists) return
    const selection: AiSelectionRef = {
        id: nextId(),
        path: input.path,
        name: input.name || input.path.split('/').pop() || input.path,
        from: input.from,
        to: input.to,
        code: trimmed
    }
    state.selections = [...state.selections, selection]
    bump()
}

/**
 * 移除代码片段引用
 * @param id 片段标识
 */
export function removeSelection(id: string): void {
    state.selections = state.selections.filter(item => item.id !== id)
    bump()
}

/**
 * 读取文件为 dataURL
 * @param file 图片文件
 * @returns dataURL
 */
function readAsDataUrl(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result ?? ''))
        reader.onerror = () => reject(new Error('读取图片失败'))
        reader.readAsDataURL(file)
    })
}

/**
 * 上传图片：校验类型与体积后落盘，成功后加入待发送列表
 * @param files 文件选择器给出的文件
 * @returns 是否至少成功一张
 */
export async function attachImages(files: FileList | File[]): Promise<boolean> {
    const list = Array.from(files)
    if (!list.length) return false
    if (state.images.length + list.length > MAX_IMAGES) {
        state.error = `一条消息最多 ${MAX_IMAGES} 张图片`
        bump()
        return false
    }
    state.uploading = true
    bump()
    let added = 0

    for (const file of list) {
        if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type)) {
            state.error = `不支持的图片类型：${file.name}`
            continue
        }
        if (file.size > MAX_IMAGE_BYTES) {
            state.error = `图片超过 8MB：${file.name}`
            continue
        }
        try {
            const dataUrl = await readAsDataUrl(file)
            const result = await post<{ path: string; url: string; name: string; size: number }>('/upload', {
                name: file.name,
                dataUrl
            })
            state.images = [...state.images, {
                id: nextId(),
                name: file.name,
                path: result.path,
                url: result.url,
                dataUrl,
                size: result.size
            }]
            added += 1
        } catch (error) {
            state.error = error instanceof Error ? error.message : `上传失败：${file.name}`
        }
    }

    state.uploading = false
    bump()
    return added > 0
}

/**
 * 移除待发送图片
 * @param id 图片标识
 */
export function removeImage(id: string): void {
    state.images = state.images.filter(item => item.id !== id)
    bump()
}

/**
 * 请求失败：就地标记当前助手消息
 * @param error 错误
 */
function failRun(error: unknown): void {
    const text = error instanceof Error ? error.message : String(error)
    state.sending = false
    state.busy = false
    state.error = text
    const message = state.messages.find(item => item.id === activeAssistant)
    if (message) {
        message.streaming = false
        message.failed = true
        message.content = message.content || `请求失败：${text}`
    }
    activeAssistant = ''
    bump()
}

/**
 * 重新生成：撤回该条助手回复及之后的内容，按上一条用户输入重发
 * @param messageId 助手消息标识
 */
export async function regenerateMessage(messageId: string): Promise<void> {
    if (state.sending || state.busy) return
    const index = state.messages.findIndex(item => item.id === messageId)
    if (index < 1) return
    if (state.messages[index].role !== 'assistant') return
    let userIndex = index - 1
    while (userIndex >= 0 && state.messages[userIndex].role !== 'user') userIndex -= 1
    if (userIndex < 0) return

    await ensureState()
    const user = state.messages[userIndex]
    const seq = typeof user.seq === 'number' ? user.seq : 0
    const cleanText = (user.rawPrompt || user.content).trim()
    const deps = buildDepsPayload(user.refs ?? [], user.selections ?? [])
    const images = user.images ?? []
    dropCards(state.messages.slice(userIndex + 1))
    state.messages.splice(userIndex + 1)
    resetCapture()
    startAssistant()
    state.sending = true
    state.error = ''
    state.statusNotice = ''
    bump()
    try {
        await post('/agent/rewind', {
            seq,
            text: cleanText,
            deps,
            mode: state.mode,
            imagePaths: images.map(item => item.path),
            images: state.vision
                ? images
                    .filter(item => Boolean(item.dataUrl))
                    .map(item => ({
                        data: item.dataUrl.split(',')[1] ?? '',
                        mimeType: item.dataUrl.slice(5, item.dataUrl.indexOf(';'))
                    }))
                : []
        })
    } catch (error) {
        failRun(error)
    }
}

/**
 * 编辑后重新生成：撤回该条用户消息，按新内容重发并保留原有上下文引用
 * @param messageId 用户消息标识
 * @param content 编辑后的正文
 */
export async function regenerateEdited(messageId: string, content: string): Promise<void> {
    if (state.sending || state.busy) return
    const text = content.trim()
    if (!text) return
    const index = state.messages.findIndex(item => item.id === messageId)
    if (index < 0) return
    const user = state.messages[index]
    if (user.role !== 'user') return

    await ensureState()
    const seq = typeof user.seq === 'number' ? user.seq : 0
    const deps = buildDepsPayload(user.refs ?? [], user.selections ?? [])
    const images = user.images ?? []
    dropCards(state.messages.slice(index + 1))
    state.messages.splice(index + 1)
    user.content = text
    user.rawPrompt = text
    user.ts = Date.now()
    resetCapture()
    startAssistant()
    state.sending = true
    state.error = ''
    state.statusNotice = ''
    bump()
    try {
        await post('/agent/rewind', {
            seq,
            text,
            deps,
            mode: state.mode,
            imagePaths: images.map(item => item.path),
            images: state.vision
                ? images
                    .filter(item => Boolean(item.dataUrl))
                    .map(item => ({
                        data: item.dataUrl.split(',')[1] ?? '',
                        mimeType: item.dataUrl.slice(5, item.dataUrl.indexOf(';'))
                    }))
                : []
        })
    } catch (error) {
        failRun(error)
    }
}

/**
 * 删除单条用户轮次或单条助手消息，同步持久化至服务端会话历史
 */
export async function deleteAiMessage(messageId: string): Promise<void> {
    if (state.sending || state.busy) return
    const index = state.messages.findIndex(item => item.id === messageId)
    if (index < 0) return
    const target = state.messages[index]
    if (target.isWelcome) return

    await ensureState()

    if (target.role === 'user') {
        const seq = typeof target.seq === 'number' ? target.seq : -1
        let turnEnd = index + 1
        while (turnEnd < state.messages.length && state.messages[turnEnd].role !== 'user') {
            turnEnd += 1
        }
        const removed = state.messages.slice(index, turnEnd)
        dropCards(removed)
        state.messages.splice(index, turnEnd - index)
        if (!state.messages.length) state.messages.push(makeWelcome())
        bump()

        if (seq >= 0) {
            try {
                const res = await post<{ messages?: SerializedMessage[] }>('/agent/delete', {
                    seq,
                    target: 'turn'
                })
                if (Array.isArray(res.messages)) {
                    syncSeq(res.messages)
                    bump()
                }
            } catch (error) {
                state.error = error instanceof Error ? error.message : '删除消息失败'
                bump()
            }
        }
        return
    }

    // 助手消息：找到所属的用户消息 seq，仅删除该助手回复
    let userIndex = index - 1
    while (userIndex >= 0 && state.messages[userIndex].role !== 'user') userIndex -= 1
    const seq = userIndex >= 0 && typeof state.messages[userIndex].seq === 'number'
        ? state.messages[userIndex].seq!
        : -1

    dropCards([target])
    state.messages.splice(index, 1)
    if (!state.messages.length) state.messages.push(makeWelcome())
    bump()

    if (seq >= 0) {
        try {
            const res = await post<{ messages?: SerializedMessage[] }>('/agent/delete', {
                seq,
                target: 'assistant'
            })
            if (Array.isArray(res.messages)) {
                syncSeq(res.messages)
                bump()
            }
        } catch (error) {
            state.error = error instanceof Error ? error.message : '删除回复失败'
            bump()
        }
    }
}

/**
 * 清空全部对话历史（同步清理后端 session.jsonl）
 */
export async function clearChatHistory(): Promise<void> {
    if (state.sending || state.busy) return
    await ensureState()
    dropCards(state.messages)
    state.messages = [makeWelcome()]
    state.error = ''
    state.searchHits = []
    state.searchQuery = ''
    baseUserSeq = 0
    activeAssistant = ''
    bump()
    try {
        await post('/agent/clear', {})
    } catch (error) {
        state.error = error instanceof Error ? error.message : '清空历史失败'
        bump()
    }
}

/**
 * 找到卡片对应的最新前后文本：优先待确认版本，其次卡片记录
 * @param path 文件 key
 * @param card 卡片
 * @returns 前后文本
 */
function resolveCardText(path: string, card: AiCard): { before: string; after: string } {
    const staged = readStagedEdits().find(item => item.path === path)
    if (staged) return { before: staged.before, after: staged.after }
    return { before: card.before, after: card.after }
}

/**
 * 打开改动 diff：内容区展示原文与当前代码的并排差异
 * @param messageId 消息标识
 * @param path 文件 key
 */
export function openCardDiff(messageId: string, path: string): void {
    const card = state.messages.find(item => item.id === messageId)?.cards?.find(item => item.path === path)
    if (!card) return
    const text = resolveCardText(path, card)
    openDiffTab({ path, title: card.title, before: text.before, after: text.after })
}

/**
 * 应用单个文件的改动：已暂存的直接确认落盘；待应用/已取消/已回滚的重新暂存进编辑器等待顶部二次确认
 * @param messageId 消息标识
 * @param path 文件 key
 */
export async function applyChange(messageId: string, path: string): Promise<void> {
    const card = state.messages.find(item => item.id === messageId)?.cards?.find(item => item.path === path)
    if (!card || card.status === 'applied') return

    const staged = readStagedEdits().find(item => item.path === path)
    if (staged) {
        await applyStagedEdit(path)
        closeDiffTab(path)
        setCardStatus(messageId, path, 'applied')
        return
    }

    let node = findWorkspaceNode(path)
    if (!node) {
        await refreshWorkspace()
        node = findWorkspaceNode(path)
    }
    if (!node) {
        card.status = 'discarded'
        bump()
        return
    }
    await openEditorFile(node)
    ContentRegistry.activate?.(path)
    stageEditorText({
        path,
        title: node.name,
        before: card.before,
        after: card.after,
        onApply: () => setCardStatus(messageId, path, 'applied'),
        onDiscard: () => {
            void removeCreatedFile(path, !!card.created)
            setCardStatus(messageId, path, 'discarded')
        }
    })
    card.status = 'staged'
    bump()
}

/**
 * 将 AI 回复中的代码块智能局部应用到指定目标文件；
 * 支持懒加载未展开的深层路径解析、Diff/行号/省略分段/声明符号块/框选局部替换，避免误删整文件
 */
export async function applyCodeBlockToTarget(
    block: ParsedCodeBlock,
    explicitTargetPath?: string,
    forceFullReplace = false
): Promise<{
    ok: boolean
    needsPicker?: boolean
    canForceFull?: boolean
    path?: string
    mode?: string
    error?: string
}> {
    const rawTarget = explicitTargetPath?.trim() || block.targetPath.trim()
    if (!rawTarget) {
        const active = readActiveDocument()
        if (!active) return { ok: false, needsPicker: true }
        const sel = readEditorSelection(active.key)
        if (forceFullReplace) {
            if (stageCodeToActiveEditor(block.text)) return { ok: true, path: active.key, mode: 'full' }
            return { ok: false, needsPicker: true }
        }
        const patch = applyCodeBlockToBaseline(active.text, block, sel)
        if (!patch.ok) {
            return { ok: false, canForceFull: patch.canForceFull, path: active.key, error: patch.reason }
        }
        if (stageCodeToActiveEditor(patch.text)) {
            return { ok: true, path: active.key, mode: patch.mode }
        }
        return { ok: false, needsPicker: true }
    }

    let key = resolveWorkspaceKey(rawTarget)
    let node = key ? findWorkspaceNode(key) : null
    let created = false

    if (!node && key) {
        try {
            const file = await readFileContent(key)
            node = {
                key: file.path,
                name: file.path.split('/').pop() || file.path,
                kind: 'file',
                ext: file.ext
            }
            key = file.path
        } catch {
            node = null
        }
    }

    // 懒加载未展开子目录或仅写了文件名的引用，先向服务端解析真实路径，避免重复新建同名文件
    if (!node) {
        const resolved = await resolveWorkspaceFile(rawTarget)
        if (resolved) {
            key = resolved.key
            node = { key: resolved.key, name: resolved.name, kind: 'file', ext: resolved.ext }
        }
    }

    if (!node) {
        if (!key) return { ok: false, error: '无法解析目标文件路径' }
        const lastSlash = key.lastIndexOf('/')
        const parentKey = lastSlash > 0 ? key.slice(0, lastSlash) : ''
        const name = lastSlash > 0 ? key.slice(lastSlash + 1) : key
        if (!parentKey || !name) {
            return { ok: false, error: `目标路径不存在且无法自动创建：${rawTarget}` }
        }
        try {
            node = await createEntry({ parent: parentKey, name, kind: 'file' })
            created = true
        } catch (err) {
            return {
                ok: false,
                error: err instanceof Error ? err.message : `创建目标文件失败：${rawTarget}`
            }
        }
    }

    if (node.kind !== 'file') {
        return { ok: false, error: `${node.name} 是目录，无法应用代码` }
    }

    await openEditorFile(node)
    ContentRegistry.activate?.(node.key)
    const baseline = readDraft(node.key)
    const sel = readEditorSelection(node.key)

    let nextText = block.text
    let mode = 'full'
    if (!forceFullReplace) {
        const patch = applyCodeBlockToBaseline(baseline, block, sel)
        if (!patch.ok) {
            return {
                ok: false,
                canForceFull: patch.canForceFull,
                path: node.key,
                error: patch.reason
            }
        }
        nextText = patch.text
        mode = patch.mode
    }

    stageEditorText({
        path: node.key,
        title: node.name,
        before: baseline,
        after: nextText,
        onDiscard: created ? () => void removeCreatedFile(node!.key, true) : undefined
    })

    return { ok: true, path: node.key, mode }
}

/// 缓存异步拉取到的全工作区文件列表，供未全量展开时的应用路径选择器使用
let remoteCandidateFiles: string[] = []

export async function refreshTargetFileCandidates(): Promise<string[]> {
    try {
        const workspace = readWorkspace()
        const rootKey = workspace?.rootKey || ''
        const files = await fetchWorkspaceFileList(800)
        remoteCandidateFiles = files
            .map(f => (rootKey && f.key.startsWith(`${rootKey}/`) ? f.key.slice(rootKey.length + 1) : f.key))
            .sort()
        bump()
    } catch {
        // 忽略网络错误，回落已索引列表
    }
    return listTargetFileCandidates()
}

/**
 * 列出可选工作区相对文件路径（合并本地已索引文件与服务端懒加载目录文件）
 */
export function listTargetFileCandidates(): string[] {
    const workspace = readWorkspace()
    const rootKey = workspace?.rootKey || ''
    const merged = new Set<string>(remoteCandidateFiles)
    for (const node of listIndexedFiles()) {
        merged.add(rootKey && node.key.startsWith(`${rootKey}/`) ? node.key.slice(rootKey.length + 1) : node.key)
    }
    return [...merged].sort()
}

/**
 * 打开代码引用位置：支持 file:line-line 等形式直接定位到编辑器内容区
 */
export async function openAiFileLocation(
    rawPath: string,
    startLine?: number,
    endLine?: number
): Promise<boolean> {
    return openFileAtLocation(rawPath, startLine, endLine)
}

function fenceForText(text: string): string {
    let maxRun = 2
    for (const match of text.matchAll(/`+/g)) {
        if (match[0].length > maxRun) maxRun = match[0].length
    }
    return '`'.repeat(Math.max(3, maxRun + 1))
}

function buildLocalChatMarkdown(): string {
    const lines: string[] = [
        '# AI 助手对话记录',
        `> 导出时间：${new Date().toLocaleString('zh-CN', { hour12: false })}`,
        `> 模式：${state.mode} | 模型：${state.model || state.modelId || '默认'}`,
        ''
    ]
    for (const msg of state.messages) {
        if (msg.isWelcome) continue
        const timeStr = new Date(msg.ts).toLocaleString('zh-CN', { hour12: false })
        const roleLabel = msg.role === 'user' ? '用户' : 'AI 助手'
        lines.push(`## ${roleLabel}（${timeStr}）`, '')
        if (msg.refs?.length) {
            lines.push(`引用文件：${msg.refs.map(r => `\`${r.path}\``).join('、')}`, '')
        }
        if (msg.selections?.length) {
            lines.push(`引用代码片段：${msg.selections.map(s => `\`${s.path}:${s.from}-${s.to}\``).join('、')}`, '')
        }
        if (msg.thinking) {
            const fence = fenceForText(msg.thinking)
            lines.push(`<details>\n<summary>思考过程</summary>\n\n${fence}text\n${msg.thinking.trim()}\n${fence}\n\n</details>`, '')
        }
        if (msg.tools?.length) {
            lines.push(msg.tools.map(t => `- 工具 \`${t.name}\` ${t.summary ? `(${t.summary})` : ''} [${t.status}]`).join('\n'), '')
        }
        if (msg.content) lines.push(msg.content, '')
        if (msg.cards?.length) {
            lines.push(`涉及改动文件：${msg.cards.map(c => `\`${c.path}\` (+${c.added}/-${c.removed}, ${c.status})`).join('、')}`, '')
        }
    }
    return lines.join('\n')
}

function triggerFileDownload(filename: string, content: string, mimeType: string): void {
    const blob = new Blob([content], { type: mimeType })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = filename
    anchor.style.display = 'none'
    document.body.appendChild(anchor)
    anchor.click()
    document.body.removeChild(anchor)
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

/**
 * 导出对话历史为 Markdown 或 JSON 文件：优先复用本地富上下文（含引用胶囊与卡片），并同步回退后端导出
 */
export async function exportChatHistory(format: 'md' | 'json' = 'md'): Promise<boolean> {
    if (!baseReady) {
        await ensureState().catch(() => undefined)
    }
    const realMessages = state.messages.filter(m => !m.isWelcome)
    let serverData: { markdown?: string; messages?: unknown[] } | null = null
    if (!realMessages.length || format === 'json') {
        try {
            serverData = await get<{ markdown?: string; messages?: unknown[] }>('/agent/export')
        } catch {
            serverData = null
        }
    }

    if (!realMessages.length && !serverData?.messages?.length && !serverData?.markdown) {
        return false
    }

    const now = new Date()
    const pad = (n: number) => String(n).padStart(2, '0')
    const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`

    if (format === 'json') {
        const payload = {
            exportedAt: now.toISOString(),
            mode: state.mode,
            model: state.model || state.modelId,
            messages: realMessages.length ? realMessages : (serverData?.messages ?? [])
        }
        triggerFileDownload(`ai-chat-${stamp}.json`, JSON.stringify(payload, null, 2), 'application/json;charset=utf-8')
        return true
    }

    const md = realMessages.length ? buildLocalChatMarkdown() : (serverData?.markdown || '')
    if (!md.trim()) return false
    triggerFileDownload(`ai-chat-${stamp}.md`, md, 'text/markdown;charset=utf-8')
    return true
}

/**
 * 将 AI 回复中的代码块应用到当前编辑器并进入顶部二次确认
 * @param code 代码块全文
 * @returns 是否找到激活的编辑器文档
 */
export function applyCodeSnippetToEditor(code: string): boolean {
    return stageCodeToActiveEditor(code)
}

/**
 * 放弃改动：已暂存的回滚编辑器，未暂存的只更新卡片状态
 * @param messageId 消息标识
 * @param path 文件 key
 */
export function discardChange(messageId: string, path: string): void {
    const staged = readStagedEdits().find(item => item.path === path)
    if (staged) discardStagedEdit(path)
    closeDiffTab(path)
    setCardStatus(messageId, path, 'discarded')
}

/**
 * 全部应用：顶部确认条与面板共用
 * @returns 应用的文件数
 */
export async function applyAllChanges(): Promise<number> {
    const staged = readStagedEdits()
    let applied = 0
    for (const item of staged) {
        await applyStagedEdit(item.path)
        const message = state.messages.find(msg => msg.cards?.some(card => card.path === item.path))
        const card = message?.cards?.find(entry => entry.path === item.path)
        if (card) card.status = 'applied'
        closeDiffTab(item.path)
        applied += 1
    }
    bump()
    return applied
}

/**
 * 全部取消：恢复所有文件的基线
 * @returns 取消的文件数
 */
export function discardAllChanges(): number {
    const staged = readStagedEdits()
    let discarded = 0
    for (const item of staged) {
        discardStagedEdit(item.path)
        closeDiffTab(item.path)
        const message = state.messages.find(msg => msg.cards?.some(card => card.path === item.path))
        const card = message?.cards?.find(entry => entry.path === item.path)
        if (card) card.status = 'discarded'
        discarded += 1
    }
    bump()
    return discarded
}

/**
 * 切换大模型或思考等级：通过 configId 精准区分同名同 id 的自定义模型配置
 * @param modelSelection 目标 configId 或模型 id，可只切等级
 * @param thinkingLevel 思考等级
 */
export async function setModel(modelSelection?: string, thinkingLevel?: string): Promise<void> {
    try {
        const found = modelSelection
            ? (state.availableModels.find(item => item.configId && item.configId === modelSelection)
                ?? state.availableModels.find(item => item.id === modelSelection))
            : undefined
        const res = await post<{ ok?: boolean; modelId?: string; configId?: string; thinkingLevel?: string }>('/agent/model', {
            configId: found?.configId ?? modelSelection,
            provider: found?.provider,
            modelId: found?.id ?? modelSelection,
            thinkingLevel
        })
        if (found || modelSelection) {
            state.modelId = res.modelId ?? found?.id ?? modelSelection ?? state.modelId
            state.modelConfigId = res.configId ?? found?.configId ?? modelSelection ?? state.modelConfigId
            if (found) {
                state.model = found.name
                if (typeof found.vision === 'boolean') state.vision = found.vision
            }
        }
        if (thinkingLevel) state.thinkingLevel = res.thinkingLevel ?? thinkingLevel
        bump()
    } catch (error) {
        state.error = error instanceof Error ? error.message : '切换模型失败'
        bump()
    }
}

/**
 * 回应目录信任确认
 * @param ok 是否允许
 */
export async function resolveConfirm(ok: boolean): Promise<void> {
    state.confirm = ''
    bump()
    try {
        await post('/agent/confirm', { ok })
    } catch {
        // 确认失败时由后续事件兜底
    }
}

/**
 * 清除顶部错误提示
 */
export function dismissError(): void {
    state.error = ''
    bump()
}

/**
 * 打开 / 关闭上下文搜索
 * @param open 目标状态，缺省取反
 */
export function toggleSearch(open?: boolean): void {
    state.searchOpen = open ?? !state.searchOpen
    if (!state.searchOpen) {
        state.searchQuery = ''
        state.searchHits = []
    }
    bump()
}

/**
 * 搜索会话内容：消息正文、思考过程、工具摘要与改动文件名
 * @param query 关键词
 */
export function setSearchQuery(query: string): void {
    state.searchQuery = query
    const keyword = query.trim().toLowerCase()
    if (!keyword) {
        state.searchHits = []
        bump()
        return
    }

    const hits: AiSearchHit[] = []
    const push = (message: AiMessage, field: AiSearchHit['field'], text: string): void => {
        if (hits.length >= MAX_HITS) return
        const index = text.toLowerCase().indexOf(keyword)
        if (index < 0) return
        const start = Math.max(0, index - 24)
        const end = Math.min(text.length, index + keyword.length + 48)
        hits.push({
            id: `${message.id}-${field}-${hits.length}`,
            messageId: message.id,
            role: message.role,
            field,
            snippet: `${start > 0 ? '…' : ''}${text.slice(start, end).replace(/\n/g, ' ')}${end < text.length ? '…' : ''}`
        })
    }

    for (const message of state.messages) {
        push(message, '消息', message.content)
        if (message.thinking) push(message, '思考', message.thinking)
        message.tools?.forEach(tool => push(message, '工具', `${tool.name} ${tool.summary}`))
        message.cards?.forEach(card => push(message, '文件', card.path))
    }
    state.searchHits = hits
    bump()
}

/**
 * 跳到某条消息并高亮：关闭搜索面板，触发滚动
 * @param messageId 消息标识
 */
export function focusMessage(messageId: string): void {
    state.searchOpen = false
    state.searchQuery = ''
    state.searchHits = []
    state.focusId = messageId
    state.focusNonce += 1
    bump()
}

/**
 * 读取面板快照：渲染期读取 revision 即建立订阅，配合 useAutoRef 使用
 * @returns 消息列表、发送中标记、模式与模型信息
 */
export function readAiChat(): AiChatView {
    Number(state.revision)
    return {
        messages: state.messages,
        sending: state.sending || state.busy,
        mode: state.mode,
        connected: state.connected,
        error: state.error,
        statusNotice: state.statusNotice,
        confirm: state.confirm,
        checkpoint: state.checkpoint,
        model: state.model,
        modelId: state.modelId,
        modelConfigId: state.modelConfigId,
        availableModels: state.availableModels,
        thinkingLevel: state.thinkingLevel,
        vision: state.vision,
        references: state.references,
        selections: state.selections,
        images: state.images,
        uploading: state.uploading,
        searchOpen: state.searchOpen,
        searchQuery: state.searchQuery,
        searchHits: state.searchHits,
        focusId: state.focusId,
        focusNonce: state.focusNonce,
        hydratedNonce: state.hydratedNonce
    }
}
