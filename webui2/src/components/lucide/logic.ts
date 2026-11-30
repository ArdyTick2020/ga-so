/**--------------------------------------------
 * @author lyf
 * @since 2026-09-18
 * @description Lucide 图标名解析与尺寸归一
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

import {
    AlertCircle,
    Archive,
    ArrowUp,
    Bell,
    Brain,
    Check,
    CheckCheck,
    ChevronDown,
    ChevronLeft,
    ChevronRight,
    ChevronUp,
    Circle,
    ClipboardPaste,
    Code2,
    Copy,
    Ellipsis,
    Eye,
    File,
    FileArchive,
    FileDiff,
    FileImage,
    FilePlus,
    FileText,
    Folder,
    FolderOpen,
    FolderPlus,
    FolderTree,
    FolderUp,
    ImagePlus,
    ShieldQuestion,
    Wrench,
    GitBranch,
    LayoutGrid,
    List,
    Loader2,
    Maximize,
    Menu,
    MessageSquarePlus,
    Minus,
    MoreHorizontal,
    Paperclip,
    Pencil,
    Plus,
    Rocket,
    RotateCcw,
    Scissors,
    Search,
    Settings,
    Sparkles,
    Square,
    StopCircle,
    Terminal,
    Trash2,
    Undo2,
    Upload,
    X
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'

/// CSS 长度：数字按 px 处理，字符串原样透传（可用 calc / var / clamp）
export type CSSLength = number | string

/// 默认尺寸跟随上下文的 --wb-icon-size，未提供时回落到全局图标层级
export const DEFAULT_ICON_SIZE = 'var(--wb-icon-size, var(--icon-size-lg))'

/// 未命中图标名时的兜底图标
const FALLBACK_ICON = LayoutGrid

/// 字符串图标名作为契约，在这里映射到 Lucide 图标
const ICONS: Record<string, LucideIcon> = {
    Settings,
    Archive,
    ChevronDown,
    ChevronUp,
    ChevronRight,
    ChevronLeft,
    Brain,
    Rocket,
    Terminal,
    Ellipsis,
    MoreHorizontal,
    Pencil,
    RotateCcw,
    X,
    File,
    FileArchive,
    FilePlus,
    FileText,
    FileDiff,
    FileImage,
    FolderPlus,
    FolderTree,
    FolderUp,
    Upload,
    Circle,
    Square,
    Minus,
    Bell,
    GitBranch,
    AlertCircle,
    Maximize,
    Menu,
    Plus,
    Paperclip,
    Search,
    Folder,
    FolderOpen,
    ImagePlus,
    ShieldQuestion,
    Wrench,
    Check,
    CheckCheck,
    ArrowUp,
    Sparkles,
    List,
    ClipboardPaste,
    Copy,
    Scissors,
    Trash2,
    Undo2,
    MessageSquarePlus,
    StopCircle,
    Code2,
    Eye,
    Loader2
}

/**
 * 由字符串图标名取 Lucide 图标，未命中时用兜底图标
 * @param name 图标名
 * @returns Lucide 图标组件
 */
export function resolveIcon(name?: string): LucideIcon {
    return (name ? ICONS[name] : undefined) ?? FALLBACK_ICON
}

/**
 * 归一成可直接写进 style 的 CSS 长度：数字补 px，字符串原样返回
 * @param value 传入长度
 * @param fallback 缺省长度
 * @returns CSS 长度字符串
 */
export function toCSSLength(value?: CSSLength, fallback: CSSLength = DEFAULT_ICON_SIZE): string {
    const resolved = value ?? fallback
    return typeof resolved === 'number' ? `${resolved}px` : resolved
}
