import * as fs from "node:fs/promises";
import * as path from "node:path";
import { Injectable, Logger, Optional } from "@nestjs/common";
import { appConfig } from "../../../config/app.config";
import { AppException } from "../../../common/errors";
import { LspService } from "../../runtime-editor/lsp/lsp.service";
import type {
	CreateEntryBody,
	FileContent,
	NodeKind,
	RenameBody,
	WorkspaceNode,
	WorkspaceTree,
	WriteFileBody,
} from "./workspace.types";

/// 目录树最大递归层数：防止异常深层目录拖垮接口
const MAX_DEPTH = 16;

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
]);

/**
 * 工作区文件服务：所有路径都限制在全局工作区根内
 * 根目录固定为 webserver/src/resource/META-INF/target，可用 WORKSPACE_ROOT 覆盖
 */
@Injectable()
export class WorkspaceService {
	private readonly logger = new Logger("Workspace");
	private readonly root: string;
	private readonly rootKey: string;

	constructor(@Optional() private readonly lsp?: LspService) {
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
		this.logger.log(`工作区根: ${this.root}`);
	}

	/** 读取整棵工作区树 */
	async readTree(): Promise<WorkspaceTree> {
		await this.ensureRoot();
		const tree = await this.readNode(this.root, MAX_DEPTH);
		return { rootKey: this.rootKey, name: path.basename(this.root), tree };
	}

	/** 读取文件内容：只允许普通文件 */
	async readFile(key?: string): Promise<FileContent> {
		const abs = this.toAbs(key);
		const stat = await this.statOrThrow(abs);
		if (!stat.isFile()) throw AppException.badRequest("目标不是文件");
		const content = await fs.readFile(abs, "utf8");
		return { path: this.toKey(abs), ext: this.extOf(path.basename(abs)), content };
	}

	/** 保存文件内容 */
	async writeFile(body: WriteFileBody): Promise<{ ok: true }> {
		const abs = this.toAbs(body.path);
		const stat = await this.statOrThrow(abs);
		if (!stat.isFile()) throw AppException.badRequest("目标不是文件");
		const content = typeof body.content === "string" ? body.content : "";
		await fs.writeFile(abs, content, "utf8");
		this.lsp?.invalidate();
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
			// wx：目标已存在时直接报错，避免覆盖原文件
			await fs.writeFile(target, "", { encoding: "utf8", flag: "wx" });
		}
		this.lsp?.invalidate();
		return kind === "folder"
			? { key: this.toKey(target), name, kind, children: [] }
			: { key: this.toKey(target), name, kind, ext: this.extOf(name) };
	}

	/** 删除文件或目录（目录递归删除） */
	async deleteEntry(key?: string): Promise<{ ok: true }> {
		const abs = this.toAbs(key);
		if (abs === this.root) throw AppException.badRequest("不能删除工作区根目录");
		await fs.rm(abs, { recursive: true, force: false });
		this.lsp?.invalidate();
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
			this.lsp?.invalidate();
		}
		return { ok: true };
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

	/** 同级排序：目录在前，名称按中文比较 */
	private compareNodes(a: WorkspaceNode, b: WorkspaceNode): number {
		if (a.kind !== b.kind) return a.kind === "folder" ? -1 : 1;
		return a.name.localeCompare(b.name, "zh-Hans-CN");
	}

	/** 递归读取节点：目录按剩余层数展开 */
	private async readNode(abs: string, depth: number): Promise<WorkspaceNode> {
		const stat = await this.statOrThrow(abs);
		const name = path.basename(abs);

		if (!stat.isDirectory()) {
			return { key: this.toKey(abs), name, kind: "file", ext: this.extOf(name) };
		}

		const node: WorkspaceNode = { key: this.toKey(abs), name, kind: "folder", children: [] };
		if (depth <= 0) return node;

		const entries = await fs.readdir(abs, { withFileTypes: true });
		const children: WorkspaceNode[] = [];
		for (const entry of entries) {
			if (IGNORED.has(entry.name)) continue;
			// 跳过符号链接与非普通文件，避免越界与设备文件
			if (entry.isSymbolicLink()) continue;
			if (!entry.isDirectory() && !entry.isFile()) continue;
			children.push(await this.readNode(path.join(abs, entry.name), depth - 1));
		}
		node.children = children.sort((a, b) => this.compareNodes(a, b));
		return node;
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
