/**--------------------------------------------
 * @author lyf
 * @since 2026-11-25
 * @description 编辑器交互事件总线：编辑器 / 资源管理器与 AI 面板之间的单向通知
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

/// 添加到对话的代码片段
export interface SelectionPayload {
    path: string
    name: string
    from: number
    to: number
    code: string
}

/// 添加到对话的文件或目录
export interface ReferencePayload {
    path: string
    name: string
    kind: 'file' | 'folder'
}

/// 订阅者集合：模块内部单例，不做持久化
const selectionHandlers = new Set<(payload: SelectionPayload) => void>()
const referenceHandlers = new Set<(payload: ReferencePayload) => void>()

/**
 * 订阅「代码片段加入对话」
 * @param handler 处理函数
 * @returns 取消订阅
 */
export function onSelectionToChat(handler: (payload: SelectionPayload) => void): () => void {
    selectionHandlers.add(handler)
    return () => selectionHandlers.delete(handler)
}

/**
 * 广播「代码片段加入对话」
 * @param payload 片段信息
 */
export function emitSelectionToChat(payload: SelectionPayload): void {
    selectionHandlers.forEach(handler => handler(payload))
}

/**
 * 订阅「文件 / 目录加入对话」
 * @param handler 处理函数
 * @returns 取消订阅
 */
export function onReferenceToChat(handler: (payload: ReferencePayload) => void): () => void {
    referenceHandlers.add(handler)
    return () => referenceHandlers.delete(handler)
}

/**
 * 广播「文件 / 目录加入对话」
 * @param payload 引用信息
 */
export function emitReferenceToChat(payload: ReferencePayload): void {
    referenceHandlers.forEach(handler => handler(payload))
}
