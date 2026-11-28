/**--------------------------------------------
 * @author lyf
 * @since 2026-11-25
 * @description 编辑器 LSP 补全源：随键入请求 /api/lsp/complete，返回符号 / 关键字候选
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

import type { Completion, CompletionContext, CompletionResult } from '@codemirror/autocomplete'
import { post } from '@/ability/core/request'

/// 单次请求的字符上限：超过则不发送全文，交给后端读磁盘，避免每键几百 KB 上行
const MAX_CONTENT = 200_000

/// 结果缓存：同一文件同一前缀同一位置只请求一次，防止重复触发
let cached: { key: string; items: Completion[] } | null = null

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
    return async (context: CompletionContext): Promise<CompletionResult | null> => {
        const line = context.state.doc.lineAt(context.pos)
        const before = context.state.sliceDoc(line.from, context.pos)
        const word = /([A-Za-z_$@][A-Za-z0-9_$]*)$/.exec(before)?.[1] ?? ''
        const member = /[.)\]]\s*$/.test(before.slice(0, before.length - word.length))

        // 空前缀只在成员访问与主动触发（Ctrl+Space）时请求，避免每次回车都弹窗
        if (!word && !member && !context.explicit) return null

        const key = `${docKey}|${ext ?? ''}|${word}|${context.pos}|${context.state.doc.length}`
        if (cached?.key === key) {
            return { from: context.pos - word.length, options: cached.items, validFor: /^[\w$@]*$/ }
        }

        const doc = context.state.doc
        const payload = {
            path: docKey,
            content: doc.length <= MAX_CONTENT ? doc.toString() : undefined,
            line: line.number,
            column: context.pos - line.from + 1
        }

        try {
            const result = await post<LspResponse>('/lsp/complete', payload)
            const items: Completion[] = result.items.map(item => ({
                label: item.label,
                apply: item.insertText ?? item.label,
                type: TYPE_BY_KIND[item.kind] ?? 'text',
                detail: item.detail,
                info: item.documentation,
                boost: item.kind === 'keyword' ? -10 : 0
            }))
            cached = { key, items }
            return {
                from: context.pos - (result.prefix?.length ?? word.length),
                options: items,
                // 继续键入字母时不再重新请求，由 CodeMirror 本地过滤已拿到的候选
                validFor: /^[\w$@]*$/
            }
        } catch {
            return null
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
