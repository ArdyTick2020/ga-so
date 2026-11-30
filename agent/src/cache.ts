import * as fs from "node:fs";

interface CacheEntry {
	mtimeMs: number;
	size: number;
	text: string;
}

/**
 * 文件读取缓存：按 路径 + mtime + size 命中，文件改动后自动失效。
 * 减少重复读盘（工具链反复 read 同一文件时复用）。
 */
export class ReadCache {
	private readonly map = new Map<string, CacheEntry>();

	get(file: string): string | undefined {
		const stat = fs.statSync(file, { throwIfNoEntry: false });
		if (!stat) return undefined;
		const hit = this.map.get(file);
		if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) return hit.text;
		return undefined;
	}

	set(file: string, text: string): void {
		const stat = fs.statSync(file, { throwIfNoEntry: false });
		if (!stat) return;
		this.map.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, text });
	}

	invalidate(file?: string): void {
		if (file) this.map.delete(file);
		else this.map.clear();
	}

	get size() {
		return this.map.size;
	}
}
