/**--------------------------------------------
 * @author lyf
 * @since 2026-11-22
 * @description AI 侧栏类型契约：消息、工具、diff 行、改动卡片、引用胶囊与搜索命中
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

import type { DiffLine } from '../shared/diff'

/// 对话模式：agent 可直接改编辑器，chat 只读不改文件
export type AiMode = 'agent' | 'chat'

/// 改动状态：写入编辑器待确认 / 待应用 / 已应用 / 已放弃 / 已自动回滚
export type ChangeStatus = 'staged' | 'pending' | 'applied' | 'discarded' | 'reverted'

/// 工具执行状态
export type ToolStatus = 'running' | 'done' | 'error'

/**
 * 一次工具调用
 * - {@link summary} 目标文件或命令等简短说明
 * - {@link durationMs} 执行耗时，完成后才有
 */
export interface AiTool {
    id: string
    name: string
    summary: string
    status: ToolStatus
    durationMs?: number
    /** 开始时间：与压缩记录一起按时间排序展示 */
    at?: number
}

/**
 * 一次自动上下文压缩
 * - {@link kind} summary=生成摘要，prune=裁剪旧消息
 * - {@link pruned} 被压缩掉的消息条数
 * - {@link ratio} 触发时的上下文占用比例
 */
export interface AiCompaction {
    id: string
    kind: 'summary' | 'prune'
    pruned: number
    ratio: number
    durationMs?: number
    at: number
}

/**
 * 单文件的改动卡片
 * - {@link before} 工具执行前全文，应用 / 回滚时使用
 * - {@link after} 工具执行后全文
 * - {@link diff} 前端算出的行级差异（含上下文折叠）
 * - {@link created} 是否新建文件：取消时直接删除
 * - {@link added} 新增行数
 * - {@link removed} 删除行数
 */
export interface AiCard {
    path: string
    title: string
    before: string
    after: string
    diff: DiffLine[]
    status: ChangeStatus
    created?: boolean
    added: number
    removed: number
}

/// 本轮改动的汇总：顶部「N 个文件」与消息头部共用
export interface AiChangeSummary {
    files: number
    added: number
    removed: number
}

/**
 * 会话消息
 * - {@link ts} 消息时间戳，用于显示发送时间
 * - {@link seq} 用户消息在 agent 会话里的序号，撤回时使用
 * - {@link streaming} 是否仍在流式输出
 * - {@link thinking} 本轮的思考过程，推理模型才有
 * - {@link refs} 用户消息引用的文件 / 目录
 * - {@link selections} 用户消息引用的代码片段
 * - {@link images} 用户上传的图片
 * - {@link tools} 本轮执行过的工具
 * - {@link cards} 本轮产生的文件改动
 * - {@link summary} 本轮改动汇总
 */
export interface AiMessage {
    id: string
    role: 'user' | 'assistant'
    content: string
    rawPrompt?: string
    isWelcome?: boolean
    ts: number
    seq?: number
    failed?: boolean
    /** 系统提示（如上下文溢出被截断），以红字显示在气泡底部 */
    notice?: string
    streaming?: boolean
    thinking?: string
    refs?: AiFileRef[]
    selections?: AiSelectionRef[]
    images?: AiImageRef[]
    tools?: AiTool[]
    /** 本轮自动上下文压缩记录，和工具行一起按时间展示 */
    compactions?: AiCompaction[]
    cards?: AiCard[]
    summary?: AiChangeSummary
}

/// 引用到对话里的文件或目录：胶囊只显示 name，完整路径放 title 与发送内容
export interface AiFileRef {
    path: string
    name: string
    kind: 'file' | 'folder'
}

/// 从编辑器框选添加的代码片段：胶囊显示「文件:行号」，发送时拼成代码块
export interface AiSelectionRef {
    id: string
    path: string
    name: string
    from: number
    to: number
    code: string
}

/// 已上传的图片：url 供缩略图，path 供模型引用
export interface AiImageRef {
    id: string
    name: string
    path: string
    url: string
    dataUrl: string
    size: number
}

/// 可切换的大模型
export interface AiModelOption {
    id: string
    name: string
    provider?: string
    custom?: boolean
    vision?: boolean
}

/// 上下文搜索命中：按消息定位，点击后滚动并高亮
export interface AiSearchHit {
    id: string
    messageId: string
    role: 'user' | 'assistant'
    field: '消息' | '思考' | '工具' | '文件'
    snippet: string
}

/// 面板快照：模板只读这里的数据
export interface AiChatView {
    messages: AiMessage[]
    sending: boolean
    mode: AiMode
    connected: boolean
    error: string
    confirm: string
    model: string
    modelId: string
    availableModels: AiModelOption[]
    thinkingLevel: string
    vision: boolean
    references: AiFileRef[]
    selections: AiSelectionRef[]
    images: AiImageRef[]
    uploading: boolean
    searchOpen: boolean
    searchQuery: string
    searchHits: AiSearchHit[]
    focusId: string
    focusNonce: number
}
