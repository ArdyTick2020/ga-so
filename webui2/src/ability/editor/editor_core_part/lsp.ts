/**--------------------------------------------
 * @author lyf
 * @since 2026-11-25
 * @description 编辑器 LSP 补全源：随键入请求 /api/lsp/complete，支持并发中止、成员访问与语义排序
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

import type { Completion, CompletionContext, CompletionResult } from '@codemirror/autocomplete'
import { post } from '@/ability/core/request'

/// 单次请求的字符上限：超过则不发送全文，交给后端读磁盘，避免每键几百 KB 上行
const MAX_CONTENT = 200_000

/// 结果缓存：包含上下文片段，防止同位置不同前缀/成员表达式误命中旧缓存
let cached: { key: string; items: Completion[]; hasItems: boolean } | null = null

/// 后端补全响应
interface LspResponse {
    items: Array<{
        label: string
        insertText?: string
        kind: string
        detail?: string
        documentation?: string
    }>
    prefix: string
}

/// 后端 kind → CodeMirror 展示类型
const TYPE_BY_KIND: Record<string, string> = {
    function: 'function',
    method: 'method',
    class: 'class',
    interface: 'interface',
    variable: 'variable',
    constant: 'constant',
    keyword: 'keyword',
    field: 'property',
    property: 'property',
    module: 'namespace',
    snippet: 'text'
}

/**
 * 补全源工厂
 * @param docKey 文档 key，供后端定位符号作用域
 * @param ext 扩展名，供后端选择语言关键字
 * @returns CodeMirror 补全源
 */
export function createLspSource(docKey: string, ext?: string) {
    let activeController: AbortController | null = null

    return async (context: CompletionContext): Promise<CompletionResult | null> => {
        const line = context.state.doc.lineAt(context.pos)
        const before = context.state.sliceDoc(line.from, context.pos)
        const word = /([A-Za-z_$@][A-Za-z0-9_$]*)$/.exec(before)?.[1] ?? ''
        const exprBeforeWord = before.slice(0, before.length - word.length)
        const member = /\.\s*$/.test(exprBeforeWord)

        // 空前缀只在成员访问（点号后）与主动触发（Ctrl+Space）时请求，避免每次回车都弹窗
        if (!word && !member && !context.explicit) return null

        const tailContext = before.slice(-64)
        const key = `${docKey}|${ext ?? ''}|${tailContext}|${context.pos}|${context.state.doc.length}`
        if (cached?.key === key && cached.hasItems) {
            return {
                from: context.pos - word.length,
                options: cached.items,
                validFor: /^[A-Za-z0-9_$]*$/
            }
        }

        // 中止上一次尚在飞行的 LSP 请求，避免慢响应覆盖新输入
        activeController?.abort()
        const controller = new AbortController()
        activeController = controller
        context.addEventListener('abort', () => controller.abort(), { onDocChange: true })

        const doc = context.state.doc
        const payload = {
            path: docKey,
            content: doc.length <= MAX_CONTENT ? doc.toString() : undefined,
            line: line.number,
            column: context.pos - line.from + 1
        }

        try {
            const result = await post<LspResponse>('/lsp/complete', payload, { signal: controller.signal })
            if (controller.signal.aborted || context.aborted) return null
            const items: Completion[] = result.items.map(item => ({
                label: item.label,
                apply: item.insertText ?? item.label,
                type: TYPE_BY_KIND[item.kind] ?? 'text',
                detail: item.detail,
                info: item.documentation,
                boost: item.kind === 'keyword' ? -10 : 0
            }))
            cached = { key, items, hasItems: items.length > 0 }
            const from = context.pos - (typeof result.prefix === 'string' ? result.prefix.length : word.length)
            return items.length
                ? {
                    from,
                    options: items,
                    // 仅在存在候选时允许 CodeMirror 本地快速过滤；空结果不锁死 validFor
                    validFor: /^[A-Za-z0-9_$]*$/
                }
                : { from, options: [] }
        } catch {
            return null
        } finally {
            if (activeController === controller) activeController = null
        }
    }
}

/**
 * 清空补全缓存：切换文件或后端重启后调用
 */
export function clearLspCache(): void {
    cached = null
}

/// 供调试与测试读取
export function lspCacheKey(): string {
    return cached?.key ?? ''
}
