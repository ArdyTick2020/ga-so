/**--------------------------------------------
 * @author lyf
 * @since 2026-11-25
 * @description 编辑器 LSP 补全源：高速非阻塞 /api/lsp/complete + 并发中止 + 超时本地兜底
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

import type { Completion, CompletionContext, CompletionResult } from '@codemirror/autocomplete'
import { post } from '@/ability/core/request'

/// 单次请求的字符上限：超过则只发局部窗口给后端，避免几百 KB 大文件每次按键序列化卡顿
const MAX_CONTENT = 160_000

/// 单次 LSP 请求超时（ms）：超时立即退回本地补全，杜绝弹窗长时间无响应
const LSP_TIMEOUT_MS = 2000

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

const JS_KEYWORDS = [
    'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'default', 'delete',
    'else', 'enum', 'export', 'extends', 'false', 'finally', 'for', 'from', 'function', 'if',
    'implements', 'import', 'in', 'instanceof', 'interface', 'let', 'new', 'null', 'of', 'private',
    'protected', 'public', 'readonly', 'return', 'static', 'super', 'switch', 'this', 'throw',
    'true', 'try', 'type', 'typeof', 'undefined', 'var', 'void', 'while', 'yield'
]

/**
 * 本地快速兜底补全：当网络/后端短暂不可用或超时时秒出当前文档标识符与关键字
 */
function localFallbackCompletions(context: CompletionContext, word: string, ext?: string): CompletionResult | null {
    const doc = context.state.doc
    const windowRadius = 20_000
    const start = Math.max(0, context.pos - windowRadius)
    const end = Math.min(doc.length, context.pos + windowRadius)
    const slice = doc.sliceString(start, end)
    const lowerWord = word.toLowerCase()
    const seen = new Set<string>()
    const options: Completion[] = []

    const re = /\b[A-Za-z_$][A-Za-z0-9_$]{1,48}\b/g
    let match: RegExpExecArray | null = re.exec(slice)
    while (match) {
        const token = match[0]
        if (token !== word && !seen.has(token) && (!lowerWord || token.toLowerCase().includes(lowerWord))) {
            seen.add(token)
            options.push({ label: token, type: 'variable', boost: 0 })
            if (options.length >= 40) break
        }
        match = re.exec(slice)
    }

    const lowerExt = (ext ?? '').toLowerCase()
    if (!lowerExt || ['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs'].includes(lowerExt)) {
        for (const kw of JS_KEYWORDS) {
            if (!seen.has(kw) && (!lowerWord || kw.startsWith(lowerWord))) {
                seen.add(kw)
                options.push({ label: kw, type: 'keyword', detail: 'keyword', boost: -10 })
            }
        }
    }

    if (!options.length) return null
    return {
        from: context.pos - word.length,
        options,
        validFor: /^[A-Za-z0-9_$]*$/
    }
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
        const timeoutTimer = window.setTimeout(() => controller.abort(), LSP_TIMEOUT_MS)
        context.addEventListener('abort', () => controller.abort(), { onDocChange: true })

        const doc = context.state.doc
        const payload = {
            path: docKey,
            content: doc.length <= MAX_CONTENT ? doc.toString() : undefined,
            line: line.number,
            column: context.pos - line.from + 1
        }

        try {
            const result = await post<LspResponse>('/lsp/complete', payload, {
                signal: controller.signal,
                timeout: LSP_TIMEOUT_MS
            })
            if (context.aborted) return null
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
                    validFor: /^[A-Za-z0-9_$]*$/
                }
                : { from, options: [] }
        } catch {
            if (context.aborted) return null
            return localFallbackCompletions(context, word, ext)
        } finally {
            window.clearTimeout(timeoutTimer)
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
