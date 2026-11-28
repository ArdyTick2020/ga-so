import type { Dirent } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { Injectable, Optional } from "@nestjs/common";
import { appConfig } from "../../../config/app.config";
import { AppException } from "../../../common/errors";
import { LspService } from "../../runtime-editor/lsp/lsp.service";
import { WorkspaceWatchService } from "./workspace-watch.service";
import type {
	CreateEntryBody,
	FileContent,
	NodeKind,
	RenameBody,
	WorkspaceChildrenResponse,
	WorkspaceNode,
	WorkspaceTree,
	WriteFileBody,
} from "./workspace.types";

/// 目录树默认初始展开深度（更深层通过 /workspace/children 按需懒加载）
const DEFAULT_DEPTH = 2;
const MAX_ALLOWED_DEPTH = 6;

/// 单次目录 peek 子目录数量的并发批次上限与目录数量上限，避免巨型目录阻塞接口
const PEEK_CONCURRENCY = 16;
const MAX_PEEK_FOLDERS = 160;

/// 复用单一 Collator，避免排序时反复构造对象导致大目录耗时暴涨
const ZH_COLLATOR = new Intl.Collator("zh-Hans-CN");

/// 不参与展示的目录 / 文件：依赖、构建产物、工具缓存与 agent 数据
const IGNORED = new Set([
	"node_modules",
	".git",
	"dist",
	"build",
	"coverage",
	".cache",
	".trae",
	".trae-html-share-packages",
	".screenshots",
	".mini-pi",
	".pi-agent",
	".vscode",
	".attachments",
	".DS_Store",
	"__pycache__",
	".idea",
	".venv",
	"venv",
	".next",
	".nuxt",
	".turbo",
	".pytest_cache",
]);

/**
 * 工作区文件服务：所有路径都限制在全局工作区根内
 * 根目录固定为 webserver/src/resource/META-INF/target，可用 WORKSPACE_ROOT 覆盖
 */
@Injectable()
export class WorkspaceService {
	private readonly root: string;
	private readonly rootKey: string;

	constructor(
		@Optional() private readonly lsp?: LspService,
		@Optional() private readonly watch?: WorkspaceWatchService,
	) {
		const config = appConfig();
		this.root = path.resolve(config.workspaceRoot);
		this.rootKey = `/${path.basename(this.root)}`;
	}

	/** 根节点 key：前端保存的目录记录与树 key 共用这一套 */
	get rootKeyValue(): string {
		return this.rootKey;
	}

	/** 确保工作区根存在（首次启动时自动创建） */
	async ensureRoot(): Promise<void> {
		await fs.mkdir(this.root, { recursive: true });
	}

	/** 读取工作区树（默认只读浅层，深层目录按需懒加载） */
	async readTree(depth = DEFAULT_DEPTH): Promise<WorkspaceTree> {
		await this.ensureRoot();
		const safeDepth = Math.min(Math.max(Math.floor(depth || DEFAULT_DEPTH), 1), MAX_ALLOWED_DEPTH);
		const tree = await this.readFolderNode(this.root, safeDepth);
		return { rootKey: this.rootKey, name: path.basename(this.root), tree };
	}

	/** 按需读取单个目录的直接子项（避免大目录全量遍历阻塞） */
	async readChildren(key?: string): Promise<WorkspaceChildrenResponse> {
		await this.ensureRoot();
		const abs = this.toAbs(key);
		const stat = await this.statOrThrow(abs);
		if (!stat.isDirectory()) throw AppException.badRequest("目标不是目录");
		const node = await this.readFolderNode(abs, 1);
		return {
			key: node.key,
			children: node.children ?? [],
			loaded: true,
		};
	}

	/** 读取文件内容：只允许普通文件 */
	async readFile(key?: string): Promise<FileContent> {
		const abs = this.toAbs(key);
		const stat = await this.statOrThrow(abs);
		if (!stat.isFile()) throw AppException.badRequest("目标不是文件");
		const content = await fs.readFile(abs, "utf8");
		return { path: this.toKey(abs), ext: this.extOf(path.basename(abs)), content };
	}

	/** 保存文件内容：仅增量更新该文件 LSP 索引，不再整盘失效 */
	async writeFile(body: WriteFileBody): Promise<{ ok: true }> {
		const abs = this.toAbs(body.path);
		const stat = await this.statOrThrow(abs);
		if (!stat.isFile()) throw AppException.badRequest("目标不是文件");
		const content = typeof body.content === "string" ? body.content : "";
		await fs.writeFile(abs, content, "utf8");
		this.lsp?.upsertFile(abs, content);
		const fileKey = this.toKey(abs);
		this.watch?.emitLocalChange([fileKey], [this.parentKeyOf(fileKey)]);
		return { ok: true };
	}

	/** 新建文件或目录：同名已存在时报错，不覆盖 */
	async createEntry(body: CreateEntryBody): Promise<WorkspaceNode> {
		const kind: NodeKind = body.kind === "folder" ? "folder" : "file";
		const name = this.assertName(body.name);
		const parent = this.toAbs(body.parent);
		const parentStat = await this.statOrThrow(parent);
		if (!parentStat.isDirectory()) throw AppException.badRequest("父级不是目录");

		const target = path.join(parent, name);
		if (kind === "folder") {
			await fs.mkdir(target);
		} else {
			await fs.writeFile(target, "", { encoding: "utf8", flag: "wx" });
			this.lsp?.upsertFile(target, "");
		}
		const targetKey = this.toKey(target);
		this.watch?.emitLocalChange([targetKey], [this.toKey(parent)]);
		return kind === "folder"
			? { key: targetKey, name, kind, children: [], loaded: true, hasChildren: false, hasSubdirs: false }
			: { key: targetKey, name, kind, ext: this.extOf(name) };
	}

	/** 删除文件或目录（目录递归删除） */
	async deleteEntry(key?: string): Promise<{ ok: true }> {
		const abs = this.toAbs(key);
		if (abs === this.root) throw AppException.badRequest("不能删除工作区根目录");
		await fs.rm(abs, { recursive: true, force: false });
		this.lsp?.removePath(abs);
		const targetKey = this.toKey(abs);
		this.watch?.emitLocalChange([targetKey], [this.parentKeyOf(targetKey)]);
		return { ok: true };
	}

	/** 重命名：只改同一父级下的名称，同名不覆盖 */
	async rename(body: RenameBody): Promise<{ ok: true }> {
		const abs = this.toAbs(body.path);
		if (abs === this.root) throw AppException.badRequest("不能重命名工作区根目录");
		const name = this.assertName(body.name);
		const target = path.join(path.dirname(abs), name);
		if (target !== abs) {
			if (await this.exists(target)) throw AppException.conflict("同名文件已存在");
			await fs.rename(abs, target);
			this.lsp?.removePath(abs);
			this.lsp?.handleDiskEvents([this.toKey(target).replace(`${this.rootKey}/`, "")], [this.toKey(path.dirname(abs)).replace(`${this.rootKey}/`, "")], false);
			const parentKey = this.toKey(path.dirname(abs));
			this.watch?.emitLocalChange([this.toKey(abs), this.toKey(target)], [parentKey]);
		}
		return { ok: true };
	}

	private parentKeyOf(key: string): string {
		if (key === this.rootKey) return this.rootKey;
		const idx = key.lastIndexOf("/");
		return idx > this.rootKey.length ? key.slice(0, idx) : this.rootKey;
	}

	/** 绝对路径 → 节点 key */
	private toKey(abs: string): string {
		const relative = path.relative(this.root, abs).split(path.sep).join("/");
		return relative ? `${this.rootKey}/${relative}` : this.rootKey;
	}

	/** 节点 key → 绝对路径，越界直接拒绝 */
	private toAbs(key?: string): string {
		const raw = typeof key === "string" && key ? key : this.rootKey;
		const relative =
			raw === this.rootKey
				? ""
				: raw.startsWith(`${this.rootKey}/`)
					? raw.slice(this.rootKey.length + 1)
					: raw.replace(/^\/+/, "");
		const abs = path.resolve(this.root, relative);
		if (abs !== this.root && !abs.startsWith(this.root + path.sep)) {
			throw AppException.badRequest("路径超出工作区范围");
		}
		return abs;
	}

	/** 取扩展名：无扩展名返回空串 */
	private extOf(name: string): string {
		const index = name.lastIndexOf(".");
		return index > 0 ? name.slice(index + 1).toLowerCase() : "";
	}

	/** 校验新建 / 重命名用的名称 */
	private assertName(name?: unknown): string {
		const value = typeof name === "string" ? name.trim() : "";
		if (!value || value === "." || value === ".." || /[\\/:*?"<>|]/.test(value)) {
			throw AppException.badRequest("名称不合法");
		}
		return value;
	}

	/** 同级排序：目录在前，名称按中文比较（复用 Collator） */
	private compareNodes(a: WorkspaceNode, b: WorkspaceNode): number {
		if (a.kind !== b.kind) return a.kind === "folder" ? -1 : 1;
		return ZH_COLLATOR.compare(a.name, b.name);
	}

	/**
	 * 快速读取目录节点：
	 * - depth > 0 时展开当前层并递归 depth - 1 层；
	 * - depth === 0 时不再递归遍历子目录，改为轻量 opendir peek 首条子项。
	 */
	private async readFolderNode(abs: string, depth: number): Promise<WorkspaceNode> {
		const name = path.basename(abs);
		const key = this.toKey(abs);

		let entries: Dirent[];
		try {
			entries = await fs.readdir(abs, { withFileTypes: true });
		} catch (cause) {
			throw this.mapFsError(cause);
		}

		const folders: Dirent[] = [];
		const children: WorkspaceNode[] = [];

		for (const entry of entries) {
			if (IGNORED.has(entry.name)) continue;
			if (entry.isSymbolicLink()) continue;
			if (entry.isDirectory()) {
				folders.push(entry);
			} else if (entry.isFile()) {
				children.push({
					key: `${key}/${entry.name}`,
					name: entry.name,
					kind: "file",
					ext: this.extOf(entry.name),
				});
			}
		}

		if (depth > 1) {
			for (let i = 0; i < folders.length; i += PEEK_CONCURRENCY) {
				const slice = folders.slice(i, i + PEEK_CONCURRENCY);
				const subNodes = await Promise.all(
					slice.map((entry) => this.readFolderNode(path.join(abs, entry.name), depth - 1)),
				);
				children.push(...subNodes);
			}
		} else {
			// 只展开本层，子文件夹标记为未加载（loaded: false）并轻量探测前 N 个是否非空
			const peekLimit = Math.min(folders.length, MAX_PEEK_FOLDERS);
			for (let i = 0; i < peekLimit; i += PEEK_CONCURRENCY) {
				const slice = folders.slice(i, i + PEEK_CONCURRENCY);
				const hints = await Promise.all(
					slice.map((entry) => this.peekFolder(path.join(abs, entry.name))),
				);
				slice.forEach((entry, idx) => {
					const hint = hints[idx];
					children.push({
						key: `${key}/${entry.name}`,
						name: entry.name,
						kind: "folder",
						loaded: false,
						hasChildren: hint.hasChildren,
						hasSubdirs: hint.hasSubdirs,
						children: [],
					});
				});
			}
			for (let i = peekLimit; i < folders.length; i += 1) {
				const entry = folders[i];
				children.push({
					key: `${key}/${entry.name}`,
					name: entry.name,
					kind: "folder",
					loaded: false,
					hasChildren: true,
					hasSubdirs: true,
					children: [],
				});
			}
		}

		children.sort((a, b) => this.compareNodes(a, b));
		return {
			key,
			name,
			kind: "folder",
			loaded: true,
			hasChildren: children.length > 0,
			hasSubdirs: folders.length > 0,
			children,
		};
	}

	/** 轻量探测目录是否非空及是否包含子目录（不读取整个子目录数组） */
	private async peekFolder(abs: string): Promise<{ hasChildren: boolean; hasSubdirs: boolean }> {
		let dir: import("node:fs").Dir | null = null;
		let hasChildren = false;
		let hasSubdirs = false;
		try {
			dir = await fs.opendir(abs);
			let seen = 0;
			for await (const entry of dir) {
				seen += 1;
				if (IGNORED.has(entry.name) || entry.isSymbolicLink()) continue;
				if (entry.isDirectory()) {
					hasChildren = true;
					hasSubdirs = true;
					break;
				}
				if (entry.isFile()) {
					hasChildren = true;
				}
				// 最多扫前 40 个条目即可判定，超大目录不拖慢
				if (seen >= 40) {
					hasSubdirs = true;
					break;
				}
			}
		} catch {
			return { hasChildren: false, hasSubdirs: false };
		} finally {
			if (dir) {
				try {
					await dir.close();
				} catch {
					// 忽略重复 close
				}
			}
		}
		return { hasChildren, hasSubdirs };
	}

	/** stat 并把 ENOENT 映射成 404 */
	private async statOrThrow(abs: string): Promise<import("node:fs").Stats> {
		try {
			return await fs.stat(abs);
		} catch (cause) {
			throw this.mapFsError(cause);
		}
	}

	/** 文件系统错误 → 可读业务异常 */
	private mapFsError(cause: unknown): AppException {
		const code = (cause as NodeJS.ErrnoException | undefined)?.code;
		const message = cause instanceof Error ? cause.message : "文件系统错误";
		if (code === "ENOENT") return AppException.notFound("文件或目录不存在");
		if (code === "EEXIST") return AppException.conflict("同名文件已存在");
		if (code === "EACCES" || code === "EPERM") return AppException.forbidden("没有访问权限");
		return new AppException(500, message);
	}

	/** 目标是否存在 */
	private async exists(abs: string): Promise<boolean> {
		try {
			await fs.access(abs);
			return true;
		} catch {
			return false;
		}
	}
}
