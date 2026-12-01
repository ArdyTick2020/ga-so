import * as fs from "node:fs";
import * as path from "node:path";
import type { AgentMessage } from "@earendil-works/pi-agent-core";

function fenceForContent(text: string): string {
	let maxRun = 2;
	for (const match of text.matchAll(/`+/g)) {
		if (match[0].length > maxRun) maxRun = match[0].length;
	}
	return "`".repeat(Math.max(3, maxRun + 1));
}

function wrapCodeFence(text: string, lang = ""): string {
	const clean = text.replace(/\r\n/g, "\n");
	const fence = fenceForContent(clean);
	return `${fence}${lang}\n${clean}\n${fence}`;
}

/**
 * 会话持久化 + 快照备份/回滚 + Markdown 导出。
 * 存储目录布局：
 *   <dir>/session.jsonl          当前会话（每条消息一行 JSON）
 *   <dir>/snapshots/             历史快照（备份）
 */
export class SessionStore {
	readonly dir: string;
	private readonly maxSnapshots: number;

	constructor(dir: string, maxSnapshots = 5) {
		this.dir = dir;
		this.maxSnapshots = maxSnapshots;
		fs.mkdirSync(dir, { recursive: true });
		fs.mkdirSync(path.join(dir, "snapshots"), { recursive: true });
	}

	private get sessionFile() {
		return path.join(this.dir, "session.jsonl");
	}

	/** 读取当前会话；无文件返回空数组 */
	load(): AgentMessage[] {
		if (!fs.existsSync(this.sessionFile)) return [];
		const lines = fs.readFileSync(this.sessionFile, "utf8").split("\n").filter(Boolean);
		const out: AgentMessage[] = [];
		for (const line of lines) {
			try {
				out.push(JSON.parse(line) as AgentMessage);
			} catch {
				// 跳过损坏行
			}
		}
		return out;
	}

	/** 全量落盘当前会话（每条消息一行 JSON） */
	save(messages: AgentMessage[]): void {
		const body = messages.map((m) => JSON.stringify(m)).join("\n") + "\n";
		const tmp = `${this.sessionFile}.tmp`;
		fs.writeFileSync(tmp, body, "utf8");
		fs.renameSync(tmp, this.sessionFile);
	}

	/** 打一个快照备份；超出上限时丢弃最旧的 */
	backup(messages: AgentMessage[], tag = "manual"): string {
		const ts = new Date().toISOString().replace(/[:.]/g, "-");
		const file = path.join(this.dir, "snapshots", `${ts}_${tag}.jsonl`);
		fs.writeFileSync(file, messages.map((m) => JSON.stringify(m)).join("\n") + "\n", "utf8");
		this.prune();
		return file;
	}

	/** 列出可用快照（新→旧） */
	listSnapshots(): string[] {
		const dir = path.join(this.dir, "snapshots");
		return fs.readdirSync(dir).filter((f) => f.endsWith(".jsonl")).sort().reverse();
	}

	/** 按文件名或序号回滚，返回恢复出的消息列表 */
	rollback(snapshotRef: string | number): AgentMessage[] {
		const list = this.listSnapshots();
		const file =
			typeof snapshotRef === "number"
				? list[snapshotRef]
				: list.includes(snapshotRef)
					? snapshotRef
					: undefined;
		if (!file) throw new Error(`快照不存在: ${snapshotRef}`);
		const lines = fs.readFileSync(path.join(this.dir, "snapshots", file), "utf8").split("\n").filter(Boolean);
		return lines.map((l) => JSON.parse(l) as AgentMessage);
	}

	private prune(): void {
		const list = this.listSnapshots();
		while (list.length > this.maxSnapshots) {
			const oldest = list.pop()!;
			fs.rmSync(path.join(this.dir, "snapshots", oldest));
		}
	}

	/** 导出为安全规范的 Markdown 文本（兼容超长内容、嵌套代码块、工具输出与错误信息） */
	exportMarkdown(messages: AgentMessage[]): string {
		const exportTime = new Date().toLocaleString("zh-CN", { hour12: false });
		const visibleCount = messages.filter((m) => m.role !== "system").length;
		const lines: string[] = [
			"# 对话历史导出",
			`> 导出时间：${exportTime} · 共 ${visibleCount} 条记录`,
			"",
		];
		for (const m of messages) {
			if (m.role === "system") continue;
			const ts = typeof (m as any).timestamp === "number"
				? new Date((m as any).timestamp).toLocaleString("zh-CN", { hour12: false })
				: "";
			const timeSuffix = ts ? `（${ts}）` : "";
			if (m.role === "user") {
				const body = textOf(m);
				const imageCount = Array.isArray(m.content)
					? (m.content as any[]).filter((b) => b?.type === "image").length
					: 0;
				const extra = imageCount > 0 ? `\n\n> 附带 ${imageCount} 张图片` : "";
				lines.push(`## 用户${timeSuffix}\n\n${body || "（空内容）"}${extra}`, "");
			} else if (m.role === "assistant") {
				const parts: string[] = [];
				for (const b of (m.content ?? []) as any[]) {
					if (b?.type === "thinking" && typeof b.thinking === "string" && b.thinking.trim()) {
						parts.push(`<details>\n<summary>思考过程</summary>\n\n${b.thinking.trim()}\n\n</details>`);
					} else if (b?.type === "text" && typeof b.text === "string" && b.text.trim()) {
						parts.push(b.text.trim());
					} else if (b?.type === "toolCall") {
						let argsStr = "";
						try {
							argsStr = JSON.stringify(b.arguments ?? {});
						} catch {
							argsStr = String(b.arguments ?? "");
						}
						parts.push(`> 调用工具 \`${b.name}\`\n\n${wrapCodeFence(argsStr, "json")}`);
					}
				}
				if (typeof (m as any).errorMessage === "string" && (m as any).errorMessage.trim()) {
					parts.push(`> **执行中断 / 错误**：${(m as any).errorMessage.trim()}`);
				}
				if (parts.length) lines.push(`## 助手${timeSuffix}\n\n${parts.join("\n\n")}`, "");
			} else if (m.role === "toolResult") {
				const toolName = (m as any).toolName ?? "tool";
				const statusLabel = (m as any).isError ? "（失败）" : "（成功）";
				const resultText = textOf(m) || "（无文本输出）";
				lines.push(`### 工具结果 \`${toolName}\`${statusLabel}\n\n${wrapCodeFence(resultText)}`, "");
			}
		}
		return lines.join("\n");
	}

	/** 导出到指定 md 文件 */
	exportToFile(messages: AgentMessage[], outPath: string): void {
		fs.mkdirSync(path.dirname(outPath), { recursive: true });
		fs.writeFileSync(outPath, this.exportMarkdown(messages), "utf8");
	}
}

function textOf(m: AgentMessage): string {
	const c = m.content as any;
	if (typeof c === "string") return c;
	if (!Array.isArray(c)) return "";
	return c
		.filter((b: any) => b?.type === "text" && typeof b.text === "string")
		.map((b: any) => b.text)
		.join("\n");
}
