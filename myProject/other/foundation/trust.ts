import * as fs from "node:fs";
import * as path from "node:path";

/** 目录信任确认：未信任目录下的写操作/命令执行需先确认，确认后持久化标记。 */
export class TrustStore {
	private readonly file: string;
	private trusted: Set<string>;

	constructor(dataDir: string) {
		fs.mkdirSync(dataDir, { recursive: true });
		this.file = path.join(dataDir, "trust.json");
		this.trusted = new Set(this.read());
	}

	private read(): string[] {
		try {
			return JSON.parse(fs.readFileSync(this.file, "utf8")) as string[];
		} catch {
			return [];
		}
	}

	private persist(): void {
		fs.writeFileSync(this.file, JSON.stringify([...this.trusted], null, 2), "utf8");
	}

	isTrusted(dir: string): boolean {
		const abs = path.resolve(dir);
		return [...this.trusted].some((t) => abs === t || abs.startsWith(t + path.sep));
	}

	trust(dir: string): void {
		this.trusted.add(path.resolve(dir));
		this.persist();
	}

	/**
	 * 确认是否放行。
	 * @param confirm TUI 回调：返回 true 表示用户同意
	 */
	async ensureTrusted(dir: string, confirm: (msg: string) => Promise<boolean>): Promise<boolean> {
		if (this.isTrusted(dir)) return true;
		const ok = await confirm(`当前目录尚未信任：${path.resolve(dir)}\n是否允许在此目录读写文件 / 执行命令？`);
		if (ok) this.trust(dir);
		return ok;
	}
}
