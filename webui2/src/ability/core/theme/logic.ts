/**--------------------------------------------
 * @author lyf
 * @since 2026-11-23
 * @description 主题逻辑：浅色 / 深色切换，写入根节点 class 与本地存储
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

import { onRef } from '@/utils'

/// 主题模式：浅色或深色
export type ThemeMode = 'light' | 'dark'

/// 本地存储键：刷新后保持上次选择
const STORAGE_KEY = 'ardy.workbench.theme'

/// 版本号只负责驱动订阅
const state = onRef({
    version: 0 as number
})

/// 当前主题
let theme: ThemeMode = 'light'

/**
 * 把主题写到根节点：所有 token 与 .dark 选择器都会跟随切换
 * @param mode 主题模式
 */
function apply(mode: ThemeMode): void {
    const root = document.documentElement
    root.classList.toggle('dark', mode === 'dark')
    root.dataset.theme = mode
    root.style.colorScheme = mode
}

/**
 * 从本地存储还原上次选择
 * @returns 主题模式
 */
function restore(): ThemeMode {
    try {
        return window.localStorage.getItem(STORAGE_KEY) === 'dark' ? 'dark' : 'light'
    } catch {
        return 'light'
    }
}

/**
 * 读取当前主题：渲染期读取即建立订阅
 * @returns 主题模式
 */
export function readTheme(): ThemeMode {
    Number(state.version)
    return theme
}

/**
 * 切换主题并持久化
 * @param mode 目标主题
 */
export function setTheme(mode: ThemeMode): void {
    if (mode === theme) return
    theme = mode
    try {
        window.localStorage.setItem(STORAGE_KEY, mode)
    } catch {
        /// 隐私模式下写入失败不影响本次切换
    }
    apply(mode)
    state.version = Number(state.version) + 1
}

/**
 * 在浅色与深色之间互切
 */
export function toggleTheme(): void {
    setTheme(theme === 'dark' ? 'light' : 'dark')
}

/// 模块加载即应用，避免首帧闪白
theme = restore()
apply(theme)
