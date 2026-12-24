/**
 * accessibility.ts — PFetch 无障碍结构层（ARIA 近似快照）。
 *
 * 重要语义边界：本层在 jsdom DOM 上计算 ARIA 结构（dom-accessibility-api
 * 的 getRole/computeAccessibleName + aria-query 角色表），产出的是
 * "ARIA 结构近似快照"，不是真实浏览器的 Accessibility Tree：
 * 无浏览器渲染树、无计算样式级联的完整可见性判定（isInaccessible 在
 * jsdom 下仅能利用有限样式信息）、无焦点顺序。模式上如实标注
 * mode="aria-approx"，Agent 不应将其等同于浏览器 AX 树。
 *
 * 降级：aria 依赖不可加载时回退纯文本行（mode="text-fallback"），并在
 * tool 输出中明示，不静默冒充语义快照。
 */

import { loadDomA11y, loadAriaQuery } from "./deps.ts";
import type { AriaNode, AriaSnapshot } from "../abc.ts";

/** 依赖注入钩子（测试用） */
export interface A11yHooks {
	loadDomA11yImpl?: () => Promise<Record<string, unknown>>;
	loadAriaQueryImpl?: () => Promise<Record<string, unknown>>;
}

export interface AriaSnapshotOptions {
	/** 语义节点上限，默认 500 */
	maxNodes?: number;
	/** 单文本截断字数，默认 200 */
	maxTextChars?: number;
}

type ElementLike = {
	nodeType: number;
	tagName?: string;
	textContent?: string | null;
	ownerDocument?: unknown;
	childNodes?: ArrayLike<ElementLike>;
	getAttribute?: (name: string) => string | null;
};

type DomA11yApi = {
	getRole: (el: unknown) => string | null;
	computeAccessibleName: (el: unknown) => string;
	isInaccessible: (el: unknown) => boolean;
};

const GENERIC_ROLES = new Set(["generic", "presentation", "none"]);
const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "SVG", "CANVAS"]);

function cleanText(s: string): string {
	return s.replace(/\s+/g, " ").trim();
}

function truncate(s: string, n: number): string {
	return s.length > n ? s.slice(0, n) + "…" : s;
}

function directText(el: ElementLike): string {
	let out = "";
	const walk = (node: ElementLike, depth: number): void => {
		if (depth > 6) return;
		const children = node.childNodes ? Array.from(node.childNodes) : [];
		for (const child of children) {
			if (child.nodeType === 3) out += child.textContent ?? "";
			else if (child.nodeType === 1) walk(child, depth + 1);
		}
	};
	walk(el, 0);
	return cleanText(out);
}

function headingLevel(el: ElementLike): number | undefined {
	const ariaLevel = el.getAttribute?.("aria-level");
	if (ariaLevel) {
		const n = Number.parseInt(ariaLevel, 10);
		if (Number.isFinite(n)) return n;
	}
	const m = /^H([1-6])$/.exec(el.tagName ?? "");
	return m ? Number(m[1]) : undefined;
}

/**
 * 构建 ARIA 近似快照。
 *
 * 遍历规则：自 body 做 DFS；脚本/样式等跳过；不可见节点跳过；
 * generic 角色且无语义文本的容器穿透（子节点上提）；语义节点输出
 * role/name/text/leve​l；超出 maxNodes 后按上限截断并标记 truncated。
 */
export async function buildAriaSnapshot(
	doc: {
		title?: string;
		URL?: string;
		body?: ElementLike | null;
		documentElement?: ElementLike;
	},
	options: AriaSnapshotOptions = {},
	hooks: A11yHooks = {},
): Promise<AriaSnapshot> {
	const maxNodes = options.maxNodes ?? 500;
	const maxTextChars = options.maxTextChars ?? 200;
	const url = doc.URL ?? "";
	const title = doc.title ?? "";

	let api: DomA11yApi | null = null;
	try {
		const [domApi, ariaQuery] = await Promise.all([
			(hooks.loadDomA11yImpl ? hooks.loadDomA11yImpl() : loadDomA11y()) as Promise<Record<string, any>>,
			(hooks.loadAriaQueryImpl ? hooks.loadAriaQueryImpl() : loadAriaQuery()) as Promise<Record<string, any>>,
		]);
		if (typeof domApi.getRole === "function" && typeof domApi.computeAccessibleName === "function" && ariaQuery.roles) {
			api = domApi as DomA11yApi;
		}
	} catch {
		api = null;
	}

	const root = doc.body ?? doc.documentElement;
	if (!root) {
		return { mode: "text-fallback", url, title, nodeCount: 0, truncated: false, lines: [] };
	}

	if (!api) {
		// 依赖缺失降级：纯文本行（每块级元素一至数行求粗提取）
		const text = cleanText(root.textContent ?? "");
		const lines = text ? [truncate(text, 4000)] : [];
		return { mode: "text-fallback", url, title, nodeCount: lines.length, truncated: false, lines };
	}

	let count = 0;
	let truncated = false;
	const visit = (el: ElementLike): AriaNode[] => {
		if (el.nodeType !== 1) return [];
		const tag = (el.tagName ?? "").toUpperCase();
		if (SKIP_TAGS.has(tag)) return [];

		let inaccessible = false;
		try {
			inaccessible = api!.isInaccessible(el);
		} catch {
			inaccessible = false;
		}
		if (inaccessible) return [];

		let role: string | null = null;
		try {
			role = api!.getRole(el);
		} catch {
			role = null;
		}
		const children: AriaNode[] = [];
		for (const child of Array.from(el.childNodes ?? [])) {
			if (child.nodeType === 1) children.push(...visit(child));
		}
		const text = directText(el);

		// generic 容器穿透：无独立语义、无名称时只上提子节点。
		if (!role || GENERIC_ROLES.has(role)) {
			return children;
		}

		count++;
		if (count > maxNodes) {
			truncated = true;
			return [];
		}
		let name = "";
		try {
			name = cleanText(api!.computeAccessibleName(el) ?? "");
		} catch {
			name = "";
		}
		const node: AriaNode = { role };
		if (name) node.name = truncate(name, 120);
		// 段落/列表项/单元格等容器型语义节点附带文本叶子（名称通常不含全部文本）。
		if (["paragraph", "listitem", "cell", "heading"].includes(role) && text) {
			node.text = truncate(text, maxTextChars);
		}
		const level = headingLevel(el);
		if (level !== undefined) node.level = level;
		if (children.length) node.children = children;
		return [node];
	};

	const top = visit(root);
	const tree: AriaNode = { role: "document", name: title || undefined, children: top };
	// document 根节点不计入 nodeCount 的语义计数上限（统计口径与截断判定独立）。
	return { mode: "aria-approx", url, title, nodeCount: count, truncated, tree };
}

/** 将快照树渲染为缩进文本（Agent 可读、确定性输出） */
export function renderAriaSnapshot(snapshot: AriaSnapshot): string {
	if (snapshot.mode === "text-fallback") {
		return (snapshot.lines ?? []).join("\n");
	}
	const lines: string[] = [];
	const walk = (node: AriaNode, depth: number): void => {
		const indent = "  ".repeat(depth);
		let line = `${indent}- ${node.role}`;
		if (node.level !== undefined) line += ` [level=${node.level}]`;
		if (node.name) line += ` "${node.name}"`;
		if (node.text) line += `: ${node.text}`;
		lines.push(line);
		for (const child of node.children ?? []) walk(child, depth + 1);
	};
	if (snapshot.tree) walk(snapshot.tree, 0);
	if (snapshot.truncated) lines.push(`…（节点数超过上限已截断，nodeCount=${snapshot.nodeCount}）`);
	return lines.join("\n");
}
