import * as crypto from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { promisify } from "node:util";
import * as zlib from "node:zlib";
import { Injectable, Optional } from "@nestjs/common";
import { appConfig } from "../../../config/app.config";
import { AppException } from "../../../common/errors";
import { LspService } from "../../runtime-editor/lsp/lsp.service";
import { WorkspaceWatchService } from "./workspace-watch.service";

const inflateRawAsync = promisify(zlib.inflateRaw);
const gunzipAsync = promisify(zlib.gunzip);

export type ArchiveTaskStatus = "extracting" | "done" | "error";

export interface ArchiveTaskState {
	id: string;
	fileName: string;
	targetDir: string;
	status: ArchiveTaskStatus;
	percent: number;
	extractedEntries: number;
	totalEntries: number;
	currentEntry: string;
	createdFiles: number;
	error?: string;
	startedAt: number;
	finishedAt?: number;
}

export interface UploadResult {
	ok: true;
	kind: "file" | "archive";
	key?: string;
	taskId?: string;
	totalEntries?: number;
	fileName: string;
	targetDir: string;
}

interface ZipEntryMeta {
	relPath: string;
	isDir: boolean;
	method: number;
	flags: number;
	compressedSize: number;
	uncompressedSize: number;
	localHeaderOffset: number;
}

interface TarEntry {
	relPath: string;
	isDir: boolean;
	data: Buffer;
}

const MAX_ARCHIVE_TASK_AGE_MS = 5 * 60_000;
const MAX_EXTRACT_ENTRIES = 20_000;

/** 轻量让出事件循环，确保大型压缩包解压期间进度轮询与编辑器接口绝不卡死 */
function yieldLoop(): Promise<void> {
	return new Promise((resolve) => setImmediate(resolve));
}

/** 校验压缩包内相对路径，彻底阻断路径穿越（Zip-Slip） */
function sanitizeArchiveRelPath(raw: string): string | null {
	const normalized = raw.replace(/\\/g, "/").replace(/^\/+/, "").replace(/\/+/g, "/");
	if (!normalized || normalized === ".") return null;
	const parts = normalized.split("/").filter(Boolean);
	while (parts[0] === ".") parts.shift();
	if (!parts.length) return null;
	if (parts.some((p) => p === ".." || p === ".")) return null;
	// 忽略 macOS 资源分叉垃圾目录
	if (parts[0] === "__MACOSX" || parts[parts.length - 1] === ".DS_Store") return null;
	return parts.join("/");
}

/** 解析 ZIP 中央目录 */
function parseZipCentralDirectory(buf: Buffer): ZipEntryMeta[] {
	const minOffset = Math.max(0, buf.length - 65557);
	let eocdOffset = -1;
	for (let i = buf.length - 22; i >= minOffset; i -= 1) {
		if (buf.readUInt32LE(i) === 0x06054b50) {
			eocdOffset = i;
			break;
		}
	}
	if (eocdOffset < 0) {
		throw new Error("无效的 ZIP 压缩包（未找到中央目录结束标记）");
	}
	const entryCount = buf.readUInt16LE(eocdOffset + 10);
	const cdOffset = buf.readUInt32LE(eocdOffset + 16);
	if (entryCount === 0xffff || cdOffset === 0xffffffff) {
		throw new Error("暂不支持 ZIP64 超大格式，请分卷或改用 .tar.gz");
	}
	if (entryCount > MAX_EXTRACT_ENTRIES) {
		throw new Error(`压缩包条目过多（>${MAX_EXTRACT_ENTRIES}）`);
	}

	const entries: ZipEntryMeta[] = [];
	let pos = cdOffset;
	for (let i = 0; i < entryCount; i += 1) {
		if (pos + 46 > buf.length || buf.readUInt32LE(pos) !== 0x02014b50) {
			throw new Error("ZIP 中央目录结构损坏");
		}
		const flags = buf.readUInt16LE(pos + 8);
		const method = buf.readUInt16LE(pos + 10);
		const compressedSize = buf.readUInt32LE(pos + 20);
		const uncompressedSize = buf.readUInt32LE(pos + 24);
		const nameLen = buf.readUInt16LE(pos + 28);
		const extraLen = buf.readUInt16LE(pos + 30);
		const commentLen = buf.readUInt16LE(pos + 32);
		const localHeaderOffset = buf.readUInt32LE(pos + 42);

		const nameBuf = buf.subarray(pos + 46, pos + 46 + nameLen);
		const rawName = (flags & 0x0800) !== 0 ? nameBuf.toString("utf8") : decodeBestName(nameBuf);
		pos += 46 + nameLen + extraLen + commentLen;

		const isDir = rawName.endsWith("/");
		const relPath = sanitizeArchiveRelPath(isDir ? rawName.slice(0, -1) : rawName);
		if (!relPath) continue;

		entries.push({
			relPath,
			isDir,
			method,
			flags,
			compressedSize,
			uncompressedSize,
			localHeaderOffset,
		});
	}
	return entries;
}

/** 兼容未标记 UTF-8 标志位的常见编码文件名 */
function decodeBestName(buf: Buffer): string {
	const utf8 = buf.toString("utf8");
	if (!utf8.includes("\ufffd")) return utf8;
	return buf.toString("latin1");
}

/** 从 ZIP 缓冲区提取单个条目解压后的 Buffer */
async function extractZipEntryBuffer(buf: Buffer, entry: ZipEntryMeta): Promise<Buffer> {
	if ((entry.flags & 0x0001) !== 0) {
		throw new Error(`暂不支持加密 ZIP 条目: ${entry.relPath}`);
	}
	const lh = entry.localHeaderOffset;
	if (lh + 30 > buf.length || buf.readUInt32LE(lh) !== 0x04034b50) {
		throw new Error(`ZIP 本地头损坏: ${entry.relPath}`);
	}
	const nameLen = buf.readUInt16LE(lh + 26);
	const extraLen = buf.readUInt16LE(lh + 28);
	const dataStart = lh + 30 + nameLen + extraLen;
	const dataEnd = dataStart + entry.compressedSize;
	if (dataEnd > buf.length) {
		throw new Error(`ZIP 数据越界: ${entry.relPath}`);
	}
	const slice = buf.subarray(dataStart, dataEnd);
	if (entry.method === 0) return Buffer.from(slice);
	if (entry.method === 8) return await inflateRawAsync(slice);
	throw new Error(`不支持的 ZIP 压缩方式 (${entry.method}): ${entry.relPath}`);
}

/** 解析 TAR 512 字节块序列（兼容 GNU LongName ././@LongLink 与 PAX 扩展头） */
function parseTarEntries(buf: Buffer): TarEntry[] {
	const entries: TarEntry[] = [];
	let offset = 0;
	let nextLongName = "";

	while (offset + 512 <= buf.length) {
		const header = buf.subarray(offset, offset + 512);
		// 连续全零块代表归档结束
		if (header.every((b) => b === 0)) break;

		const namePart = readNullTerm(header, 0, 100);
		const prefixPart = readNullTerm(header, 345, 155);
		const sizeRaw = readNullTerm(header, 124, 12).trim();
		const size = sizeRaw ? Number.parseInt(sizeRaw, 8) : 0;
		const typeFlag = String.fromCharCode(header[156] || 48);

		offset += 512;
		const dataSize = Number.isFinite(size) && size > 0 ? size : 0;
		const data = buf.subarray(offset, Math.min(buf.length, offset + dataSize));
		const padded = Math.ceil(dataSize / 512) * 512;
		offset += padded;

		if (typeFlag === "L") {
			nextLongName = data.toString("utf8").replace(/\0+$/, "");
			continue;
		}
		if (typeFlag === "x" || typeFlag === "g") {
			const pax = data.toString("utf8");
			const match = pax.match(/\d+ path=([^\n]+)/);
			if (match?.[1]) nextLongName = match[1];
			continue;
		}

		const fullRaw = nextLongName || (prefixPart ? `${prefixPart}/${namePart}` : namePart);
		nextLongName = "";

		const isDir = typeFlag === "5" || fullRaw.endsWith("/");
		if (typeFlag !== "0" && typeFlag !== "\0" && typeFlag !== "5") continue;
		const relPath = sanitizeArchiveRelPath(isDir ? fullRaw.slice(0, -1) : fullRaw);
		if (!relPath) continue;

		entries.push({ relPath, isDir, data: Buffer.from(data) });
		if (entries.length > MAX_EXTRACT_ENTRIES) {
			throw new Error(`压缩包条目过多（>${MAX_EXTRACT_ENTRIES}）`);
		}
	}
	return entries;
}

function readNullTerm(buf: Buffer, start: number, len: number): string {
	const slice = buf.subarray(start, start + len);
	const zero = slice.indexOf(0);
	return (zero >= 0 ? slice.subarray(0, zero) : slice).toString("utf8");
}

/**
 * 工作区文件上传与压缩包异步流式解压服务：
 * - 支持普通文件直接写入，以及 .zip / .tar / .tar.gz / .tgz 压缩包自动解压；
 * - 解压过程实时回报进度（条目数/百分比/当前文件名），每批让出事件循环绝不阻塞服务；
 * - 无论成功还是失败，finally 内强制落到终态 done/error，绝不会一直停留在解压状态。
 */
@Injectable()
export class WorkspaceArchiveService {
	private readonly root: string;
	private readonly rootKey: string;
	private readonly tasks = new Map<string, ArchiveTaskState>();

	constructor(
		@Optional() private readonly lsp?: LspService,
		@Optional() private readonly watch?: WorkspaceWatchService,
	) {
		const config = appConfig();
		this.root = path.resolve(config.workspaceRoot);
		this.rootKey = `/${path.basename(this.root)}`;
	}

	/** 识别支持的压缩包格式 */
	detectArchiveType(fileName: string): "zip" | "tgz" | "tar" | null {
		const lower = fileName.toLowerCase();
		if (lower.endsWith(".zip")) return "zip";
		if (lower.endsWith(".tar.gz") || lower.endsWith(".tgz")) return "tgz";
		if (lower.endsWith(".tar")) return "tar";
		return null;
	}

	/** 处理上传文件：普通文件直接写盘，压缩包在 extract=true 时启动异步带进度解压任务 */
	async handleUpload(params: {
		dirKey?: string;
		fileName: string;
		buffer: Buffer;
		extract?: boolean;
	}): Promise<UploadResult> {
		const safeName = this.sanitizeBaseName(params.fileName);
		const targetAbs = this.toAbsDir(params.dirKey);
		await fs.mkdir(targetAbs, { recursive: true });
		const targetKey = this.toKey(targetAbs);

		const archiveType = params.extract !== false ? this.detectArchiveType(safeName) : null;
		if (!archiveType) {
			const dest = path.join(targetAbs, safeName);
			await fs.writeFile(dest, params.buffer);
			const key = this.toKey(dest);
			this.watch?.emitLocalChange([key], [targetKey]);
			return {
				ok: true,
				kind: "file",
				key,
				fileName: safeName,
				targetDir: targetKey,
			};
		}

		this.pruneExpiredTasks();
		const id = crypto.randomUUID();
		const task: ArchiveTaskState = {
			id,
			fileName: safeName,
			targetDir: targetKey,
			status: "extracting",
			percent: 0,
			extractedEntries: 0,
			totalEntries: 0,
			currentEntry: "正在解析压缩包结构...",
			createdFiles: 0,
			startedAt: Date.now(),
		};
		this.tasks.set(id, task);

		// 后台非阻塞解压：保证 HTTP 上传响应立即返回 taskId 供前端轮询真实进度
		void this.runExtractTask(task, archiveType, params.buffer, targetAbs);

		return {
			ok: true,
			kind: "archive",
			taskId: id,
			fileName: safeName,
			targetDir: targetKey,
		};
	}

	/** 查询压缩包解压任务实时状态 */
	getTaskStatus(taskId?: string): ArchiveTaskState {
		const id = typeof taskId === "string" ? taskId.trim() : "";
		const task = id ? this.tasks.get(id) : undefined;
		if (!task) throw AppException.notFound("解压任务不存在或已过期");
		return { ...task };
	}

	private async runExtractTask(
		task: ArchiveTaskState,
		archiveType: "zip" | "tgz" | "tar",
		buffer: Buffer,
		targetAbs: string,
	): Promise<void> {
		const createdDirs = new Set<string>();
		const touchedKeys: string[] = [];

		try {
			if (archiveType === "zip") {
				const entries = parseZipCentralDirectory(buffer);
				task.totalEntries = entries.length;
				if (entries.length === 0) {
					task.percent = 100;
					task.status = "done";
					task.currentEntry = "";
					return;
				}

				for (let i = 0; i < entries.length; i += 1) {
					const entry = entries[i];
					task.currentEntry = entry.relPath;
					const dest = path.resolve(targetAbs, entry.relPath);
					if (dest !== targetAbs && !dest.startsWith(targetAbs + path.sep)) {
						throw new Error(`非法路径越界: ${entry.relPath}`);
					}

					if (entry.isDir) {
						await fs.mkdir(dest, { recursive: true });
						createdDirs.add(dest);
					} else {
						const parentDir = path.dirname(dest);
						if (!createdDirs.has(parentDir)) {
							await fs.mkdir(parentDir, { recursive: true });
							createdDirs.add(parentDir);
						}
						const content = await extractZipEntryBuffer(buffer, entry);
						await fs.writeFile(dest, content);
						task.createdFiles += 1;
						if (touchedKeys.length < 200) touchedKeys.push(this.toKey(dest));
					}

					task.extractedEntries = i + 1;
					// 解压过程中最多到 99%，所有文件与事件收尾完成后再置 100% 与 done
					task.percent = Math.min(99, Math.max(1, Math.round(((i + 1) / entries.length) * 99)));
					if ((i + 1) % 8 === 0) await yieldLoop();
				}
			} else {
				const tarBuf = archiveType === "tgz" ? await gunzipAsync(buffer) : buffer;
				const entries = parseTarEntries(tarBuf);
				task.totalEntries = entries.length;
				if (entries.length === 0) {
					task.percent = 100;
					task.status = "done";
					task.currentEntry = "";
					return;
				}

				for (let i = 0; i < entries.length; i += 1) {
					const entry = entries[i];
					task.currentEntry = entry.relPath;
					const dest = path.resolve(targetAbs, entry.relPath);
					if (dest !== targetAbs && !dest.startsWith(targetAbs + path.sep)) {
						throw new Error(`非法路径越界: ${entry.relPath}`);
					}

					if (entry.isDir) {
						await fs.mkdir(dest, { recursive: true });
						createdDirs.add(dest);
					} else {
						const parentDir = path.dirname(dest);
						if (!createdDirs.has(parentDir)) {
							await fs.mkdir(parentDir, { recursive: true });
							createdDirs.add(parentDir);
						}
						await fs.writeFile(dest, entry.data);
						task.createdFiles += 1;
						if (touchedKeys.length < 200) touchedKeys.push(this.toKey(dest));
					}

					task.extractedEntries = i + 1;
					task.percent = Math.min(99, Math.max(1, Math.round(((i + 1) / entries.length) * 99)));
					if ((i + 1) % 8 === 0) await yieldLoop();
				}
			}

			// 通知 LSP 增量刷新并通知工作区实时监听树刷新
			this.lsp?.handleDiskEvents([], [this.relFromRoot(targetAbs)], false);
			this.watch?.emitLocalChange(touchedKeys, [task.targetDir]);

			task.percent = 100;
			task.currentEntry = "";
			task.status = "done";
		} catch (err) {
			task.status = "error";
			task.currentEntry = "";
			task.error = err instanceof Error ? err.message : String(err);
		} finally {
			// 兜底防线：无论如何退出 try/catch，都不允许继续留在 extracting 状态
			if (task.status === "extracting") {
				task.status = "error";
				task.error = task.error || "解压过程意外中断";
			}
			task.finishedAt = Date.now();
		}
	}

	private pruneExpiredTasks(): void {
		const now = Date.now();
		for (const [id, task] of this.tasks) {
			if (task.finishedAt && now - task.finishedAt > MAX_ARCHIVE_TASK_AGE_MS) {
				this.tasks.delete(id);
			}
		}
	}

	private sanitizeBaseName(raw: string): string {
		const base = path.basename(String(raw || "").trim());
		if (!base || base === "." || base === ".." || /[\\/:*?"<>|]/.test(base)) {
			throw AppException.badRequest("上传文件名不合法");
		}
		return base;
	}

	private toAbsDir(key?: string): string {
		const raw = typeof key === "string" && key ? key : this.rootKey;
		const relative =
			raw === this.rootKey
				? ""
				: raw.startsWith(`${this.rootKey}/`)
					? raw.slice(this.rootKey.length + 1)
					: raw.replace(/^\/+/, "");
		const abs = path.resolve(this.root, relative);
		if (abs !== this.root && !abs.startsWith(this.root + path.sep)) {
			throw AppException.badRequest("目录路径超出工作区范围");
		}
		return abs;
	}

	private toKey(abs: string): string {
		const rel = path.relative(this.root, abs).split(path.sep).join("/");
		return rel ? `${this.rootKey}/${rel}` : this.rootKey;
	}

	private relFromRoot(abs: string): string {
		return path.relative(this.root, abs).split(path.sep).join("/");
	}
}
