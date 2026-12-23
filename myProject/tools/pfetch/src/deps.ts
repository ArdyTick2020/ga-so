/**
 * deps.ts — PFetch 第三方依赖软加载器（工具私有）。
 *
 * 全部依赖均为纯 JS/TS 实现、经审计（见 ../RESEARCH.md §13.9 审计表）：
 * undici（网络/代理）、jsdom（DOM 渲染）、@mozilla/readability（正文提取）、
 * turndown（HTML→Markdown）、dom-accessibility-api + aria-query（ARIA 语义）。
 * 软加载理由：与仓库既有惯例一致——依赖不 vendor 入仓；未安装时给出明确
 * 错误与固定版本安装指引，绝不静默降级到能力缺失的实现。
 * 测试/嵌入可通过各 loader 的注入参数定位模块（见 abc 中的 load* 选项，集成阶段收口）。
 */

import { PFetchError } from "../abc.ts";

type LoaderState<T> = { promise: Promise<T> | null; value: T | null };

function makeLoader<T>(specifier: string, displayName: string, pick: (mod: never) => T, installHint: string): () => Promise<T> {
	const state: LoaderState<T> = { promise: null, value: null };
	return () => {
		if (state.value) return Promise.resolve(state.value);
		if (!state.promise) {
			state.promise = import(specifier)
				.then((mod) => {
					const value = pick(mod as never);
					if (value === undefined || value === null) {
						throw new Error(`${displayName} 模块缺少预期导出`);
					}
					state.value = value;
					return value;
				})
				.catch((error) => {
					state.promise = null;
					const detail = error instanceof Error ? error.message : String(error);
					throw new PFetchError(
						"missing-dep",
						`无法加载可选依赖 ${displayName}：${detail}。请在 myProject 根目录执行 ${installHint} 后重试（其余能力按模块各自报错，不受连带降级）`,
					);
				});
		}
		return state.promise;
	};
}

/** undici 8.14.1（审计钉选：零依赖、纯 JS、engines node>=22.19） */
export const loadUndici = makeLoader<Record<string, unknown>>("undici", "undici", (m) => m as never, "npm install undici@8.14.1");

/** jsdom 31.3.0（纯 JS DOM 实现，含脚本执行的 VM 沙箱） */
export const loadJsdom = makeLoader<Record<string, unknown>>("jsdom", "jsdom", (m) => m as never, "npm install jsdom@31.3.0");

/** @mozilla/readability 0.6.0（零依赖，页面正文提取） */
export const loadReadability = makeLoader<Record<string, unknown>>(
	"@mozilla/readability",
	"@mozilla/readability",
	(m) => m as never,
	"npm install @mozilla/readability@0.6.0",
);

/** turndown 7.2.2（零依赖，HTML→Markdown） */
export const loadTurndown = makeLoader<unknown>(
	"turndown",
	"turndown",
	(m) => ((m as { default?: unknown }).default ?? (m as unknown)) as never,
	"npm install turndown@7.2.2",
);

/** dom-accessibility-api 0.7.1（getRole/computeAccessibleName） */
export const loadDomA11y = makeLoader<Record<string, unknown>>(
	"dom-accessibility-api",
	"dom-accessibility-api",
	(m) => m as never,
	"npm install dom-accessibility-api@0.7.1",
);

/** aria-query 5.3.2（角色定义表） */
export const loadAriaQuery = makeLoader<Record<string, unknown>>(
	"aria-query",
	"aria-query",
	(m) => m as never,
	"npm install aria-query@5.3.2",
);
