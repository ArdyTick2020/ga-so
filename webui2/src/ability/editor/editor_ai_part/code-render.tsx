/**--------------------------------------------
 * @author lyf
 * @since 2026-11-28
 * @description AI 对话富文本与代码块渲染：完整 Markdown AST、可点击文件+行号跳转、IDEA 语法高亮、彩色 Diff 与智能局部补丁应用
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
import { findWorkspaceNode, readFileContent, resolveWorkspaceFile, resolveWorkspaceKey } from '../request'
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

export type PatchResult =
    | {
        ok: true
        text: string
        mode: 'diff' | 'range' | 'elision' | 'anchor' | 'symbol' | 'selection' | 'full'
    }
    | {
        ok: false
        reason: string
        canForceFull?: boolean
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
 * - xxxxxx.js1230-1256
 * - src/app.ts#L10-L20
 * - src/app.ts:42
 */
export function parseFileLocationSpec(raw: string): FileLocationRef | null {
    const clean = raw.trim().replace(/^`+|`+$/g, '')
    if (!clean || /^https?:\/\//i.test(clean) || clean.includes('://')) return null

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

    const diffHead = /^(?:---|\+\+\+)\s+(?:[ab]\/)?([^\s]+\.[A-Za-z0-9]+)/m.exec(code)
    if (diffHead && diffHead[1] !== '/dev/null') {
        return { targetPath: diffHead[1] }
    }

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
 * 状态机式围栏解析：正确处理嵌套反引号（````）、波浪线（~~~）以及流式未闭合代码块
 */
export function parseMessageBlocks(content: string): MessageBlock[] {
    const normalized = content.replace(/\r\n?/g, '\n')
    const lines = normalized.split('\n')
    const parts: MessageBlock[] = []
    let proseLines: string[] = []
    let inFence = false
    let fenceChar = '`'
    let fenceLen = 3
    let fenceInfo = ''
    let codeLines: string[] = []

    const flushProse = () => {
        if (!proseLines.length) return
        const text = proseLines.join('\n')
        if (text) parts.push({ code: false, text })
        proseLines = []
    }

    const flushCode = () => {
        const rawCode = codeLines.join('\n')
        const precedingText = parts.length && !parts[parts.length - 1].code ? parts[parts.length - 1].text : ''
        const header = parseFenceHeader(fenceInfo)
        let targetPath = header.targetPath
        let startLine = header.startLine
        let endLine = header.endLine
        if (!targetPath) {
            const inferred = inferPathFromCodeOrContext(rawCode, precedingText)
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
        inFence = false
        fenceInfo = ''
        codeLines = []
    }

    for (const line of lines) {
        if (!inFence) {
            const openMatch = /^\s{0,3}(`{3,}|~{3,})(.*)$/.exec(line)
            if (openMatch) {
                const char = openMatch[1][0]
                const info = openMatch[2]
                // 反引号围栏的 info 字符串内不能再出现反引号（避免把行内代码误判为围栏）
                if (!(char === '`' && info.includes('`'))) {
                    flushProse()
                    inFence = true
                    fenceChar = char
                    fenceLen = openMatch[1].length
                    fenceInfo = info.trim()
                    codeLines = []
                    continue
                }
            }
            proseLines.push(line)
        } else {
            const closeRe = new RegExp(`^\\s{0,3}${fenceChar}{${fenceLen},}\\s*$`)
            if (closeRe.test(line)) {
                flushCode()
            } else {
                codeLines.push(line)
            }
        }
    }

    if (inFence) flushCode()
    flushProse()

    return parts
}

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
                resultPush(out, {
                    kind: 'del',
                    sign: '-',
                    text,
                    spans: pair?.partial ? pair.oldSpans : undefined
                })
            })
            adds.forEach((text, i) => {
                const pair = i < pairCount ? inlinePairs[i] : null
                resultPush(out, {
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

function resultPush(arr: RenderDiffRow[], row: RenderDiffRow): void {
    arr.push(row)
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
 * 行内 Markdown + 文件定位链接解析：
 * 支持 ***bold italic***、**bold**、__bold__、*italic*、_italic_、~~strike~~、
 * `inline code`、[label](target) 文件跳转与外链、裸 file:line-line 链接
 */
export function renderInlineText(
    text: string,
    onOpenLocation: (ref: FileLocationRef) => void,
    depth = 0
): ReactNode[] {
    if (!text) return []
    const nodes: ReactNode[] = []
    const tokenRe = new RegExp([
        // 1. Markdown 链接 [label](target)
        '(\\[([^\\]\\n]+)\\]\\(([^)\\n]+)\\))',
        // 2. 行内代码 `code`
        '(`([^`\\n]+)`)',
        // 3. 粗斜体 ***text***
        '(\\*\\*\\*([^\\n*]+?)\\*\\*\\*)',
        // 4. 粗体 **text** 或 __text__
        '(\\*\\*([^\\n]+?)\\*\\*|__([^\\n]+?)__)',
        // 5. 删除线 ~~text~~
        '(~~([^\\n]+?)~~)',
        // 6. 斜体 *text* 或单词边界 _text_（保留 snake_case 变量名完整）
        '(\\*([^\\s*][^\\n*]*?[^\\s*]|[^\\s*])\\*|(?:^|(?<=\\s))_([^\\s_][^\\n_]*?[^\\s_]|[^\\s_])_(?=$|[\\s.,;:!?，。；：！？]))',
        // 7. 裸文件+行号路径
        '((?:^|(?<![:/\\w@]))[A-Za-z0-9_.\\-/\\\\]+\\.(?:[A-Za-z]{1,8}\\d+-\\d+|[A-Za-z][A-Za-z0-9]{0,9}(?::\\d+(?:-\\d+)?(?::\\d+)?|#L\\d+(?:-L?\\d+)?)))'
    ].join('|'), 'g')

    let last = 0
    let match: RegExpExecArray | null = tokenRe.exec(text)
    let keySeq = 0

    while (match) {
        if (match.index > last) {
            nodes.push(<Fragment key={`t-${depth}-${keySeq++}`}>{text.slice(last, match.index)}</Fragment>)
        }

        if (match[1] !== undefined) {
            const label = match[2]
            const target = match[3].trim()
            const parsed = parseFileLocationSpec(target) || parseFileLocationSpec(label)
            if (parsed) {
                nodes.push(
                    <button
                        key={`l-${depth}-${keySeq++}`}
                        type="button"
                        className="ai-file-link"
                        title={`打开 ${parsed.path}${parsed.startLine ? `:${parsed.startLine}${parsed.endLine && parsed.endLine !== parsed.startLine ? `-${parsed.endLine}` : ''}` : ''}`}
                        onClick={() => onOpenLocation(parsed)}
                    >
                        <Lucide icon="FileCode2" size="0.85em" />
                        <span>{label}</span>
                    </button>
                )
            } else if (/^https?:\/\//i.test(target)) {
                nodes.push(
                    <a
                        key={`a-${depth}-${keySeq++}`}
                        className="ai-md-link"
                        href={target}
                        target="_blank"
                        rel="noopener noreferrer"
                    >
                        {renderInlineText(label, onOpenLocation, depth + 1)}
                    </a>
                )
            } else {
                nodes.push(<Fragment key={`t-${depth}-${keySeq++}`}>{match[0]}</Fragment>)
            }
        } else if (match[4] !== undefined) {
            const inner = match[5]
            const parsed = parseFileLocationSpec(inner)
            const hasLineOrKnownFile = Boolean(parsed && (
                parsed.startLine
                || inner.includes('/')
                || findWorkspaceNode(resolveWorkspaceKey(parsed.path))
            ))
            if (parsed && hasLineOrKnownFile) {
                nodes.push(
                    <button
                        key={`c-${depth}-${keySeq++}`}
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
                nodes.push(<code key={`ic-${depth}-${keySeq++}`} className="ai-inline-code">{inner}</code>)
            }
        } else if (match[6] !== undefined) {
            nodes.push(
                <strong key={`bi-${depth}-${keySeq++}`}>
                    <em>{depth < 4 ? renderInlineText(match[7], onOpenLocation, depth + 1) : match[7]}</em>
                </strong>
            )
        } else if (match[8] !== undefined) {
            const inner = match[9] ?? match[10] ?? ''
            nodes.push(
                <strong key={`b-${depth}-${keySeq++}`}>
                    {depth < 4 ? renderInlineText(inner, onOpenLocation, depth + 1) : inner}
                </strong>
            )
        } else if (match[11] !== undefined) {
            const inner = match[12]
            nodes.push(
                <del key={`s-${depth}-${keySeq++}`} className="ai-md-del">
                    {depth < 4 ? renderInlineText(inner, onOpenLocation, depth + 1) : inner}
                </del>
            )
        } else if (match[13] !== undefined) {
            const inner = match[14] ?? match[15] ?? ''
            nodes.push(
                <em key={`i-${depth}-${keySeq++}`}>
                    {depth < 4 ? renderInlineText(inner, onOpenLocation, depth + 1) : inner}
                </em>
            )
        } else if (match[16] !== undefined) {
            const rawRef = match[16]
            const parsed = parseFileLocationSpec(rawRef)
            if (parsed && (parsed.startLine || rawRef.includes('/'))) {
                nodes.push(
                    <button
                        key={`r-${depth}-${keySeq++}`}
                        type="button"
                        className="ai-file-link"
                        title={`打开 ${parsed.path}${parsed.startLine ? ` 第 ${parsed.startLine}${parsed.endLine && parsed.endLine !== parsed.startLine ? `-${parsed.endLine}` : ''} 行` : ''}`}
                        onClick={() => onOpenLocation(parsed)}
                    >
                        <Lucide icon="FileCode2" size="0.85em" />
                        <span>{rawRef}</span>
                    </button>
                )
            } else {
                nodes.push(<Fragment key={`t-${depth}-${keySeq++}`}>{rawRef}</Fragment>)
            }
        }

        last = match.index + match[0].length
        match = tokenRe.exec(text)
    }

    if (last < text.length) {
        nodes.push(<Fragment key={`t-${depth}-${keySeq++}`}>{text.slice(last)}</Fragment>)
    }
    return nodes
}

/* ============ 完整块级 Markdown 解析与渲染 ============ */

type MdBlock =
    | { type: 'heading'; level: number; text: string }
    | { type: 'hr' }
    | { type: 'quote'; lines: string[] }
    | { type: 'table'; headers: string[]; aligns: Array<'left' | 'center' | 'right'>; rows: string[][] }
    | { type: 'list'; ordered: boolean; items: Array<{ text: string; checked?: boolean; indent: number }> }
    | { type: 'paragraph'; text: string }

function splitTableCells(row: string): string[] {
    let trimmed = row.trim()
    if (trimmed.startsWith('|')) trimmed = trimmed.slice(1)
    if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1)
    return trimmed.split('|').map(cell => cell.trim())
}

function isTableSeparatorLine(line: string): boolean {
    const trimmed = line.trim()
    if (!trimmed.includes('-')) return false
    const cells = splitTableCells(trimmed)
    return cells.length > 0 && cells.every(cell => /^:?-{2,}:?$/.test(cell))
}

function parseTableAligns(line: string): Array<'left' | 'center' | 'right'> {
    return splitTableCells(line).map(cell => {
        if (cell.startsWith(':') && cell.endsWith(':')) return 'center'
        if (cell.endsWith(':')) return 'right'
        return 'left'
    })
}

function isListLine(line: string): { indent: number; ordered: boolean; text: string; checked?: boolean } | null {
    const task = /^(\s*)(?:[-*+]|\d+\.)\s+\[([ xX])\]\s+(.*)$/.exec(line)
    if (task) {
        return {
            indent: task[1].length,
            ordered: false,
            checked: task[2].toLowerCase() === 'x',
            text: task[3]
        }
    }
    const ul = /^(\s*)[-*+]\s+(.*)$/.exec(line)
    if (ul) return { indent: ul[1].length, ordered: false, text: ul[2] }
    const ol = /^(\s*)\d+[.)]\s+(.*)$/.exec(line)
    if (ol) return { indent: ol[1].length, ordered: true, text: ol[2] }
    return null
}

function parseProseMarkdown(text: string): MdBlock[] {
    const lines = text.split('\n')
    const blocks: MdBlock[] = []
    let i = 0

    while (i < lines.length) {
        const line = lines[i]
        const trimmed = line.trim()
        if (!trimmed) {
            i += 1
            continue
        }

        // 1. 标题 #..######
        const hMatch = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(trimmed)
        if (hMatch) {
            blocks.push({ type: 'heading', level: hMatch[1].length, text: hMatch[2] })
            i += 1
            continue
        }

        // 2. 分割线 --- / *** / ___
        if (/^(?:[-*_]\s*){3,}$/.test(trimmed)) {
            blocks.push({ type: 'hr' })
            i += 1
            continue
        }

        // 3. GFM 表格
        if (line.includes('|') && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1])) {
            const headers = splitTableCells(line)
            const aligns = parseTableAligns(lines[i + 1])
            const rows: string[][] = []
            i += 2
            while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
                rows.push(splitTableCells(lines[i]))
                i += 1
            }
            blocks.push({ type: 'table', headers, aligns, rows })
            continue
        }

        // 4. 引用块 > ...
        if (/^\s{0,3}>\s?/.test(line)) {
            const qLines: string[] = []
            while (i < lines.length && (/^\s{0,3}>\s?/.test(lines[i]) || (lines[i].trim() && qLines.length && !/^(#{1,6}\s|[-*+]\s|\d+[.)]\s)/.test(lines[i].trim())))) {
                qLines.push(lines[i].replace(/^\s{0,3}>\s?/, ''))
                i += 1
            }
            blocks.push({ type: 'quote', lines: qLines })
            continue
        }

        // 5. 有序 / 无序 / 任务列表
        const firstList = isListLine(line)
        if (firstList) {
            const items: Array<{ text: string; checked?: boolean; indent: number }> = [
                { text: firstList.text, checked: firstList.checked, indent: firstList.indent }
            ]
            const ordered = firstList.ordered
            i += 1
            while (i < lines.length) {
                const cur = lines[i]
                if (!cur.trim()) {
                    // 跳过单空行看下一行是否仍是列表项
                    if (i + 1 < lines.length && isListLine(lines[i + 1])) {
                        i += 1
                        continue
                    }
                    break
                }
                const nextList = isListLine(cur)
                if (nextList) {
                    if (nextList.ordered !== ordered && nextList.indent === firstList.indent) break
                    items.push({ text: nextList.text, checked: nextList.checked, indent: nextList.indent })
                    i += 1
                } else if (/^\s{2,}\S/.test(cur)) {
                    items[items.length - 1].text += `\n${cur.trim()}`
                    i += 1
                } else {
                    break
                }
            }
            blocks.push({ type: 'list', ordered, items })
            continue
        }

        // 6. 普通段落
        const paraLines: string[] = []
        while (i < lines.length) {
            const cur = lines[i]
            const tCur = cur.trim()
            if (!tCur) break
            if (/^(#{1,6}\s|(?:[-*_]\s*){3,}$|\s{0,3}>\s?)/.test(cur)) break
            if (isListLine(cur)) break
            if (cur.includes('|') && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1])) break
            paraLines.push(cur)
            i += 1
        }
        blocks.push({ type: 'paragraph', text: paraLines.join('\n') })
    }

    return blocks
}

function renderProseBlocks(
    text: string,
    onOpenLocation: (ref: FileLocationRef) => void,
    keyPrefix: string
): ReactNode {
    const mdBlocks = parseProseMarkdown(text)
    if (!mdBlocks.length) return null

    return mdBlocks.map((blk, idx) => {
        const key = `${keyPrefix}-${idx}`
        if (blk.type === 'heading') {
            const Tag = `h${Math.min(6, Math.max(1, blk.level))}` as 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6'
            return (
                <Tag key={key} className={`ai-md-h ai-md-h${blk.level}`}>
                    {renderInlineText(blk.text, onOpenLocation)}
                </Tag>
            )
        }
        if (blk.type === 'hr') {
            return <hr key={key} className="ai-md-hr" />
        }
        if (blk.type === 'quote') {
            return (
                <blockquote key={key} className="ai-md-quote">
                    {renderProseBlocks(blk.lines.join('\n'), onOpenLocation, `${key}-q`)}
                </blockquote>
            )
        }
        if (blk.type === 'table') {
            return (
                <div key={key} className="ai-md-table-wrap">
                    <table className="ai-md-table">
                        <thead>
                            <tr>
                                {blk.headers.map((head, cIdx) => (
                                    <th key={cIdx} style={{ textAlign: blk.aligns[cIdx] || 'left' }}>
                                        {renderInlineText(head, onOpenLocation)}
                                    </th>
                                ))}
                            </tr>
                        </thead>
                        <tbody>
                            {blk.rows.map((row, rIdx) => (
                                <tr key={rIdx}>
                                    {blk.headers.map((_, cIdx) => (
                                        <td key={cIdx} style={{ textAlign: blk.aligns[cIdx] || 'left' }}>
                                            {renderInlineText(row[cIdx] ?? '', onOpenLocation)}
                                        </td>
                                    ))}
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )
        }
        if (blk.type === 'list') {
            const ListTag = blk.ordered ? 'ol' : 'ul'
            const baseIndent = Math.min(...blk.items.map(it => it.indent))
            return (
                <ListTag key={key} className={blk.ordered ? 'ai-md-list ai-md-ol' : 'ai-md-list ai-md-ul'}>
                    {blk.items.map((item, liIdx) => {
                        const nestLevel = Math.max(0, Math.floor((item.indent - baseIndent) / 2))
                        const lines = item.text.split('\n')
                        return (
                            <li
                                key={liIdx}
                                className={item.checked !== undefined ? 'ai-md-task' : undefined}
                                style={nestLevel > 0 ? { marginLeft: `calc(${nestLevel * 14}px * var(--wb-scale))` } : undefined}
                            >
                                {item.checked !== undefined ? (
                                    <input
                                        type="checkbox"
                                        className="ai-md-checkbox"
                                        checked={item.checked}
                                        readOnly
                                    />
                                ) : null}
                                <span className="ai-md-li-body">
                                    {lines.map((ln, lnIdx) => (
                                        <Fragment key={lnIdx}>
                                            {lnIdx > 0 ? <br /> : null}
                                            {renderInlineText(ln, onOpenLocation)}
                                        </Fragment>
                                    ))}
                                </span>
                            </li>
                        )
                    })}
                </ListTag>
            )
        }

        const pLines = blk.text.split('\n')
        return (
            <p key={key} className="ai-md-p">
                {pLines.map((ln, lnIdx) => (
                    <Fragment key={lnIdx}>
                        {lnIdx > 0 ? <br /> : null}
                        {renderInlineText(ln, onOpenLocation)}
                    </Fragment>
                ))}
            </p>
        )
    })
}

/* ============ 智能局部补丁应用（绝不误删整文件） ============ */

const ELISION_LINE_RE = /^\s*(?:\/\/|#|\/\*+|<!--|\*)*\s*(?:\.{3,}|…)(?:\s*(?:existing|unchanged|省略|其余|其他|more).*?)?\s*(?:\*\/|-->)?\s*$/i

function isElisionLine(line: string): boolean {
    const trimmed = line.trim()
    if (!trimmed) return false
    return ELISION_LINE_RE.test(trimmed)
}

/** 根据声明行签名在基线代码中查找并衡量整块起止行 */
function tryPatchDeclarationBlock(
    baseLines: string[],
    blockLines: string[],
    hadTrailingNewline: boolean
): string | null {
    const declRe = /^(?:export\s+(?:default\s+)?)?(?:(?:async\s+)?function\s+([A-Za-z_$][\w$]*)|(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=|(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)|(?:interface|type|enum)\s+([A-Za-z_$][\w$]*)|def\s+([A-Za-z_][\w]*)\s*\(|func\s+(?:\([^)]+\)\s*)?([A-Za-z_][\w]*)\s*\()/
    const nonEmptyFirst = blockLines.find(l => l.trim().length > 0)
    if (!nonEmptyFirst) return null
    const trimmedFirst = nonEmptyFirst.trim()
    const declMatch = declRe.exec(trimmedFirst)
    if (!declMatch) {
        // 检查 CSS 选择器或对象方法签名 `name(...) {` / `.cls {`
        const cssOrMethod = /^((?:\.[A-Za-z_-][\w-]*|#[A-Za-z_-][\w-]*|(?:public|private|protected|async|static|\s)*[A-Za-z_$][\w$]*\s*\([^)]*\))(?:\s*:\s*[^={]+)?)\s*\{/.exec(trimmedFirst)
        if (!cssOrMethod) return null
        const needle = cssOrMethod[1].trim()
        const startIdx = baseLines.findIndex(l => l.trim().startsWith(needle) && l.includes('{'))
        if (startIdx < 0) return null
        const endIdx = findBraceBlockEnd(baseLines, startIdx)
        if (endIdx < startIdx) return null
        const next = [...baseLines]
        next.splice(startIdx, endIdx - startIdx + 1, ...blockLines)
        return next.join('\n') + (hadTrailingNewline ? '\n' : '')
    }

    const symName = declMatch.slice(1).find(Boolean)
    if (!symName) return null

    const candidates: number[] = []
    for (let i = 0; i < baseLines.length; i += 1) {
        const lineTrim = baseLines[i].trim()
        const m = declRe.exec(lineTrim)
        const baseSym = m?.slice(1).find(Boolean)
        if (baseSym === symName) candidates.push(i)
    }
    if (candidates.length !== 1) return null

    const startIdx = candidates[0]
    let endIdx = -1
    if (baseLines[startIdx].includes('{') || baseLines[startIdx + 1]?.trim().startsWith('{')) {
        endIdx = findBraceBlockEnd(baseLines, startIdx)
    } else if (/^\s*(?:def|class)\s+/.test(baseLines[startIdx])) {
        endIdx = findIndentBlockEnd(baseLines, startIdx)
    }
    if (endIdx < startIdx) return null

    const next = [...baseLines]
    next.splice(startIdx, endIdx - startIdx + 1, ...blockLines)
    return next.join('\n') + (hadTrailingNewline ? '\n' : '')
}

function findBraceBlockEnd(lines: string[], startIdx: number): number {
    let depth = 0
    let seenOpen = false
    for (let i = startIdx; i < lines.length; i += 1) {
        const line = lines[i]
        for (let c = 0; c < line.length; c += 1) {
            const ch = line[c]
            if (ch === '{') {
                depth += 1
                seenOpen = true
            } else if (ch === '}') {
                depth -= 1
                if (seenOpen && depth <= 0) return i
            }
        }
    }
    return -1
}

function findIndentBlockEnd(lines: string[], startIdx: number): number {
    const baseIndent = lines[startIdx].search(/\S/)
    let lastNonEmpty = startIdx
    for (let i = startIdx + 1; i < lines.length; i += 1) {
        if (!lines[i].trim()) continue
        const indent = lines[i].search(/\S/)
        if (indent <= baseIndent) break
        lastNonEmpty = i
    }
    return lastNonEmpty
}

/** 当代码块包含上下边界上下文行时，精准定位区间并仅替换该局部范围 */
function tryPatchByBoundaryAnchors(
    baseLines: string[],
    blockLines: string[],
    hadTrailingNewline: boolean
): string | null {
    const nonEmptyBlock = blockLines.filter(l => l.trim().length > 0)
    if (nonEmptyBlock.length < 3 || baseLines.length < 3) return null

    const firstLine = blockLines.find(l => l.trim().length > 0)!.trim()
    const lastLine = [...blockLines].reverse().find(l => l.trim().length > 0)!.trim()
    if (!firstLine || !lastLine || firstLine === lastLine) return null
    // 首尾锚点行都必须具备足够辨识度，绝不允许仅靠孤立 `}` / `);` 等符号截断内层代码块
    if (firstLine.length < 6 || lastLine.length < 6 || /^[}\]);,]+$/.test(lastLine)) return null

    const startHits: number[] = []
    for (let i = 0; i < baseLines.length; i += 1) {
        if (baseLines[i].trim() === firstLine) startHits.push(i)
    }
    if (!startHits.length) return null

    for (const sIdx of startHits) {
        // 如果第一行和最后一行都只在文件内形成一个合理闭合块，优先匹配最近的闭合
        for (let eIdx = sIdx + 1; eIdx < baseLines.length; eIdx += 1) {
            if (baseLines[eIdx].trim() !== lastLine) continue
            // 校验覆盖度合理：避免把第一行到文件最末尾的 `}` 误当成一个短片段
            const spanLen = eIdx - sIdx + 1
            if (spanLen <= Math.max(blockLines.length * 3, blockLines.length + 40)) {
                const next = [...baseLines]
                next.splice(sIdx, spanLen, ...blockLines)
                return next.join('\n') + (hadTrailingNewline ? '\n' : '')
            }
        }
    }
    return null
}

/** 处理包含 `// ...` 省略标记的分段局部代码 */
function tryPatchElisionSegments(
    baseLines: string[],
    blockLines: string[],
    hadTrailingNewline: boolean
): string | null {
    if (!blockLines.some(isElisionLine)) return null

    const segments: string[][] = []
    let current: string[] = []
    for (const line of blockLines) {
        if (isElisionLine(line)) {
            if (current.some(l => l.trim().length > 0)) segments.push(current)
            current = []
        } else {
            current.push(line)
        }
    }
    if (current.some(l => l.trim().length > 0)) segments.push(current)
    if (!segments.length) return null

    let working = [...baseLines]
    let matchedSegments = 0

    for (const seg of segments) {
        const joinedSeg = seg.join('\n')
        const subResult = applyCodeBlockToBaseline(
            working.join('\n') + (hadTrailingNewline ? '\n' : ''),
            { code: true, lang: '', targetPath: '', isDiff: false, text: joinedSeg },
            null
        )
        if (subResult.ok && subResult.mode !== 'full') {
            working = splitLines(subResult.text)
            matchedSegments += 1
        }
    }

    if (matchedSegments === 0) return null
    return working.join('\n') + (hadTrailingNewline ? '\n' : '')
}

/**
 * 将 diff 格式、行号区间或局部代码片段智能局部应用到目标文件基线；
 * 绝不把无法匹配的局部片段或 raw diff 直接整文件覆盖清空原代码。
 */
export function applyCodeBlockToBaseline(
    baseline: string,
    block: ParsedCodeBlock,
    selection?: { from: number; to: number; empty: boolean } | null
): PatchResult {
    const hadTrailingNewline = baseline.endsWith('\n')

    if (block.isDiff) {
        const applied = applyUnifiedOrSimpleDiff(baseline, block.text)
        if (applied !== null) return { ok: true, text: applied, mode: 'diff' }
        return {
            ok: false,
            reason: 'Diff 补丁上下文未能在目标文件中匹配到对应行，已阻止直接覆盖整文件'
        }
    }

    if (block.startLine && block.startLine >= 1 && baseline) {
        const baseLines = splitLines(baseline)
        const startIdx = Math.min(baseLines.length, block.startLine - 1)
        const endLine = block.endLine && block.endLine >= block.startLine ? block.endLine : block.startLine
        const deleteCount = Math.max(0, Math.min(baseLines.length - startIdx, endLine - block.startLine + 1))
        const insertLines = block.text.split('\n')
        const nextLines = [...baseLines]
        nextLines.splice(startIdx, deleteCount, ...insertLines)
        return {
            ok: true,
            text: nextLines.join('\n') + (hadTrailingNewline ? '\n' : ''),
            mode: 'range'
        }
    }

    const baseLines = baseline ? splitLines(baseline) : []
    const blockLines = block.text.replace(/\r\n?/g, '\n').split('\n')

    if (!baseline.trim()) {
        return { ok: true, text: block.text, mode: 'full' }
    }

    // 1. 若含 `// ...` 省略占位符，分段锚定并局部合入
    const elisionPatched = tryPatchElisionSegments(baseLines, blockLines, hadTrailingNewline)
    if (elisionPatched !== null) {
        return { ok: true, text: elisionPatched, mode: 'elision' }
    }

    // 2. 声明符号块匹配（先于边界文本锚定，按真实括号/缩进嵌套闭合定位整个函数/类）
    const symbolPatched = tryPatchDeclarationBlock(baseLines, blockLines, hadTrailingNewline)
    if (symbolPatched !== null) {
        return { ok: true, text: symbolPatched, mode: 'symbol' }
    }

    // 3. 边界上下文行锚定（首尾高辨识度上下文行精确匹配原文某区段）
    const boundaryPatched = tryPatchByBoundaryAnchors(baseLines, blockLines, hadTrailingNewline)
    if (boundaryPatched !== null) {
        return { ok: true, text: boundaryPatched, mode: 'anchor' }
    }

    // 4. 编辑器中明确框选了区域，则仅替换框选区域
    if (selection && !selection.empty) {
        return {
            ok: true,
            text: baseline.slice(0, selection.from) + block.text + baseline.slice(selection.to),
            mode: 'selection'
        }
    }

    // 5. 全文件替换安全判定：只有当代码块确实像完整文件（长度占基线 65% 以上，或包含多条 import/首行一致）才直接整文件应用
    const firstNonEmptyBase = baseLines.find(l => l.trim().length > 0)?.trim() ?? ''
    const firstNonEmptyBlock = blockLines.find(l => l.trim().length > 0)?.trim() ?? ''
    const looksLikeFullFile =
        blockLines.length >= Math.max(12, Math.floor(baseLines.length * 0.65))
        || (firstNonEmptyBase !== '' && firstNonEmptyBlock === firstNonEmptyBase && blockLines.length >= baseLines.length * 0.45)

    if (looksLikeFullFile) {
        return { ok: true, text: block.text, mode: 'full' }
    }

    return {
        ok: false,
        canForceFull: true,
        reason: '当前代码块似乎只是局部片段，未在原文件中自动匹配到目标位置；为避免直接删掉其余代码，已拦截整文件覆盖。'
    }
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
        } else if (isElisionLine(line)) {
            if (current.oldLines.length || current.newLines.length) {
                hunks.push(current)
                current = { oldStart: 1, oldLines: [], newLines: [] }
            }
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
 * 单代码块视图：显示目标文件标签、IDEA 语法高亮、可选 Diff 彩色视图切换、复制与局部智能应用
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
    const [resolvedFileKey, setResolvedFileKey] = useState('')

    const quickKey = useMemo(
        () => (block.targetPath ? resolveWorkspaceKey(block.targetPath) : ''),
        [block.targetPath]
    )

    useEffect(() => {
        if (block.isDiff || !block.targetPath) {
            setBaseline(null)
            setResolvedFileKey('')
            return
        }
        let cancelled = false
        const load = async () => {
            if (quickKey) {
                const draft = readDraft(quickKey)
                if (draft) {
                    if (!cancelled) {
                        setResolvedFileKey(quickKey)
                        setBaseline(draft)
                    }
                    return
                }
                try {
                    const file = await readFileContent(quickKey)
                    if (!cancelled) {
                        setResolvedFileKey(file.path)
                        setBaseline(file.content)
                    }
                    return
                } catch {
                    // 未展开目录或仅写文件名时走深层解析
                }
            }
            const resolved = await resolveWorkspaceFile(block.targetPath)
            if (!resolved || cancelled) {
                if (!cancelled) setBaseline(null)
                return
            }
            const draft = readDraft(resolved.key)
            if (draft) {
                setResolvedFileKey(resolved.key)
                setBaseline(draft)
                return
            }
            try {
                const file = await readFileContent(resolved.key)
                if (!cancelled) {
                    setResolvedFileKey(file.path)
                    setBaseline(file.content)
                }
            } catch {
                if (!cancelled) setBaseline(null)
            }
        }
        void load()
        return () => {
            cancelled = true
        }
    }, [block.isDiff, block.targetPath, quickKey, block.text])

    const patchedPreview = useMemo(() => {
        if (block.isDiff || baseline === null) return null
        const res = applyCodeBlockToBaseline(baseline, block, null)
        return res.ok ? res.text : null
    }, [block, baseline])

    const canCompare = !block.isDiff && baseline !== null && patchedPreview !== null && baseline !== patchedPreview

    useEffect(() => {
        if (block.isDiff) setShowDiff(true)
    }, [block.isDiff])

    const diffRows = useMemo(
        () => (showDiff ? buildColoredDiffRows(patchedPreview ?? block.text, block.isDiff ? null : baseline) : []),
        [showDiff, patchedPreview, block.text, block.isDiff, baseline]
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
                            title={`打开目标文件：${resolvedFileKey || block.targetPath}${lineBadge}`}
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
                        title={block.targetPath ? `智能局部应用到 ${block.targetPath}` : '智能应用到编辑器目标文件'}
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
 * 渲染完整 AI 消息正文（完整 Markdown 结构 + 文件跳转链接 + 彩色代码/Diff 框）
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
                <div key={index} className="ai-md-prose">
                    {renderProseBlocks(block.text, onOpenLocation, `p-${index}`)}
                </div>
            ))}
        </div>
    )
}
