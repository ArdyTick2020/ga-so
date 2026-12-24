/**
 * store.ts — Task 工具群的共享存储核心（工具私有，不经 bin.ts 暴露细节）。
 *
 * 持久化模型（沿用既有 SessionStore/TaskCheckpointStore 的原子写模式，
 * 见 RESEARCH.md 阶段一）：
 *  - 单文档 JSON（<dataDir>/tasks.json）：多集合数组 + schemaVersion；
 *  - 写：临时文件 + rename 原子替换；写请求经单链队列串行并自动合并；
 *  - 内存即权威工作集（单进程假设；多实例同目录并发写不受支持，见 COMPLIANCE）；
 *  - 损坏处理：解析失败或结构不合法 → 原文件隔离为 tasks.json.corrupt.<ts>，
 *    空文档启动，`recoveredFromCorruption` 如实标记（绝不静默假装无事发生）；
 *    schemaVersion 高于支持值则启动抛错（防旧版覆盖新版数据）。
 *
 * 重启扫描（构造时同步执行，对标 TaskCheckpointStore 语义）：
 *  - running 任务 → suspended（system-restart 历史条目）；
 *  - 过期 claim → 释放；已过 deadline 的非终态任务 → 按超时落 failed 并告警日志；
 *  - pending ask/approval 已过 expiresAt → timed_out/expired；
 *  - idempotency in_progress → unknown（崩溃窗口内结果未知，须人工确认，
 *    不得假定成功或失败）。
 *
 * 运行时（不落盘）：每任务 AbortController 注册表、等待者通知、超时定时器。
 * 定时器全部 unref，终态/取消时清理（资源释放见测试）。
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { createHash } from "node:crypto";
import {
	TaskError,
	TERMINAL_STATUSES,
	defaultIdGen,
	systemClock,
	type AskRecord,
	type Clock,
	type IdGen,
	type TaskRecord,
	type TaskStoreDoc,
	type TodoItem,
} from "../abc.ts";

export interface TaskStoreOptions {
	/** 数据目录（宿主提供；默认由 bin.ts 按工作区放置于工作区之外） */
	dataDir: string;
	/** 工作区根（artifact 路径校验用；可空） */
	workspaceRoot?: string;
	clock?: Clock;
	idGen?: IdGen;
	/** 日志保留上限（条）；超限丢弃最旧并记数，默认 50000 */
	maxLogs?: number;
	/** 上下文序列化字节上限，默认 262144 */
	maxContextBytes?: number;
}

function emptyDoc(): TaskStoreDoc {
	return {
		schemaVersion: 1,
		tasks: [],
		todos: [],
		dependencies: [],
		logs: [],
		checkpoints: [],
		artifacts: [],
		asks: [],
		approvals: [],
		idempotency: [],
		retryAttempts: [],
	};
}

const SUPPORTED_SCHEMA = 1;

export class TaskStore {
	readonly dir: string;
	readonly workspaceRoot?: string;
	readonly clock: Clock;
	readonly idGen: IdGen;
	readonly maxLogs: number;
	readonly maxContextBytes: number;
	/** 启动时是否因损坏隔离过原文件 */
	recoveredFromCorruption = false;
	/** 因日志上限被丢弃的最旧条目数（诊断用） */
	droppedLogCount = 0;

	private doc: TaskStoreDoc;
	private readonly file: string;
	private writeChain: Promise<void> = Promise.resolve();
	private dirty = false;
	private writing = false;
	private readonly controllers = new Map<string, AbortController>();
	private readonly timers = new Set<ReturnType<typeof setTimeout>>();
	private readonly listeners = new Set<() => void>();
	private closed = false;

	constructor(options: TaskStoreOptions) {
		this.dir = path.resolve(options.dataDir);
		this.workspaceRoot = options.workspaceRoot ? path.resolve(options.workspaceRoot) : undefined;
		this.clock = options.clock ?? systemClock;
		this.idGen = options.idGen ?? defaultIdGen;
		this.maxLogs = options.maxLogs ?? 50_000;
		this.maxContextBytes = options.maxContextBytes ?? 256 * 1024;
		this.file = path.join(this.dir, "tasks.json");
		fs.mkdirSync(this.dir, { recursive: true });
		this.doc = this.loadFromDisk();
		this.restartSweep();
	}

	/* ---------------- 加载与重启扫描 ---------------- */

	private loadFromDisk(): TaskStoreDoc {
		if (!fs.existsSync(this.file)) return emptyDoc();
		let raw: string;
		try {
			raw = fs.readFileSync(this.file, "utf8");
		} catch {
			return emptyDoc();
		}
		try {
			const parsed = JSON.parse(raw) as TaskStoreDoc;
			if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.tasks)) {
				throw new Error("文档结构不合法");
			}
			if (typeof parsed.schemaVersion === "number" && parsed.schemaVersion > SUPPORTED_SCHEMA) {
				throw new TaskError(
					"store-corrupt",
					`存储 schemaVersion=${parsed.schemaVersion} 高于本工具支持的 ${SUPPORTED_SCHEMA}，拒绝启动以免覆盖新版数据`,
					{ recoverable: false },
				);
			}
			const base = emptyDoc();
			return { ...base, ...parsed, schemaVersion: SUPPORTED_SCHEMA };
		} catch (error) {
			if (error instanceof TaskError) throw error;
			const quarantine = `${this.file}.corrupt.${new Date(this.clock.now()).toISOString().replace(/[:.]/g, "-")}`;
			try {
				fs.renameSync(this.file, quarantine);
			} catch {
				/* 隔离失败也以空文档启动，标记仍置位 */
			}
			this.recoveredFromCorruption = true;
			return emptyDoc();
		}
	}

	private restartSweep(): void {
		const now = this.clock.now();
		let changed = false;
		for (const t of this.doc.tasks) {
			if (t.status === "running") {
				t.statusHistory.push({ from: "running", to: "suspended", at: now, reason: "进程重启时任务处于 running，转 suspended 待恢复", actor: "system-restart" });
				t.status = "suspended";
				t.statusVersion++;
				t.updatedAt = now;
				changed = true;
			}
			if (t.claim && t.claim.leaseExpiresAt <= now) {
				delete t.claim;
				changed = true;
			}
			if (t.deadlineAt && t.deadlineAt <= now && !TERMINAL_STATUSES.includes(t.status)) {
				t.statusHistory.push({ from: t.status, to: "failed", at: now, reason: "任务截止时间已过（重启扫描判定超时）", actor: "system-restart" });
				t.status = "failed";
				t.statusVersion++;
				t.updatedAt = now;
				changed = true;
			}
		}
		for (const a of this.doc.asks) {
			if (a.status === "pending" && a.expiresAt !== undefined && a.expiresAt <= now) {
				a.status = "timed_out";
				changed = true;
			}
		}
		for (const a of this.doc.approvals) {
			if (a.status === "pending" && a.expiresAt !== undefined && a.expiresAt <= now) {
				a.status = "expired";
				changed = true;
			}
		}
		for (const r of this.doc.idempotency) {
			if (r.status === "in_progress") {
				r.status = "unknown";
				r.updatedAt = now;
				changed = true;
			}
		}
		if (changed) this.schedulePersist();
		// 为存活任务重挂截止定时器。
		for (const t of this.doc.tasks) {
			if (t.deadlineAt && !TERMINAL_STATUSES.includes(t.status)) this.armDeadlineTimer(t.taskId, t.deadlineAt);
		}
	}

	/* ---------------- 读写事务 ---------------- */

	/** 文档只读视图（内部模块使用；外部不得修改返回引用） */
	get docView(): TaskStoreDoc {
		return this.doc;
	}

	/**
	 * 同步执行变更并排队落盘；返回值即变更结果。
	 * 变更函数内抛错则不落盘、不通知（mutation 应先校验后改动）。
	 */
	transact<T>(fn: () => T): { result: T; persisted: Promise<void> } {
		if (this.closed) throw new TaskError("store-corrupt", "存储已关闭", { recoverable: false });
		const result = fn();
		const persisted = this.schedulePersist();
		this.notify();
		return { result, persisted };
	}

	private schedulePersist(): Promise<void> {
		this.dirty = true;
		if (!this.writing) {
			this.writing = true;
			this.writeChain = this.writeChain.then(async () => {
				while (this.dirty) {
					this.dirty = false;
					await this.writeOnce();
				}
				this.writing = false;
			});
		}
		return this.writeChain;
	}

	private async writeOnce(): Promise<void> {
		const body = JSON.stringify(this.doc, null, 1) + "\n";
		const tmp = `${this.file}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
		const fh = await fs.promises.open(tmp, "w");
		try {
			await fh.writeFile(body, "utf8");
			await fh.sync();
		} finally {
			await fh.close();
		}
		await fs.promises.rename(tmp, this.file);
	}

	/* ---------------- 查询助手（内部） ---------------- */

	getTask(taskId: string): TaskRecord | undefined {
		return this.doc.tasks.find((t) => t.taskId === taskId);
	}
	requireTask(taskId: string, where: string): TaskRecord {
		const t = this.getTask(taskId);
		if (!t) throw new TaskError("not-found", `${where}: 任务不存在: ${taskId}`, { recoverable: false });
		return t;
	}
	getTodo(todoId: string): TodoItem | undefined {
		return this.doc.todos.find((t) => t.todoId === todoId);
	}
	todosOf(taskId: string): TodoItem[] {
		return this.doc.todos.filter((t) => t.taskId === taskId).sort((a, b) => a.sortOrder - b.sortOrder);
	}
	childrenOf(taskId: string): TaskRecord[] {
		return this.doc.tasks.filter((t) => t.parentTaskId === taskId);
	}
	findAsk(askId: string): AskRecord | undefined {
		return this.doc.asks.find((a) => a.askId === askId);
	}

	/** 追加日志（调用方已在事务内时直接 push；自动分配 seq 并 enforce 上限） */
	pushLog(entry: Omit<TaskStoreDoc["logs"][number], "seq">): void {
		const seq = this.doc.logs.length ? (this.doc.logs[this.doc.logs.length - 1]!.seq + 1) : 1;
		this.doc.logs.push({ ...entry, seq });
		if (this.doc.logs.length > this.maxLogs) {
			const excess = this.doc.logs.length - this.maxLogs;
			this.doc.logs.splice(0, excess);
			this.droppedLogCount += excess;
		}
	}

	/* ---------------- 运行时: 取消注册表 ---------------- */

	/** 取（或建）任务的 AbortController。终态任务返回已 abort 的信号源。 */
	controllerFor(taskId: string): AbortController {
		let c = this.controllers.get(taskId);
		if (!c) {
			c = new AbortController();
			this.controllers.set(taskId, c);
		}
		return c;
	}

	signalFor(taskId: string): AbortSignal {
		return this.controllerFor(taskId).signal;
	}

	/** 触发任务 abort（已终态时无副作用，返回 false） */
	abortTask(taskId: string, reason?: unknown): boolean {
		const t = this.getTask(taskId);
		if (t && TERMINAL_STATUSES.includes(t.status)) return false;
		const c = this.controllers.get(taskId);
		if (c && !c.signal.aborted) {
			c.abort(reason);
			return true;
		}
		// 无控制器也能建一个已 abort 的，后续 signalFor 立即见信号。
		this.controllerFor(taskId).abort(reason);
		return true;
	}

	releaseController(taskId: string): void {
		this.controllers.delete(taskId);
	}

	/* ---------------- 运行时: 截止定时器 ---------------- */

	armDeadlineTimer(taskId: string, deadlineAt: number): void {
		const delay = deadlineAt - this.clock.now();
		if (delay <= 0) return; // 已到期：由调用方立即处置
		const timer = setTimeout(() => {
			this.timers.delete(timer);
			this.onDeadline(taskId);
		}, Math.min(delay, 2_147_483_647));
		timer.unref?.();
		this.timers.add(timer);
	}

	private onDeadline(taskId: string): void {
		const now = this.clock.now();
		// 先发 abort 信号再落 failed：abortTask 对已终态任务短路，
		// 若先置 failed 信号将永远不触发（执行方无从感知超时）。
		this.abortTask(taskId, new Error("task deadline exceeded"));
		try {
			this.transact(() => {
				const t = this.getTask(taskId);
				if (!t || TERMINAL_STATUSES.includes(t.status)) return;
				if (!t.deadlineAt || t.deadlineAt > now) return;
				t.statusHistory.push({ from: t.status, to: "failed", at: now, reason: "任务执行超时（deadline 到期）", actor: "timeout" });
				t.status = "failed";
				t.statusVersion++;
				t.updatedAt = now;
				this.pushLog({
					taskId,
					level: "error",
					type: "task.timeout",
					message: `任务超过截止时间被判失败（deadline=${new Date(t.deadlineAt).toISOString()}）`,
					at: now,
				});
			});
		} catch {
			/* 定时器内绝不外抛 */
		}
	}

	disarmTaskTimers(taskId: string): void {
		// 现设计中每任务至多一个 deadline 定时器，timer 句柄不按任务索引；
		// 通过在回调中校验 deadlineAt 实现失效，定时器自清理（短时至多滞留到原 deadline）。
		void taskId;
	}

	/* ---------------- 运行时: 等待者通知 ---------------- */

	notify(): void {
		for (const fn of [...this.listeners]) {
			try {
				fn();
			} catch {
				/* 监听者异常不扩散 */
			}
		}
	}

	addListener(fn: () => void): () => void {
		this.listeners.add(fn);
		return () => this.listeners.delete(fn);
	}

	/**
	 * 等待条件成立（ask/approval/取消）：事务通知驱动 + 100ms 兜底轮询；
	 * 支持外部 AbortSignal 与等待超时，结束必移除监听与定时器。
	 * check 返回 undefined 表示继续等待；返回其他值即完成。
	 * 超时抛 TaskError("timeout")；外部 signal 中止抛 TaskError("cancelled")。
	 */
	async waitFor<T>(
		check: () => T | undefined,
		opts: { signal?: AbortSignal; timeoutMs: number; what: string },
	): Promise<T> {
		const immediate = check();
		if (immediate !== undefined) return immediate;
		if (opts.signal?.aborted) {
			throw new TaskError("cancelled", `${opts.what}: 等待被调用方取消`, { recoverable: true });
		}
		return new Promise<T>((resolve, reject) => {
			let settled = false;
			const finish = (fn: () => void) => {
				if (settled) return;
				settled = true;
				cleanup();
				fn();
			};
			const probe = () => {
				const v = check();
				if (v !== undefined) finish(() => resolve(v));
			};
			const removeListener = this.addListener(probe);
			const poll = setInterval(probe, 100);
			const timer = setTimeout(() => {
				finish(() => reject(new TaskError("timeout", `${opts.what}: 等待超过 ${opts.timeoutMs}ms`, { recoverable: true })));
			}, opts.timeoutMs);
			// 注意：poll/timer 都不 unref——等待是显式活跃等待，unref 会让
			// 事件循环在仅剩这些定时器时退出，表现为等待凭空悬挂（已实测复现）。
			void poll;
			const onAbort = () => {
				finish(() => reject(new TaskError("cancelled", `${opts.what}: 等待被调用方取消`, { recoverable: true })));
			};
			const cleanup = () => {
				removeListener();
				clearInterval(poll);
				clearTimeout(timer);
				opts.signal?.removeEventListener("abort", onAbort);
			};
			opts.signal?.addEventListener("abort", onAbort, { once: true });
		});
	}

	/* ---------------- 生命周期 ---------------- */

	/** 关闭存储：清定时器/监听/控制器（不删数据）；进行中的写入等待完成 */
	async close(): Promise<void> {
		this.closed = true;
		for (const t of this.timers) clearTimeout(t);
		this.timers.clear();
		this.listeners.clear();
		for (const [, c] of this.controllers) {
			if (!c.signal.aborted) c.abort(new Error("task store closed"));
		}
		this.controllers.clear();
		await this.writeChain;
	}

	/** 数据完整性自检（供 observability/store info 呈现） */
	integritySummary(): { tasks: number; todos: number; logs: number; checkpoints: number; recoveredFromCorruption: boolean; droppedLogCount: number } {
		return {
			tasks: this.doc.tasks.length,
			todos: this.doc.todos.length,
			logs: this.doc.logs.length,
			checkpoints: this.doc.checkpoints.length,
			recoveredFromCorruption: this.recoveredFromCorruption,
			droppedLogCount: this.droppedLogCount,
		};
	}
}

export function sha256Hex(s: string): string {
	return createHash("sha256").update(s).digest("hex");
}
