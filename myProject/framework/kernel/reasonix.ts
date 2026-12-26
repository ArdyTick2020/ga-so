/**
 * Kernel 层规范：Reasonix 防死循环/优化引擎契约（propmt-6 职责审计后保留，spec §5）。
 * 引擎执行、相似度指纹、历史收缩与工具排序实现位于 other/kernel/reasonix.ts。
 */
export type ReasonixMode = "normal" | "idle_observation" | "correcting" | "loop_halted";

export interface ReasonixStepRecord {
	turn: number;
	textHash: string;
	textSample: string;
	toolSignatures: string[];
	resultSignatures: string[];
	progressSignals: number;
	ts: number;
}

export interface ReasonixLoopDecision {
	mode: ReasonixMode;
	suspicionScore: number;
	confirmedLoop: boolean;
	reason: string;
	repeatedPattern?: string;
	bannedSignatures: string[];
	tokensSpentDuringIdle: number;
}

export interface ReasonixOptimizationMetrics {
	turnIndex: number;
	baselineTokens: number;
	optimizedTokens: number;
	savedTokens: number;
	turnSavingsRatio: number;
	cumulativeBaselineTokens: number;
	cumulativeOptimizedTokens: number;
	cumulativeSavedTokens: number;
	cumulativeSavingsRatio: number;
	targetSavingsRatio: number;
	strippedThinkingTurns: number;
	shrunkToolMessages: number;
}
