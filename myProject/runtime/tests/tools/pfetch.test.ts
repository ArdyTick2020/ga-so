/**
 * pfetch 工具协议接入测试（propmt-9 §9.2–9.8）。
 *
 * 错误路径全部离线可测（参数校验/SSRF 防护/URL 规则——工具自身设计，不做网络）；
 * 真实联网用例（fetch github.com）在网络可达时运行、不可达时显式跳过；
 * search 的真实引擎（bing/duckduckgo/brave）在沙箱出口白名单外，真实检索用例
 * 显式跳过（原因记录于交付文档），工具自身检索管线由既有 pfetch/tests/*.mts
 * 本地确定性测试保留覆盖（§14.4）。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { executeToolCall, type ToolRegistry } from "../../protocol/index.ts";
import { createAgentToolRegistry } from "../../protocol/agent-tools.ts";
import type { ToolResult } from "../../../framework2/kernel/tool-protocol.ts";

function withRegistry(run: (registry: ToolRegistry, dir: string, t: import("node:test").TestContext) => Promise<void>): (t: import("node:test").TestContext) => Promise<void> {
	return async (t: import("node:test").TestContext) => {
		const dir = mkdtempSync(join(tmpdir(), "agent9pf-"));
		const registry = createAgentToolRegistry({ cwd: dir, taskOptions: { dataDir: join(dir, "task-data") } });
		try {
			await run(registry, dir, t);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	};
}

function exec(registry: ToolRegistry, args: Record<string, unknown>, callId: string): Promise<ToolResult> {
	return executeToolCall(registry, { callId, name: "pfetch", arguments: args as never });
}

test("pfetch：op 必填 / 未知 op / 未知 mode → invalid_arguments（模型可自纠正）", withRegistry(async (registry) => {
	const r1 = await exec(registry, {}, "c1");
	assert.equal(r1.status === "failure" ? r1.error.code : "", "invalid_arguments");
	if (r1.status === "failure") assert.match(r1.error.message, /op/);
	const r2 = await exec(registry, { op: "download" }, "c2");
	assert.equal(r2.status === "failure" ? r2.error.code : "", "invalid_arguments");
	if (r2.status === "failure") assert.match(r2.error.message, /fetch \/ search/);
	const r3 = await exec(registry, { op: "fetch", url: "https://example.com", mode: "screenshot" }, "c3");
	assert.equal(r3.status === "failure" ? r3.error.code : "", "invalid_arguments");
}));

test("pfetch：fetch 缺 url / maxChars 越界 / search 缺 query → invalid_arguments", withRegistry(async (registry) => {
	const r1 = await exec(registry, { op: "fetch" }, "c1");
	assert.equal(r1.status === "failure" ? r1.error.code : "", "invalid_arguments");
	const r2 = await exec(registry, { op: "fetch", url: "https://example.com", maxChars: 50 }, "c2");
	assert.equal(r2.status === "failure" ? r2.error.code : "", "invalid_arguments");
	if (r2.status === "failure") assert.match(r2.error.message, /maxChars/);
	const r3 = await exec(registry, { op: "search" }, "c3");
	assert.equal(r3.status === "failure" ? r3.error.code : "", "invalid_arguments");
	const r4 = await exec(registry, { op: "search", query: "x", maxResults: 500 }, "c4");
	assert.equal(r4.status === "failure" ? r4.error.code : "", "invalid_arguments");
}));

test("pfetch：SSRF 防护——回环/内网/非 http(s) 全部拒绝（安全约束不被协议弱化）", withRegistry(async (registry) => {
	for (const [i, url] of ["http://127.0.0.1:9/x", "http://10.0.0.1/x", "http://169.254.169.254/latest/meta-data", "file:///etc/passwd"].entries()) {
		const r = await exec(registry, { op: "fetch", url }, `cssrf-${i}`);
		assert.equal(r.status, "failure", `${url} 应被拒绝`);
		if (r.status === "failure") {
			assert.ok(["invalid_arguments", "execution_failed"].includes(r.error.code), `${url} 的错误码：${r.error.code}`);
		}
	}
}));

test("pfetch：无效 URL 显式报错（协议不吞错）", withRegistry(async (registry) => {
	const r = await exec(registry, { op: "fetch", url: "ht!tp://bad url" }, "c1");
	assert.equal(r.status, "failure");
}));

test("pfetch：真实联网 fetch（github.com；网络不可达时显式跳过）", withRegistry(async (registry, _dir, t) => {
	let reachable = false;
	try {
		const probe = await fetch("https://github.com", { method: "HEAD", signal: AbortSignal.timeout(8000) });
		reachable = probe.ok || probe.status > 0;
	} catch {
		reachable = false;
	}
	if (!reachable) {
		t.skip("沙箱无外网出口——真实联网 fetch 用例跳过（离线路径已全部覆盖）");
		return;
	}
	const r = await exec(registry, { op: "fetch", url: "https://github.com/ArdyTick2020/ga-so", maxChars: 5000 }, "c-real");
	assert.equal(r.status, "success");
	if (r.status === "success") {
		assert.ok(r.content[0].type === "text" && r.content[0].text.length > 0);
		const d = r.providerExtra?.["details"] as { op?: string; url?: string } | undefined;
		assert.equal(d?.op, "fetch");
		assert.ok(r.completion === "complete" || r.completion === "truncated");
	}
}));

test("pfetch：真实联网 search（引擎在沙箱出口白名单外 → 显式跳过，原因记录）", withRegistry(async (registry, _dir, t) => {
	let reachable = false;
	try {
		const probe = await fetch("https://github.com", { method: "HEAD", signal: AbortSignal.timeout(8000) });
		reachable = probe.ok || probe.status > 0;
	} catch {
		reachable = false;
	}
	t.skip("search 引擎（bing/duckduckgo/brave）不在沙箱出口白名单内——真实检索跳过；检索管线由既有本地确定性测试覆盖（pfetch/tests/search.test.mts 17 例）");
	if (!reachable) return;
}));
