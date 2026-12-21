/**
 * Foundation 层测试：覆盖 framework/foundation 下真实存在的基础能力。
 * 运行方式：npx tsx framework/test/foundation.test.ts （在仓库 agent/ 目录下执行，
 * 以复用 agent/tsconfig.json 的 @earendil-works/* 路径解析；本测试本身不依赖 vendor 运行时）。
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { ReadCache } from "../foundation/cache.ts";
import { TrustStore } from "../foundation/trust.ts";
import { isRetryableError, withRetry } from "../foundation/retry.ts";
import { SessionStore } from "../foundation/persistence.ts";
import { StatsLogger } from "../foundation/stats.ts";
import { AiExecutionLogger, redactText, sanitizeLogValue } from "../foundation/ai-logger.ts";
import { loadCustomModels, saveCustomModels, isDuplicateCustomModelConfig } from "../foundation/custom-models.ts";
import { resolvePath, truncate, assertExists, isBinary, MAX_BYTES, MAX_LINES } from "../foundation/fs-utils.ts";

let passed = 0;
function assert(cond: boolean, msg: string) {
	if (!cond) throw new Error("断言失败: " + msg);
	console.log("  ✓ " + msg);
	passed += 1;
}

async function main() {
	const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fw-foundation-"));

	console.log("[F1] ReadCache 读取缓存");
	const cache = new ReadCache();
	const cacheFile = path.join(tmp, "cache-target.txt");
	assert(cache.size === 0, "初始缓存为空");
	// ReadCache.set 仅对已存在的文件建立缓存（以文件 mtime/size 做命中校验）
	fs.writeFileSync(cacheFile, "hello");
	cache.set(cacheFile, "hello");
	assert(cache.size === 1, "set 已存在文件后 size=1");
	assert(cache.get(cacheFile) === "hello", "get 命中返回原文");
	fs.writeFileSync(cacheFile, "changed");
	assert(cache.get(cacheFile) === undefined, "文件变更后缓存失效（按 mtime/size 校验）");
	cache.invalidate(cacheFile);
	assert(cache.size === 0, "invalidate 后清空");

	console.log("[F2] TrustStore 信任闸门");
	const trustDir = fs.mkdtempSync(path.join(os.tmpdir(), "fw-trust-"));
	const trust = new TrustStore(trustDir);
	assert(trust.isTrusted(trustDir) === false, "初始未信任");
	let confirmed = false;
	const ok = await trust.ensureTrusted(trustDir, async () => {
		confirmed = true;
		return true;
	});
	assert(confirmed, "未信任时触发 confirm 回调");
	assert(ok && trust.isTrusted(trustDir), "确认后标记为已信任");
	// 已信任不再触发 confirm
	let second = false;
	await trust.ensureTrusted(trustDir, async () => {
		second = true;
		return false;
	});
	assert(!second, "已信任后不再触发 confirm");

	console.log("[F3] 重试判定");
	assert(isRetryableError(new Error("429 Too Many Requests")), "429 可重试");
	assert(isRetryableError(new Error("503 overloaded")), "503/过载 可重试");
	assert(!isRetryableError(new Error("401 authentication fails")), "401 不重试");
	assert(!isRetryableError(new Error("insufficient_quota")), "配额不足 不重试");
	let attempts = 0;
	const retryable = withRetry(
		(async () => {
			attempts += 1;
			if (attempts < 3) throw new Error("500 internal");
			return "ok";
		}) as any,
		{ maxAttempts: 3 } as any,
	);
	const retried: any = await retryable({} as any, [] as any, {} as any);
	assert(attempts === 3 && retried === "ok", "withRetry 按指数退避重试至成功");
	const noRetry = withRetry((async () => { throw new Error("401 auth"); }) as any, { maxAttempts: 3 } as any);
	let retryThrew = false;
	try {
		await noRetry({} as any, [] as any, {} as any);
	} catch {
		retryThrew = true;
	}
	assert(retryThrew, "不可重试错误（401）直接抛出不重试");

	console.log("[F4] SessionStore 持久化 + 备份/回滚/导出");
	const storeDir = fs.mkdtempSync(path.join(os.tmpdir(), "fw-store-"));
	const store = new SessionStore(storeDir, 5);
	const msgs: any[] = [
		{ role: "user", content: [{ type: "text", text: "hi" }], timestamp: 1 },
		{ role: "assistant", content: [{ type: "text", text: "hello" }], timestamp: 2 },
	];
	store.save(msgs);
	const loaded = store.load();
	assert(loaded.length === msgs.length, "save/load 往返一致");
	const snap = store.backup(msgs, "test");
	assert(fs.existsSync(snap), "backup 生成快照文件");
	const rolled = store.rollback(0);
	assert(rolled.length === msgs.length, "rollback 按序号恢复消息");
	const mdPath = path.join(storeDir, "session.md");
	store.exportToFile(msgs, mdPath);
	const md = fs.readFileSync(mdPath, "utf8");
	assert(md.includes("# 对话历史导出") && md.includes("助手"), "Markdown 导出含标题与助手内容");

	console.log("[F5] StatsLogger 用量统计");
	const statsDir = fs.mkdtempSync(path.join(os.tmpdir(), "fw-stats-"));
	const stats = new StatsLogger(statsDir);
	stats.record({ ts: "1", model: "m", provider: "p", mode: "agent", inputTokens: 10, outputTokens: 5, totalTokens: 15, durationMs: 1, tools: [] });
	const s = stats.summary();
	assert(s.turns === 1 && s.input === 10 && s.output === 5, "record/summary 汇总 token 与调用数");

	console.log("[F6] AiExecutionLogger 脱敏日志");
	const aiDir = fs.mkdtempSync(path.join(os.tmpdir(), "fw-ai-"));
	const ai = new AiExecutionLogger(aiDir);
	ai.log("INFO", "test_event", { apiKey: "sk-secret-123", note: "ok" });
	const logDir = path.join(aiDir, "logs", "ai");
	const logFiles = fs.readdirSync(logDir).filter((f) => f.endsWith(".log"));
	assert(logFiles.length >= 1, "日志文件已落盘");
	const logText = fs.readFileSync(path.join(logDir, logFiles[0]), "utf8");
	assert(!logText.includes("sk-secret-123"), "敏感 apiKey 已被脱敏");
	assert(redactText('token="abc"').includes("[REDACTED]"), "redactText 遮盖 KV 凭据");
	const sanitized = sanitizeLogValue({ password: "x", note: "ok" }) as any;
	assert(sanitized.password === "[REDACTED]" && sanitized.note === "ok", "sanitizeLogValue 遮盖敏感字段且保留普通字段");

	console.log("[F7] CustomModels 自定义模型 CRUD");
	const cmDir = fs.mkdtempSync(path.join(os.tmpdir(), "fw-cm-"));
	const entries = saveCustomModels(cmDir, [
		{ id: "my-model", baseUrl: "https://api.example.com/v1", apiKey: "sk-x", name: "My" },
	]);
	assert(entries.length === 1 && typeof entries[0].configId === "string" && entries[0].configId!.length > 0, "saveCustomModels 补全 configId");
	const loaded2 = loadCustomModels(cmDir);
	assert(loaded2.length === 1 && loaded2[0].id === "my-model", "loadCustomModels 往返一致");
	assert(isDuplicateCustomModelConfig(loaded2, { id: "my-model", baseUrl: "https://api.example.com/v1", apiKey: "sk-x" }) === true, "baseUrl+id+apiKey 判定重复");
	assert(isDuplicateCustomModelConfig(loaded2, { id: "other", baseUrl: "https://api2.example.com/v1", apiKey: "sk-y" }) === false, "不同端点判定为不重复");

	console.log("[F8] fs-utils 路径/截断/二进制");
	assert(resolvePath("a/b.txt", "/root").startsWith("/root"), "resolvePath 相对 cwd 解析");
	assert(resolvePath("/abs/x.txt", "/root") === "/abs/x.txt", "resolvePath 绝对路径不叠加 cwd");
	const big = "x".repeat(MAX_BYTES + 500);
	const tr = truncate(big, 10_000_000, MAX_BYTES);
	assert(tr.truncated, "truncate 按字节上限截断并标记");
	const lines = Array.from({ length: MAX_LINES + 50 }, (_, i) => `L${i}`).join("\n");
	const tr2 = truncate(lines, MAX_LINES, 10_000_000);
	assert(tr2.truncated && tr2.text.includes("输出已截断"), "truncate 按行数上限截断并提示");
	let threw = false;
	try {
		assertExists(path.join(tmp, "nope.txt"));
	} catch {
		threw = true;
	}
	assert(threw, "assertExists 对缺失文件抛错");
	assert(isBinary(Buffer.from([0, 1, 2, 0, 3])) === true, "isBinary 检出 NUL 字节");
	assert(isBinary(Buffer.from("plain text")) === false, "isBinary 对纯文本返回 false");

	console.log(`\n✅ Foundation 层测试通过（${passed} 项断言）`);
}

main().catch((err) => {
	console.error("\n❌ Foundation 层测试失败:", err);
	process.exit(1);
});
