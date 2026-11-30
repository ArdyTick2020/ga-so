/**--------------------------------------------
 * @author lyf
 * @since 2026-11-25
 * @description 代码格式化：按扩展名懒加载 Prettier 解析器，失败时原样抛错由调用方提示
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

import type { Plugin } from 'prettier'

/// 解析器键：决定加载哪个 Prettier 插件
type ParserKey = 'typescript' | 'babel' | 'postcss' | 'html' | 'markdown' | 'yaml'

/// 扩展名 → Prettier parser 名
const PARSER_BY_EXT: Record<string, { parser: string; plugin: ParserKey }> = {
    ts: { parser: 'typescript', plugin: 'typescript' },
    tsx: { parser: 'typescript', plugin: 'typescript' },
    js: { parser: 'babel', plugin: 'babel' },
    jsx: { parser: 'babel', plugin: 'babel' },
    mjs: { parser: 'babel', plugin: 'babel' },
    cjs: { parser: 'babel', plugin: 'babel' },
    json: { parser: 'json', plugin: 'babel' },
    css: { parser: 'css', plugin: 'postcss' },
    scss: { parser: 'scss', plugin: 'postcss' },
    less: { parser: 'less', plugin: 'postcss' },
    html: { parser: 'html', plugin: 'html' },
    vue: { parser: 'vue', plugin: 'html' },
    md: { parser: 'markdown', plugin: 'markdown' },
    markdown: { parser: 'markdown', plugin: 'markdown' },
    yml: { parser: 'yaml', plugin: 'yaml' },
    yaml: { parser: 'yaml', plugin: 'yaml' }
}

/// 插件加载缓存：同一语言只加载一次
const pluginCache = new Map<ParserKey, Promise<Plugin>>()

/**
 * 懒加载 Prettier 插件
 * @param key 插件键
 * @returns 插件模块
 */
function loadPlugin(key: ParserKey): Promise<Plugin> {
    const cached = pluginCache.get(key)
    if (cached) return cached
    const task = (async () => {
        switch (key) {
            case 'typescript':
                return import('prettier/plugins/typescript')
            case 'postcss':
                return import('prettier/plugins/postcss')
            case 'html':
                return import('prettier/plugins/html')
            case 'markdown':
                return import('prettier/plugins/markdown')
            case 'yaml':
                return import('prettier/plugins/yaml')
            default:
                return import('prettier/plugins/babel')
        }
    })()
    pluginCache.set(key, task)
    return task
}

/**
 * 该扩展名是否支持格式化
 * @param ext 扩展名（不带点）
 * @returns 是否支持
 */
export function canFormat(ext?: string): boolean {
    return !!PARSER_BY_EXT[(ext ?? '').toLowerCase()]
}

/**
 * 格式化文本
 * @param text 原始文本
 * @param ext 扩展名（不带点）
 * @param preserveTrailingNewline 是否保留原文本结尾换行形态（局部格式化选区时避免强行多插空行）
 * @returns 格式化结果
 */
export async function formatText(text: string, ext?: string, preserveTrailingNewline = false): Promise<string> {
    const config = PARSER_BY_EXT[(ext ?? '').toLowerCase()]
    if (!config) throw new Error(`暂不支持格式化 .${ext || '未知'} 文件`)
    const [prettier, plugin] = await Promise.all([
        import('prettier/standalone'),
        loadPlugin(config.plugin)
    ])
    const formatted = await prettier.format(text, {
        parser: config.parser,
        plugins: [plugin as Plugin],
        printWidth: 120,
        tabWidth: 4,
        useTabs: false,
        semi: false,
        singleQuote: true,
        trailingComma: 'none',
        endOfLine: 'lf'
    })
    if (preserveTrailingNewline && !text.endsWith('\n') && formatted.endsWith('\n')) {
        return formatted.slice(0, -1)
    }
    return formatted
}
