import * as fs from "node:fs";

interface CacheEntry {
	mtimeMs: number;
	size: number;
	text: string;
}

interface ActiveSliceEntry {
	file: string;
	start: number;
	end: number;
	mtimeMs: number;
	size: number;
	hits: number;
}

/**
 * 文件读取缓存：按 路径 + mtime + size 命中，文件改动后自动失效。
 * 同时支持上下文级切片去重跟踪，防止 AI 在压缩/循环中重复读取同一未变更文件片段造成上下文膨胀。
 */
export class ReadCache {
	private readonly map = new Map<string, CacheEntry>();
	private readonly activeSlices = new Map<string, ActiveSliceEntry>();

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
		if (file) {
			this.map.delete(file);
			for (const [k, entry] of this.activeSlices) {
				if (entry.file === file) this.activeSlices.delete(k);
			}
		} else {
			this.map.clear();
			this.activeSlices.clear();
		}
	}

	/**
	 * 检查并登记当前活跃上下文中的文件读取范围：
	 * 若同一文件+行号范围在内容未变化的情况下已被读过且仍在活跃视图中，返回 duplicate: true 供工具拦截重复输出。
	 */
	trackSlice(file: string, start: number, end: number): { duplicate: boolean; hits: number } {
		const stat = fs.statSync(file, { throwIfNoEntry: false });
		if (!stat) return { duplicate: false, hits: 1 };
		const sliceKey = `${file}::${start}-${end}`;
		const existing = this.activeSlices.get(sliceKey);
		if (existing && existing.mtimeMs === stat.mtimeMs && existing.size === stat.size) {
			existing.hits += 1;
			return { duplicate: true, hits: existing.hits };
		}
		this.activeSlices.set(sliceKey, {
			file,
			start,
			end,
			mtimeMs: stat.mtimeMs,
			size: stat.size,
			hits: 1,
		});
		return { duplicate: false, hits: 1 };
	}

	/** 当上下文压缩裁剪掉部分历史时，只保留仍在活跃尾部内的读取记录，其余允许再次按需重读 */
	pruneInactiveSlices(keptFilesInTail: Set<string>): void {
		for (const [k, entry] of this.activeSlices) {
			if (!keptFilesInTail.has(entry.file)) {
				this.activeSlices.delete(k);
			}
		}
	}

	clearSlices(): void {
		this.activeSlices.clear();
	}

	get size() {
		return this.map.size;
	}
}
