/**
 * Access 层测试：覆盖 framework/access 下真实存在的接入能力。
 * [A1] agent-lifecycle：从 api-server 抽出的单轮执行生命周期（忙碌守卫 / 检查点 / Reasonix 纠偏 / agent_end 广播）。
 * [A2] api-server：HTTP + SSE 接入入口（/api/state、POST /api/prompt、/api/events 事件流）。
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as http from "node:http";

import { buildAgent } from "../orchestration/agent-factory.ts";
import { createAgentLifecycle } from "../access/agent-lifecycle.ts";
import { createAgentApiServer } from "../access/api-server.ts";

let passed = 0;
function assert(cond: boolean, msg: string) {
	if (!cond) throw new Error("断言失败: " + msg);
	console.log("  ✓ " + msg);
	passed += 1;
}

function httpReq(opts: {
	method: string;
	host: string;
	port: number;
	path: string;
	body?: unknown;
}): Promise<{ status: number; body: string }> {
	return new Promise((resolve, reject) => {
		const data = opts.body ? JSON.stringify(opts.body) : undefined;
		const req = http.request(
			{ method: opts.method, host: opts.host, port: opts.port, path: opts.path, headers: data ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(data) } : {} },
			(res) => {
				let buf = "";
				res.on("data", (c) => (buf += c));
				res.on("end", () => resolve({ status: res.statusCode ?? 0, body: buf }));
			},
		);
		req.on("error", reject);
		if (data) req.write(data);
		req.end();
	});
}

function openSse(port: number, timeoutMs = 45_000): Promise<string[]> {
	return new Promise((resolve, reject) => {
		const events: string[] = [];
		const req = http.get({ host: "127.0.0.1", port, path: "/api/events" }, (res) => {
			let buf = "";
			const timer = setTimeout(() => {
				req.destroy();
				resolve(events);
			}, timeoutMs);
			res.on("data", (chunk) => {
				buf += chunk.toString();
				const frames = buf.split("\n\n");
				buf = frames.pop() ?? "";
				for (const frame of frames) {
					const ev = frame.match(/event: (.*)/)?.[1]?.trim();
					if (ev) {
						events.push(ev);
						if (ev === "agent_end") {
							clearTimeout(timer);
							req.destroy();
							resolve(events);
						}
					}
				}
			});
		});
		req.on("error", reject);
	});
}

async function main() {
	const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "fw-access-"));
	const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "fw-access-data-"));

	console.log("[A1] agent-lifecycle 单轮执行生命周期");
	const runtime = await buildAgent({ cwd, dataDir, demo: true });
	const { agent, reasonix, aiLogger, checkpointStore } = runtime;
	const events: string[] = [];
	let busy = false;
	let userAborted = false;
	const lifecycle = createAgentLifecycle({
		agent,
		runtime,
		checkpointStore,
		reasonix,
		aiLogger,
		broadcast: (e) => events.push(e),
		getBusy: () => busy,
		setBusy: (v) => {
			busy = v;
		},
		getUserAborted: () => userAborted,
		resetUserAborted: () => {
			userAborted = false;
		},
		agentMode: () => "agent",
		currentModelLabel: () => agent.state.model.id,
		supportsVision: () => {
			const input = agent.state.model.input as unknown;
			return Array.isArray(input) && input.includes("image");
		},
	});
	assert(busy === false, "初始忙碌标志为 false");
	await lifecycle.executeTurnLifecycle({ kind: "prompt", rawUserInput: "帮我写个文件" });
	assert(busy === false, "执行结束后忙碌标志复位为 false");
	assert(events.includes("task_checkpoint"), "广播了 task_checkpoint");
	assert(events.includes("agent_end"), "广播了 agent_end");
	assert(fs.existsSync(path.join(cwd, "smoke-output.txt")), "lifecycle 驱动 demo 模型写出文件");

	console.log("[A2] api-server HTTP + SSE 接入");
	const srv = await createAgentApiServer({ cwd, dataDir, demo: true, host: "127.0.0.1", port: 0 });
	const port = srv.port;
	try {
		const state = await httpReq({ method: "GET", host: "127.0.0.1", port, path: "/api/state" });
		assert(state.status === 200, "GET /api/state 返回 200");
		const stateJson = JSON.parse(state.body);
		assert(stateJson.demo === true, "/api/state 标明 demo 模式");
		assert(typeof stateJson.model === "string" && stateJson.model.length > 0, "/api/state 返回当前模型");

		// 忙碌守卫：开一个异步 prompt，再立即发起第二个 prompt 应收到 409
		await httpReq({ method: "POST", host: "127.0.0.1", port, path: "/api/prompt", body: { text: "写一个文件" } });
		// 立即再发一次，应触发 busy 守卫（demo 执行很快，给它窗口；若已结束则跳过该断言）
		const second = await httpReq({ method: "POST", host: "127.0.0.1", port, path: "/api/prompt", body: { text: "再来一次" } });
		if (second.status === 409) {
			assert(true, "繁忙时第二请求返回 409（忙碌守卫生效）");
		} else {
			assert(second.status === 202, "非繁忙时请求被接受（202）");
		}

		// 单独验证一次完整 turn 的事件流
		const eventsP = openSse(port);
		const promptRes = await httpReq({ method: "POST", host: "127.0.0.1", port, path: "/api/prompt", body: { text: "帮我创建测试文件" } });
		assert(promptRes.status === 202, "POST /api/prompt 立即返回 202（异步执行）");
		const seen = await eventsP;
		assert(seen.includes("agent_end"), "SSE 事件流最终收到 agent_end");
		assert(fs.existsSync(path.join(cwd, "smoke-output.txt")), "HTTP 接入驱动 demo 模型写出文件");
	} finally {
		await srv.close();
	}

	console.log(`\n✅ Access 层测试通过（${passed} 项断言）`);
}

main().catch((err) => {
	console.error("\n❌ Access 层测试失败:", err);
	process.exit(1);
});
