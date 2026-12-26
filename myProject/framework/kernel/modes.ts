/**
 * Kernel 层规范：交互模式契约（propmt-6 职责审计后保留，spec §5）。
 * 模式表、只读工具集与工具过滤实现位于 other/kernel/modes.ts。
 */
export type Mode = "default" | "plan" | "review";
