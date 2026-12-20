/**
 * src/config.ts — Listf 配置（Broot conf/default.toml 等价）。
 *
 * Broot v1.63.0（MIT，© 2018 Canop）在 src/conf/default.rs 提供默认选项；listf 取其
 * 目录浏览相关子集，默认值与 Broot 行为对齐：
 *   show_hidden/respect_git_ignore 默认 true；sort 默认 name（Broot Sort::None 整树）；
 *   show_sizes/counts/dates/git 默认 false；trim_root 默认 false。
 * 配置优先级：内置默认 < 可选配置文件 < 调用参数覆盖。
 */

import * as fs from "fs";
import type { ListfConfig, ListfParams } from "../abc.ts";

export const DEFAULT_CONFIG: ListfConfig = {
	showHidden: false, // Broot show_hidden 默认 false；与现有 ls 工具一致
	onlyDirs: false,
	respectGitIgnore: true,
	sort: "name",
	showSizes: false,
	showCounts: false,
	showDates: false,
	showPermissions: false,
	showGit: false,
	gitFilter: false,
	trimRoot: false,
	limit: 200,
	maxDepth: 2, // 兼容旧 listf 默认深度 2（Broot 本身不限）
	pattern: undefined,
	patternIsRegex: false,
	dateTimeFormat: "YYYY-MM-DD HH:mm",
};

/** 读取可选 JSON 配置文件（与 Broot 的 conf 文件概念对应） */
export function loadConfigFile(file?: string): Partial<ListfConfig> {
	if (!file) return {};
	try {
		const raw = fs.readFileSync(file, "utf8");
		return JSON.parse(raw) as Partial<ListfConfig>;
	} catch {
		return {};
	}
}

/** 合并：默认 < 文件 < 参数 */
export function buildConfig(
	params: ListfParams,
	fileConfig: Partial<ListfConfig>,
): ListfConfig {
	const cfg: ListfConfig = { ...DEFAULT_CONFIG, ...fileConfig };
	if (params.showHidden !== undefined) cfg.showHidden = params.showHidden;
	if (params.onlyDirs !== undefined) cfg.onlyDirs = params.onlyDirs;
	if (params.respectGitIgnore !== undefined) cfg.respectGitIgnore = params.respectGitIgnore;
	if (params.sort !== undefined) cfg.sort = params.sort;
	if (params.showSizes !== undefined) cfg.showSizes = params.showSizes;
	if (params.showCounts !== undefined) cfg.showCounts = params.showCounts;
	if (params.showDates !== undefined) cfg.showDates = params.showDates;
	if (params.showPermissions !== undefined) cfg.showPermissions = params.showPermissions;
	if (params.showGit !== undefined) cfg.showGit = params.showGit;
	if (params.gitFilter !== undefined) cfg.gitFilter = params.gitFilter;
	if (params.trimRoot !== undefined) cfg.trimRoot = params.trimRoot;
	if (params.limit !== undefined) cfg.limit = Math.max(1, Number(params.limit) || DEFAULT_CONFIG.limit);
	if (params.pattern !== undefined) cfg.pattern = params.pattern;
	if (params.patternIsRegex !== undefined) cfg.patternIsRegex = params.patternIsRegex;

	// 旧 listf 参数 depth 映射到 maxDepth
	if (params.depth !== undefined) {
		const d = Number(params.depth);
		cfg.maxDepth = Number.isFinite(d) && d > 0 ? d : undefined;
	}
	return cfg;
}
