/**--------------------------------------------
 * @author lyf
 * @since 2026-11-28
 * @description AI 对话富文本与代码块渲染：可点击文件+行号跳转、IDEA 语法高亮与 Diff 彩色对比
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

import { Fragment, useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { message } from 'antd'
import { highlightCode, tagHighlighter, tags as t } from '@lezer/highlight'
import { cssLanguage } from '@codemirror/lang-css'
import { htmlLanguage } from '@codemirror/lang-html'
import {
    javascriptLanguage,
    jsxLanguage,
    tsxLanguage,
    typescriptLanguage
} from '@codemirror/lang-javascript'
import { jsonLanguage } from '@codemirror/lang-json'
import { Lucide } from '@/components/lucide'
import { diffInlineTokens, diffRaw, splitLines } from '../shared/diff'
import { findWorkspaceNode, readFileContent, resolveWorkspaceKey } from '../request'
import { readDraft } from '../editor_core_part'

export interface ParsedCodeBlock {
    code: true
    lang: string
    targetPath: string
    startLine?: number
    endLine?: number
    isDiff: boolean
    text: string
}

export interface ParsedTextBlock {
    code: false
    text: string
}

export type MessageBlock = ParsedCodeBlock | ParsedTextBlock

export interface FileLocationRef {
    path: string
    startLine?: number
    endLine?: number
    label: string
}

/// 语法高亮映射表：对齐 editor_core_part 的 IntelliJ IDEA 亮暗主题变量
const CODE_HIGHLIGHTER = tagHighlighter([
    { tag: [t.keyword, t.controlKeyword, t.moduleKeyword, t.operatorKeyword, t.definitionKeyword, t.bool, t.null, t.atom], class: 'ai-tok-keyword' },
    { tag: [t.string, t.character, t.regexp, t.attributeValue], class: 'ai-tok-string' },
    { tag: [t.number, t.integer, t.float], class: 'ai-tok-number' },
    { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], class: 'ai-tok-comment' },
    { tag: t.escape, class: 'ai-tok-escape' },
    { tag: [t.function(t.variableName), t.function(t.propertyName)], class: 'ai-tok-function' },
    { tag: [t.typeName, t.className, t.namespace], class: 'ai-tok-type' },
    { tag: t.tagName, class: 'ai-tok-tag' },
    { tag: t.attributeName, class: 'ai-tok-attr' },
    { tag: t.propertyName, class: 'ai-tok-prop' },
    { tag: [t.annotation, t.meta], class: 'ai-tok-meta' },
    { tag: t.operator, class: 'ai-tok-operator' }
])

const GENERIC_KW = new Set([
    'as', 'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'def', 'default',
    'delete', 'elif', 'else', 'enum', 'export', 'extends', 'false', 'finally', 'fn', 'for', 'from',
    'func', 'function', 'if', 'impl', 'import', 'in', 'interface', 'is', 'let', 'match', 'mut', 'new',
    'None', 'null', 'or', 'pass', 'pub', 'raise', 'return', 'select', 'self', 'static', 'struct',
    'super', 'switch', 'this', 'throw', 'true', 'True', 'False', 'try', 'type', 'typeof', 'use', 'var',
    'void', 'while', 'with', 'yield', 'SELECT', 'FROM', 'WHERE', 'INSERT', 'UPDATE', 'DELETE'
])

/**
 * 解析文件+行号文本，如：
 * - src/app.ts:10-25
 * - xxxxxx.js:1230-1256
 * - xxxxxx.js1230-1256
 * - src/app.ts#L10-L20
 * - src/app.ts:42
 */
export function parseFileLocationSpec(raw: string): FileLocationRef | null {
    const clean = raw.trim().replace(/^`+|`+$/g, '')
    if (!clean || /^https?:\/\//i.test(clean) || clean.includes('://')) return null

    // 形如 file.ext1230-1256 或 path/file.ext:12-34 或 path/file.ext#L12-L34
    const noColonMatch = /^([A-Za-z0-9_.\-/\\@]+\.[A-Za-z]{1,8})(\d+)-(\d+)$/.exec(clean)
    if (noColonMatch) {
        const filePath = noColonMatch[1].replace(/\\/g, '/')
        const startLine = Number(noColonMatch[2])
        const endLine = Number(noColonMatch[3])
        return {
            path: filePath,
            startLine: startLine > 0 ? startLine : undefined,
            endLine: endLine > 0 ? endLine : startLine,
            label: clean
        }
    }

    const m = /^([A-Za-z0-9_.\-/\\@]+\.[A-Za-z][A-Za-z0-9]{0,9})(?::(\d+)(?:-(\d+))?(?::\d+)?|#L(\d+)(?:-L?(\d+))?)?$/.exec(clean)
    if (!m) return null

    const filePath = m[1].replace(/\\/g, '/')
    if (/^\d+\.\d+$/.test(filePath)) return null
    const startStr = m[2] || m[4]
    const endStr = m[3] || m[5]
    const startLine = startStr ? Number(startStr) : undefined
    const endLine = endStr ? Number(endStr) : undefined
    return {
        path: filePath,
        startLine: startLine && startLine > 0 ? startLine : undefined,
        endLine: endLine && endLine > 0 ? endLine : startLine,
        label: clean
    }
}

/**
 * 解析围栏头部 info 字符串（如 `ts:src/app.ts:10-25`、`tsx path=src/App.tsx`、`diff:src/a.ts`）
 */
function parseFenceHeader(rawInfo: string): {
    lang: string
    targetPath: string
    startLine?: number
    endLine?: number
} {
    const info = rawInfo.trim()
    if (!info) return { lang: '', targetPath: '' }

    let lang = ''
    let targetPath = ''
    let startLine: number | undefined
    let endLine: number | undefined

    // 1. `path=...` 或 `file=...` 属性形式
    const attrMatch = /(?:path|file)=["']?([^"'\s]+)["']?/i.exec(info)
    if (attrMatch) {
        const parsed = parseFileLocationSpec(attrMatch[1])
        targetPath = parsed?.path ?? attrMatch[1]
        startLine = parsed?.startLine
        endLine = parsed?.endLine
        const rest = info.replace(attrMatch[0], '').trim()
        lang = rest.split(/\s+/)[0] || ''
    } else {
        const firstToken = info.split(/\s+/)[0] || ''
        const secondToken = info.split(/\s+/)[1] || ''
        const colonIdx = firstToken.indexOf(':')
        if (colonIdx > 0) {
            // `ts:src/app.ts` 或 `ts:src/app.ts:10-20`
            lang = firstToken.slice(0, colonIdx)
            const tail = firstToken.slice(colonIdx + 1)
            const parsed = parseFileLocationSpec(tail)
            targetPath = parsed?.path ?? tail
            startLine = parsed?.startLine
            endLine = parsed?.endLine
        } else {
            const firstAsFile = parseFileLocationSpec(firstToken)
            if (firstAsFile && (firstToken.includes('/') || firstToken.includes('.'))) {
                targetPath = firstAsFile.path
                startLine = firstAsFile.startLine
                endLine = firstAsFile.endLine
                const ext = targetPath.split('.').pop() ?? ''
                lang = ext
            } else {
                lang = firstToken
                if (secondToken) {
                    const secondAsFile = parseFileLocationSpec(secondToken)
                    if (secondAsFile) {
                        targetPath = secondAsFile.path
                        startLine = secondAsFile.startLine
                        endLine = secondAsFile.endLine
                    }
                }
            }
        }
    }

    return { lang: lang.toLowerCase(), targetPath, startLine, endLine }
}

/**
 * 若围栏头未指明路径，尝试从首行注释或相邻上下文提取目标文件
 */
function inferPathFromCodeOrContext(
    code: string,
    precedingText: string
): { targetPath: string; startLine?: number; endLine?: number } {
    const firstLine = code.split('\n', 1)[0]?.trim() ?? ''
    const commentMatch = /^(?:\/\/|#|\/\*|<!--)\s*(?:file(?:path)?:\s*)?([^\s*]+(?:\.[A-Za-z][A-Za-z0-9]{0,9})(?::\d+(?:-\d+)?)?)/.exec(firstLine)
    if (commentMatch) {
        const parsed = parseFileLocationSpec(commentMatch[1])
        if (parsed) return { targetPath: parsed.path, startLine: parsed.startLine, endLine: parsed.endLine }
    }

    // 检查 diff 头：`--- a/src/app.ts` 或 `+++ b/src/app.ts`
    const diffHead = /^(?:---|\+\+\+)\s+(?:[ab]\/)?([^\s]+\.[A-Za-z0-9]+)/m.exec(code)
    if (diffHead && diffHead[1] !== '/dev/null') {
        return { targetPath: diffHead[1] }
    }

    // 从紧邻代码块前的最后两行文本查找最近提到的文件名/路径
    const tailLines = precedingText.trim().split('\n').slice(-2).join(' ')
    const candidates = tailLines.match(/[A-Za-z0-9_.\-/\\@]+\.[A-Za-z][A-Za-z0-9]{0,9}(?::\d+(?:-\d+)?|#L\d+(?:-L?\d+)?)?/g)
    if (candidates?.length) {
        for (let i = candidates.length - 1; i >= 0; i -= 1) {
            const parsed = parseFileLocationSpec(candidates[i])
            if (parsed) return { targetPath: parsed.path, startLine: parsed.startLine, endLine: parsed.endLine }
        }
    }
    return { targetPath: '' }
}

/**
 * 判断代码块是否为 diff 补丁格式
 */
export function detectDiffCode(lang: string, code: string): boolean {
    if (lang === 'diff' || lang === 'patch') return true
    const lines = code.split('\n')
    if (lines.some(line => /^@@\s+-\d+(?:,\d+)?\s+\+\d+(?:,\d+)?\s+@@/.test(line))) return true
    if (lines.some(line => /^diff --git /.test(line)) || (lines.some(l => l.startsWith('--- ')) && lines.some(l => l.startsWith('+++ ')))) {
        return true
    }
    let plusCount = 0
    let minusCount = 0
    for (const line of lines) {
        if (/^\+[^+]/.test(line) || line === '+') plusCount += 1
        else if (/^-[^-]/.test(line) || line === '-') minusCount += 1
    }
    return plusCount > 0 && minusCount > 0 && (plusCount + minusCount) >= 2
}

/**
 * 解析 Markdown 正文为普通文本块与带目标文件元信息的代码块
 */
export function parseMessageBlocks(content: string): MessageBlock[] {
    const parts: MessageBlock[] = []
    const pattern = /```([^\n`]*)\n([\s\S]*?)(?:```|$)/g
    let last = 0
    let match: RegExpExecArray | null = pattern.exec(content)
    while (match) {
        const beforeText = content.slice(last, match.index)
        if (beforeText) parts.push({ code: false, text: beforeText })

        const rawCode = match[2].replace(/\n$/, '')
        const header = parseFenceHeader(match[1] || '')
        let targetPath = header.targetPath
        let startLine = header.startLine
        let endLine = header.endLine
        if (!targetPath) {
            const inferred = inferPathFromCodeOrContext(rawCode, beforeText)
            targetPath = inferred.targetPath
            startLine = startLine ?? inferred.startLine
            endLine = endLine ?? inferred.endLine
        }
        const ext = targetPath ? targetPath.split('.').pop()?.toLowerCase() ?? '' : ''
        const lang = header.lang || ext
        const isDiff = detectDiffCode(lang, rawCode)

        parts.push({
            code: true,
            lang: lang || (isDiff ? 'diff' : 'code'),
            targetPath,
            startLine,
            endLine,
            isDiff,
            text: rawCode
        })

        last = match.index + match[0].length
        match = pattern.exec(content)
    }
    if (last < content.length) {
        parts.push({ code: false, text: content.slice(last) })
    }
    return parts
}

/**
 * 取对应语言的 Lezer 解析器
 */
function pickLezerParser(lang: string, targetPath: string) {
    const hint = (lang === 'diff' || lang === 'patch' ? targetPath.split('.').pop() : lang)?.toLowerCase() ?? ''
    switch (hint) {
        case 'ts':
        case 'typescript':
            return typescriptLanguage.parser
        case 'tsx':
            return tsxLanguage.parser
        case 'jsx':
            return jsxLanguage.parser
        case 'js':
        case 'javascript':
        case 'mjs':
        case 'cjs':
            return javascriptLanguage.parser
        case 'json':
        case 'jsonc':
            return jsonLanguage.parser
        case 'css':
        case 'scss':
        case 'less':
            return cssLanguage.parser
        case 'html':
        case 'htm':
        case 'vue':
        case 'xml':
            return htmlLanguage.parser
        default:
            return null
    }
}

/**
 * 兜底词法着色（用于 Python / Shell / Go / Rust / SQL 等无内置 Lezer 解析器的片段）
 */
function tokenizeFallbackLine(line: string): Array<{ text: string; cls: string }> {
    const out: Array<{ text: string; cls: string }> = []
    const re = /(\/\/.*$|#.*$|'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b)/g
    let last = 0
    let match: RegExpExecArray | null = re.exec(line)
    while (match) {
        if (match.index > last) out.push({ text: line.slice(last, match.index), cls: '' })
        const token = match[0]
        let cls = ''
        if (token.startsWith('//') || token.startsWith('#')) cls = 'ai-tok-comment'
        else if (token.startsWith("'") || token.startsWith('"') || token.startsWith('`')) cls = 'ai-tok-string'
        else if (/^\d/.test(token)) cls = 'ai-tok-number'
        else if (GENERIC_KW.has(token)) cls = 'ai-tok-keyword'
        out.push({ text: token, cls })
        last = match.index + token.length
        match = re.exec(line)
    }
    if (last < line.length) out.push({ text: line.slice(last), cls: '' })
    return out
}

/**
 * 使用 @lezer/highlight 按行生成带 token 类名的节点
 */
function renderSyntaxLines(code: string, lang: string, targetPath: string): ReactNode[] {
    const parser = pickLezerParser(lang, targetPath)
    if (!parser) {
        return code.split('\n').map((line, idx) => (
            <div key={idx} className="ai-code-line">
                {line ? tokenizeFallbackLine(line).map((tok, tIdx) => (
                    tok.cls ? <span key={tIdx} className={tok.cls}>{tok.text}</span> : <Fragment key={tIdx}>{tok.text}</Fragment>
                )) : '\n'}
            </div>
        ))
    }

    const tree = parser.parse(code)
    const lines: Array<Array<{ text: string; cls: string }>> = [[]]
    highlightCode(
        code,
        tree,
        CODE_HIGHLIGHTER,
        (chunk, classes) => {
            lines[lines.length - 1].push({ text: chunk, cls: classes })
        },
        () => {
            lines.push([])
        }
    )

    return lines.map((tokens, idx) => (
        <div key={idx} className="ai-code-line">
            {tokens.length ? tokens.map((tok, tIdx) => (
                tok.cls ? <span key={tIdx} className={tok.cls}>{tok.text}</span> : <Fragment key={tIdx}>{tok.text}</Fragment>
            )) : ' '}
        </div>
    ))
}

interface RenderDiffRow {
    kind: 'meta' | 'hunk' | 'add' | 'del' | 'ctx'
    sign: string
    text: string
    spans?: Array<{ from: number; to: number; changed: boolean }>
}

/**
 * 把显式 diff 块或前后文本 diff 解析为带行内局部强调的彩色行列表
 */
function buildColoredDiffRows(code: string, baselineText: string | null): RenderDiffRow[] {
    if (baselineText !== null) {
        const { rows } = diffRaw(baselineText, code)
        const result: RenderDiffRow[] = []
        let idx = 0
        while (idx < rows.length) {
            const cur = rows[idx]
            if (cur.kind === 'equal') {
                result.push({ kind: 'ctx', sign: ' ', text: cur.text })
                idx += 1
                continue
            }
            const dels: string[] = []
            const adds: string[] = []
            while (idx < rows.length && rows[idx].kind !== 'equal') {
                if (rows[idx].kind === 'del') dels.push(rows[idx].text)
                else if (rows[idx].kind === 'add') adds.push(rows[idx].text)
                idx += 1
            }
            const pairCount = Math.min(dels.length, adds.length)
            const inlinePairs = Array.from({ length: pairCount }, (_, p) => diffInlineTokens(dels[p], adds[p]))
            dels.forEach((text, i) => {
                const pair = i < pairCount ? inlinePairs[i] : null
                result.push({
                    kind: 'del',
                    sign: '-',
                    text,
                    spans: pair?.partial ? pair.oldSpans : undefined
                })
            })
            adds.forEach((text, i) => {
                const pair = i < pairCount ? inlinePairs[i] : null
                result.push({
                    kind: 'add',
                    sign: '+',
                    text,
                    spans: pair?.partial ? pair.newSpans : undefined
                })
            })
        }
        return result
    }

    const rawLines = code.split('\n')
    const out: RenderDiffRow[] = []
    let idx = 0
    while (idx < rawLines.length) {
        const line = rawLines[idx]
        if (/^(?:diff --git |index |--- |\+\+\+ )/.test(line)) {
            out.push({ kind: 'meta', sign: ' ', text: line })
            idx += 1
            continue
        }
        if (/^@@\s+.*@@/.test(line)) {
            out.push({ kind: 'hunk', sign: '@', text: line })
            idx += 1
            continue
        }
        if (/^-/.test(line) || /^\+/.test(line)) {
            const dels: string[] = []
            const adds: string[] = []
            while (idx < rawLines.length && (/^-/.test(rawLines[idx]) && !/^--- /.test(rawLines[idx]))) {
                dels.push(rawLines[idx].slice(1))
                idx += 1
            }
            while (idx < rawLines.length && (/^\+/.test(rawLines[idx]) && !/^\+\+\+ /.test(rawLines[idx]))) {
                adds.push(rawLines[idx].slice(1))
                idx += 1
            }
            if (!dels.length && !adds.length) {
                out.push({ kind: 'ctx', sign: ' ', text: line })
                idx += 1
                continue
            }
            const pairCount = Math.min(dels.length, adds.length)
            const inlinePairs = Array.from({ length: pairCount }, (_, p) => diffInlineTokens(dels[p], adds[p]))
            dels.forEach((text, i) => {
                const pair = i < pairCount ? inlinePairs[i] : null
                out.push({
                    kind: 'del',
                    sign: '-',
                    text,
                    spans: pair?.partial ? pair.oldSpans : undefined
                })
            })
            adds.forEach((text, i) => {
                const pair = i < pairCount ? inlinePairs[i] : null
                out.push({
                    kind: 'add',
                    sign: '+',
                    text,
                    spans: pair?.partial ? pair.newSpans : undefined
                })
            })
            continue
        }
        out.push({
            kind: 'ctx',
            sign: ' ',
            text: line.startsWith(' ') ? line.slice(1) : line
        })
        idx += 1
    }
    return out
}

function renderInlineSpans(text: string, spans: RenderDiffRow['spans'], spanClass: string): ReactNode {
    if (!spans?.length) return text || ' '
    return spans.map((span, idx) => {
        const piece = text.slice(span.from, span.to)
        return span.changed
            ? <span key={idx} className={spanClass}>{piece}</span>
            : <Fragment key={idx}>{piece}</Fragment>
    })
}

/**
 * 把纯文本段拆分为普通文本、可点击文件+行号引用、Markdown 链接与行内代码
 */
function renderInlineText(
    text: string,
    onOpenLocation: (ref: FileLocationRef) => void
): ReactNode[] {
    const nodes: ReactNode[] = []
    // 依次匹配：1. Markdown 链接 [label](target)  2. 反引号行内代码 `...`  3. 裸文本文件+行号（如 xxx.js:10-20 / xxx.js10-20 / xxx.ts#L5-L12）
    const tokenRe = /\[([^\]\n]+)\]\(([^)\n]+)\)|`([^`\n]+)`|((?:^|(?<![:/\w@]))[A-Za-z0-9_.\-/\\]+\.(?:[A-Za-z]{1,8}\d+-\d+|[A-Za-z][A-Za-z0-9]{0,9}(?::\d+(?:-\d+)?(?::\d+)?|#L\d+(?:-L?\d+)?)))/g

    let last = 0
    let match: RegExpExecArray | null = tokenRe.exec(text)
    let keySeq = 0

    while (match) {
        if (match.index > last) {
            nodes.push(<Fragment key={`t-${keySeq++}`}>{text.slice(last, match.index)}</Fragment>)
        }

        if (match[1] !== undefined && match[2] !== undefined) {
            const label = match[1]
            const target = match[2]
            const parsed = parseFileLocationSpec(target) || parseFileLocationSpec(label)
            if (parsed) {
                nodes.push(
                    <button
                        key={`l-${keySeq++}`}
                        type="button"
                        className="ai-file-link"
                        title={`打开 ${parsed.path}${parsed.startLine ? `:${parsed.startLine}${parsed.endLine && parsed.endLine !== parsed.startLine ? `-${parsed.endLine}` : ''}` : ''}`}
                        onClick={() => onOpenLocation(parsed)}
                    >
                        <Lucide icon="FileCode2" size="0.85em" />
                        <span>{label}</span>
                    </button>
                )
            } else {
                nodes.push(<Fragment key={`t-${keySeq++}`}>{match[0]}</Fragment>)
            }
        } else if (match[3] !== undefined) {
            const inner = match[3]
            const parsed = parseFileLocationSpec(inner)
            const hasLineOrKnownFile = Boolean(parsed && (
                parsed.startLine
                || inner.includes('/')
                || findWorkspaceNode(resolveWorkspaceKey(parsed.path))
            ))
            if (parsed && hasLineOrKnownFile) {
                nodes.push(
                    <button
                        key={`c-${keySeq++}`}
                        type="button"
                        className="ai-file-link ai-file-link--code"
                        title={`跳转到 ${parsed.label}`}
                        onClick={() => onOpenLocation(parsed)}
                    >
                        <Lucide icon="FileCode2" size="0.85em" />
                        <span>{inner}</span>
                    </button>
                )
            } else {
                nodes.push(<code key={`ic-${keySeq++}`} className="ai-inline-code">{inner}</code>)
            }
        } else if (match[4] !== undefined) {
            const rawRef = match[4]
            const parsed = parseFileLocationSpec(rawRef)
            if (parsed && parsed.startLine) {
                nodes.push(
                    <button
                        key={`r-${keySeq++}`}
                        type="button"
                        className="ai-file-link"
                        title={`打开 ${parsed.path} 第 ${parsed.startLine}${parsed.endLine && parsed.endLine !== parsed.startLine ? `-${parsed.endLine}` : ''} 行`}
                        onClick={() => onOpenLocation(parsed)}
                    >
                        <Lucide icon="FileCode2" size="0.85em" />
                        <span>{rawRef}</span>
                    </button>
                )
            } else {
                nodes.push(<Fragment key={`t-${keySeq++}`}>{rawRef}</Fragment>)
            }
        }

        last = match.index + match[0].length
        match = tokenRe.exec(text)
    }

    if (last < text.length) {
        nodes.push(<Fragment key={`t-${keySeq++}`}>{text.slice(last)}</Fragment>)
    }
    return nodes
}

/**
 * 将 diff 格式或带行号区间的代码块应用到目标文件文本
 */
export function applyCodeBlockToBaseline(
    baseline: string,
    block: ParsedCodeBlock,
    selection?: { from: number; to: number; empty: boolean } | null
): string {
    if (block.isDiff) {
        const applied = applyUnifiedOrSimpleDiff(baseline, block.text)
        if (applied !== null) return applied
    }

    if (block.startLine && block.startLine >= 1 && baseline) {
        const baseLines = splitLines(baseline)
        const startIdx = Math.min(baseLines.length, block.startLine - 1)
        const endLine = block.endLine && block.endLine >= block.startLine ? block.endLine : block.startLine
        const deleteCount = Math.max(0, Math.min(baseLines.length - startIdx, endLine - block.startLine + 1))
        const insertLines = block.text.split('\n')
        const nextLines = [...baseLines]
        nextLines.splice(startIdx, deleteCount, ...insertLines)
        return nextLines.join('\n') + (baseline.endsWith('\n') ? '\n' : '')
    }

    if (selection && !selection.empty) {
        return baseline.slice(0, selection.from) + block.text + baseline.slice(selection.to)
    }

    return block.text
}

function applyUnifiedOrSimpleDiff(baseline: string, diffText: string): string | null {
    const rawLines = diffText.split('\n')
    const baseLines = baseline ? baseline.replace(/\r\n?/g, '\n').split('\n') : []
    const hadTrailingNewline = baseline.endsWith('\n')

    interface Hunk {
        oldStart: number
        oldLines: string[]
        newLines: string[]
    }

    const hunks: Hunk[] = []
    let current: Hunk | null = null

    for (const line of rawLines) {
        if (/^(?:diff --git |index |--- |\+\+\+ )/.test(line)) continue
        const hunkHead = /^@@\s+-(\d+)(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@/.exec(line)
        if (hunkHead) {
            if (current) hunks.push(current)
            current = { oldStart: Number(hunkHead[1]), oldLines: [], newLines: [] }
            continue
        }
        if (!current) current = { oldStart: 1, oldLines: [], newLines: [] }
        if (line.startsWith('-')) {
            current.oldLines.push(line.slice(1))
        } else if (line.startsWith('+')) {
            current.newLines.push(line.slice(1))
        } else {
            const ctx = line.startsWith(' ') ? line.slice(1) : line
            current.oldLines.push(ctx)
            current.newLines.push(ctx)
        }
    }
    if (current && (current.oldLines.length || current.newLines.length)) {
        hunks.push(current)
    }
    if (!hunks.length) return null

    if (!baseline) {
        return hunks.flatMap(h => h.newLines).join('\n')
    }

    const working = [...baseLines]
    let offset = 0

    for (const hunk of hunks) {
        if (!hunk.oldLines.length) {
            const insertAt = Math.max(0, Math.min(working.length, hunk.oldStart - 1 + offset))
            working.splice(insertAt, 0, ...hunk.newLines)
            offset += hunk.newLines.length
            continue
        }

        const expectedAt = Math.max(0, Math.min(working.length - hunk.oldLines.length, hunk.oldStart - 1 + offset))
        let matchPos = -1
        const matchesAt = (pos: number, fuzzy: boolean): boolean => {
            if (pos < 0 || pos + hunk.oldLines.length > working.length) return false
            for (let i = 0; i < hunk.oldLines.length; i += 1) {
                const a = working[pos + i]
                const b = hunk.oldLines[i]
                if (fuzzy ? a.trim() !== b.trim() : a !== b) return false
            }
            return true
        }

        if (matchesAt(expectedAt, false)) {
            matchPos = expectedAt
        } else {
            // 按距离优先搜索工作副本中匹配的老行片段
            for (let delta = 1; delta <= working.length; delta += 1) {
                if (matchesAt(expectedAt + delta, false)) {
                    matchPos = expectedAt + delta
                    break
                }
                if (matchesAt(expectedAt - delta, false)) {
                    matchPos = expectedAt - delta
                    break
                }
            }
            if (matchPos < 0) {
                for (let pos = 0; pos <= working.length - hunk.oldLines.length; pos += 1) {
                    if (matchesAt(pos, true)) {
                        matchPos = pos
                        break
                    }
                }
            }
        }

        if (matchPos < 0) return null
        working.splice(matchPos, hunk.oldLines.length, ...hunk.newLines)
        offset += hunk.newLines.length - hunk.oldLines.length
    }

    const joined = working.join('\n')
    return hadTrailingNewline && !joined.endsWith('\n') ? `${joined}\n` : joined
}

/**
 * 单代码块视图：显示目标文件标签、IDEA 语法高亮、可选 Diff 彩色视图切换、复制与智能应用
 */
export function CodeBlockView({
    block,
    onOpenLocation,
    onApplyBlock
}: {
    block: ParsedCodeBlock
    onOpenLocation: (ref: FileLocationRef) => void
    onApplyBlock: (block: ParsedCodeBlock) => void
}) {
    const [showDiff, setShowDiff] = useState(block.isDiff)
    const [baseline, setBaseline] = useState<string | null>(null)

    const resolvedKey = useMemo(
        () => (block.targetPath ? resolveWorkspaceKey(block.targetPath) : ''),
        [block.targetPath]
    )

    /// 存在目标路径时轻量拉取原文件内容，用于与代码块生成彩色 diff 视图
    useEffect(() => {
        if (block.isDiff || !resolvedKey) {
            setBaseline(null)
            return
        }
        const draft = readDraft(resolvedKey)
        if (draft) {
            setBaseline(draft)
            return
        }
        let cancelled = false
        void readFileContent(resolvedKey)
            .then(file => {
                if (!cancelled) setBaseline(file.content)
            })
            .catch(() => {
                if (!cancelled) setBaseline(null)
            })
        return () => {
            cancelled = true
        }
    }, [block.isDiff, resolvedKey, block.text])

    const canCompare = !block.isDiff && baseline !== null && baseline !== block.text

    useEffect(() => {
        if (block.isDiff) setShowDiff(true)
    }, [block.isDiff])

    const diffRows = useMemo(
        () => (showDiff ? buildColoredDiffRows(block.text, block.isDiff ? null : baseline) : []),
        [showDiff, block.text, block.isDiff, baseline]
    )

    const syntaxNodes = useMemo(
        () => (!showDiff ? renderSyntaxLines(block.text, block.lang, block.targetPath) : null),
        [showDiff, block.text, block.lang, block.targetPath]
    )

    const handleCopy = (): void => {
        void navigator.clipboard.writeText(block.text)
            .then(() => message.success('已复制代码'))
            .catch(() => message.warning('浏览器拦截了剪贴板访问'))
    }

    const lineBadge = block.startLine
        ? `:${block.startLine}${block.endLine && block.endLine !== block.startLine ? `-${block.endLine}` : ''}`
        : ''

    return (
        <div className="ai-msg__code-wrap">
            <div className="ai-msg__code-head">
                <span className="ai-msg__code-meta">
                    <span className="ai-msg__code-lang">{block.lang || 'code'}</span>
                    {block.targetPath ? (
                        <button
                            type="button"
                            className="ai-msg__code-file"
                            title={`打开目标文件：${block.targetPath}${lineBadge}`}
                            onClick={() => onOpenLocation({
                                path: block.targetPath,
                                startLine: block.startLine,
                                endLine: block.endLine,
                                label: `${block.targetPath}${lineBadge}`
                            })}
                        >
                            <Lucide icon="FileCode2" size="0.9em" />
                            <span>{block.targetPath}{lineBadge}</span>
                        </button>
                    ) : (
                        <span className="ai-msg__code-file ai-msg__code-file--unset" title="应用时将自动匹配当前文件或弹窗选择目标文件">
                            未绑定文件
                        </span>
                    )}
                </span>
                <span className="ai-msg__code-acts">
                    {canCompare ? (
                        <button
                            type="button"
                            className={`ai-msg__code-btn${showDiff ? ' ai-msg__code-btn--active' : ''}`}
                            title="切换代码高亮 / Diff 对比视图"
                            onClick={() => setShowDiff(prev => !prev)}
                        >
                            <Lucide icon="FileDiff" size="0.85em" /> {showDiff ? '源码' : 'Diff'}
                        </button>
                    ) : null}
                    <button
                        type="button"
                        className="ai-msg__code-btn"
                        title="复制代码"
                        onClick={handleCopy}
                    >
                        <Lucide icon="Copy" size="0.85em" /> 复制
                    </button>
                    <button
                        type="button"
                        className="ai-msg__code-btn ai-msg__code-btn--primary"
                        title={block.targetPath ? `直接应用到 ${block.targetPath}` : '应用到编辑器目标文件'}
                        onClick={() => onApplyBlock(block)}
                    >
                        <Lucide icon="Check" size="0.85em" /> 应用
                    </button>
                </span>
            </div>

            {showDiff ? (
                <div className="ai-msg__code ai-msg__code--diff">
                    {diffRows.map((row, idx) => (
                        <div key={idx} className={`ai-diff-line ai-diff-line--${row.kind}`}>
                            <span className="ai-diff-line__sign">{row.sign}</span>
                            <span className="ai-diff-line__text">
                                {row.kind === 'del'
                                    ? renderInlineSpans(row.text, row.spans, 'ai-diff-inline--del')
                                    : row.kind === 'add'
                                        ? renderInlineSpans(row.text, row.spans, 'ai-diff-inline--add')
                                        : (row.text || ' ')}
                            </span>
                        </div>
                    ))}
                </div>
            ) : (
                <pre className="ai-msg__code"><code>{syntaxNodes}</code></pre>
            )}
        </div>
    )
}

/**
 * 渲染完整 AI 消息正文（富文本链接 + 彩色代码/Diff 框）
 */
export function RichMessageBody({
    content,
    onOpenLocation,
    onApplyBlock
}: {
    content: string
    onOpenLocation: (ref: FileLocationRef) => void
    onApplyBlock: (block: ParsedCodeBlock) => void
}) {
    const blocks = useMemo(() => parseMessageBlocks(content), [content])

    return (
        <div className="ai-msg__content">
            {blocks.map((block, index) => block.code ? (
                <CodeBlockView
                    key={index}
                    block={block}
                    onOpenLocation={onOpenLocation}
                    onApplyBlock={onApplyBlock}
                />
            ) : (
                <span key={index} className="ai-msg__text">
                    {renderInlineText(block.text, onOpenLocation)}
                </span>
            ))}
        </div>
    )
}
