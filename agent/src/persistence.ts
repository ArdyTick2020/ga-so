import * as fs from "node:fs";
import * as path from "node:path";
import type { AgentMessage } from "@earendil-works/pi-agent-core";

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
		fs.writeFileSync(this.sessionFile, body, "utf8");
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

	/** 导出为 Markdown 文本 */
	exportMarkdown(messages: AgentMessage[]): string {
		const lines: string[] = [
			"# 对话历史导出",
			`> 导出时间：${new Date().toLocaleString("zh-CN", { hour12: false })}`,
			"",
		];
		for (const m of messages) {
			if (m.role === "system") continue;
			const ts = typeof (m as any).timestamp === "number"
				? new Date((m as any).timestamp).toLocaleString("zh-CN", { hour12: false })
				: "";
			const timeSuffix = ts ? `（${ts}）` : "";
			if (m.role === "user") {
				lines.push(`## 用户${timeSuffix}\n\n${textOf(m)}`, "");
			} else if (m.role === "assistant") {
				const parts: string[] = [];
				for (const b of m.content ?? []) {
					if (b.type === "thinking" && (b as any).thinking?.trim()) {
						parts.push(`<details><summary>思考过程</summary>\n\n${(b as any).thinking}\n\n</details>`);
					} else if (b.type === "text" && b.text.trim()) {
						parts.push(b.text);
					} else if (b.type === "toolCall") {
						parts.push(`> 调用工具 \`${b.name}\`：\`${JSON.stringify(b.arguments)}\``);
					}
				}
				if (parts.length) lines.push(`## 助手${timeSuffix}\n\n${parts.join("\n\n")}`, "");
			} else if (m.role === "toolResult") {
				lines.push(`> 工具结果 \`${(m as any).toolName ?? ""}\`${(m as any).isError ? "（失败）" : ""}\n\n\`\`\`\n${textOf(m)}\n\`\`\``, "");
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
	return (c ?? [])
		.filter((b: any) => b.type === "text")
		.map((b: any) => b.text)
		.join("\n");
}
