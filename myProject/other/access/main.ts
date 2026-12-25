import * as fs from "node:fs";
import * as path from "node:path";
import { ProcessTerminal, Text, Input, TuiMainScreen } from "@earendil-works/pi-tui";
import { buildAgent, type MiniPiRuntime } from "../orchestration/agent-factory.ts";
import type { Mode } from "../../framework/kernel/modes.ts";

interface Args {
	demo: boolean;
	modelId?: string;
	cwd: string;
	dataDir: string;
	mode: Mode;
	mcpConfig?: string;
}

function parseArgs(argv: string[]): Args {
	const args: Args = { demo: false, cwd: process.cwd(), dataDir: "", mode: "default" };
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i];
		if (a === "--demo") args.demo = true;
		else if (a === "--model") args.modelId = argv[++i];
		else if (a === "--cwd" && argv[i + 1]) args.cwd = argv[++i];
		else if (a === "--data-dir" && argv[i + 1]) args.dataDir = argv[++i];
		else if (a === "--mode" && argv[i + 1]) args.mode = argv[++i] as Mode;
		else if (a === "--mcp" && argv[i + 1]) args.mcpConfig = argv[++i];
		else if (a === "-h" || a === "--help") {
			console.log(`mini-pi — 最小版 pi agent

用法: mini-pi [选项]
  --demo             内置假模型（不联网、不要 key）
  --model <id>       模型 id，默认 deepseek-chat
  --mode <m>         default | plan | review
  --cwd <dir>        工作目录，默认当前目录
  --data-dir <dir>   会话/统计/信任数据目录，默认 <cwd>/.mini-pi
  --mcp <file.json>  MCP server 配置文件
  -h, --help

斜杠命令: /exit /backup /export [路径] /stats /rollback <序号>
环境变量: DEEPSEEK_API_KEY`);
			process.exit(0);
		}
	}
	if (!args.dataDir) args.dataDir = path.join(args.cwd, ".mini-pi");
	return args;
}

function loadMcpServers(file?: string) {
	if (!file) return [];
	const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
	return parsed.servers ?? [];
}

function renderTranscript(rt: MiniPiRuntime): string {
	const lines: string[] = [];
	for (const m of rt.agent.state.messages) {
		if (m.role === "system") continue;
		if (m.role === "user") {
			const text = typeof m.content === "string" ? m.content : (m.content ?? []).filter((c: any) => c.type === "text").map((c: any) => c.text).join(" ");
			lines.push(`\x1b[36m> ${text}\x1b[0m`);
		} else if (m.role === "assistant") {
			if (m.errorMessage) lines.push(`\x1b[31m✗ ${m.errorMessage}\x1b[0m`);
			for (const part of m.content ?? []) {
				if (part.type === "text" && part.text.trim()) lines.push(part.text);
				if (part.type === "toolCall") lines.push(`\x1b[33m⚙ ${part.name} ${JSON.stringify(part.arguments)}\x1b[0m`);
			}
		} else if (m.role === "toolResult") {
			const text = (m.content ?? []).filter((c: any) => c.type === "text").map((c: any) => c.text).join("\n");
			const short = text.split("\n").slice(0, 6).join("\n");
			lines.push(`\x1b[90m${m.isError ? "✗" : "✓"} ${(m as any).toolName}: ${short}\x1b[0m`);
		}
	}
	return lines.join("\n\n") || "（空会话，输入你的问题）";
}

async function main() {
	const args = parseArgs(process.argv.slice(2));
	const interactive = process.stdin.isTTY && process.stdout.isTTY;

	let pendingConfirm: { resolve: (b: boolean) => void } | null = null;
	let confirmPrompt = "";
	let statusFn: ((t: string) => void) | null = null;
	const confirmCb = (msg: string) =>
		new Promise<boolean>((resolve) => {
			pendingConfirm = { resolve };
			confirmPrompt = msg;
			statusFn?.(`⚠ ${msg}（y=放行 / n=拒绝）`);
		});

	const runtime = await buildAgent({
		cwd: args.cwd,
		dataDir: args.dataDir,
		demo: args.demo,
		modelId: args.modelId,
		mode: args.mode,
		mcpServers: loadMcpServers(args.mcpConfig),
		confirm: process.stdin.isTTY ? confirmCb : async () => true,
	});
	const { agent, store, stats } = runtime;

	if (!interactive) {
		const input = await new Promise<string>((resolve) => {
			let buf = "";
			process.stdin.on("data", (d) => (buf += d.toString()));
			process.stdin.on("end", () => resolve(buf.trim()));
		});
		if (input) await agent.prompt(input);
		console.log("\n" + renderTranscript(runtime));
		const s = stats.summary();
		console.log(`\n[统计] 轮次 ${s.turns} · 输入 ${s.input} · 输出 ${s.output} · 工具 ${s.tools} · 错误 ${s.errors}`);
		return;
	}

	const terminal = new ProcessTerminal();
	const tui = new TuiMainScreen(terminal);
	const transcript = new Text("", 1, 1);
	const status = new Text("", 1, 0);
	const input = new Input({ placeholder: "输入内容，回车发送（/exit 退出）" });
	tui.addChild(status);
	tui.addChild(transcript);
	tui.addChild(input);
	tui.start();

	let streaming = "";
	let busy = false;

	const refresh = () => {
		transcript.setText(renderTranscript(runtime) + (streaming ? `\n\n${streaming}` : ""));
		tui.requestRender();
	};
	const setStatus = (text: string) => {
		status.setText(`\x1b[90m${text}\x1b[0m`);
		tui.requestRender();
	};
	statusFn = setStatus;

	const modelLabel = args.demo ? "faux/demo" : `deepseek/${args.modelId ?? "deepseek-chat"}`;
	setStatus(`mini-pi · ${modelLabel} · 模式 ${runtime.mode} · cwd=${args.cwd}`);
	if (runtime.mcpErrors.length) setStatus(`MCP 告警: ${runtime.mcpErrors.join("; ")}`);

	// 信任确认：挂起当前输入，等 y/n（提示走状态栏，不改私有 placeholder）
	agent.subscribe((event) => {
		switch (event.type) {
			case "message_update": {
				const ame: any = (event as any).assistantMessageEvent;
				if (ame?.type === "text_delta" && ame.delta) {
					streaming += ame.delta;
					refresh();
				}
				break;
			}
			case "tool_execution_start":
				setStatus(`执行工具 ${event.toolName} …`);
				break;
			case "tool_execution_end":
				streaming = "";
				setStatus(`工具 ${event.toolName} ${event.isError ? "失败" : "完成"} (${event.durationMs ?? 0}ms)`);
				refresh();
				break;
			case "message_end":
				streaming = "";
				refresh();
				break;
			case "agent_end":
				busy = false;
				setStatus(`空闲 · ${modelLabel}`);
				refresh();
				break;
		}
	});

	function handleCommand(value: string): boolean {
		const [cmd, ...rest] = value.split(/\s+/);
		const arg = rest.join(" ");
		switch (cmd) {
			case "/exit":
			case "/quit":
				tui.stop();
				process.exit(0);
			case "/backup": {
				const file = store.backup(agent.state.messages, arg || "manual");
				setStatus(`已备份快照: ${path.basename(file)}`);
				return true;
			}
			case "/export": {
				const out = arg || path.join(args.cwd, `session-${Date.now()}.md`);
				store.exportToFile(agent.state.messages, out);
				setStatus(`已导出: ${out}`);
				return true;
			}
			case "/stats": {
				const s = stats.summary();
				setStatus(`轮次 ${s.turns} · 输入 ${s.input} · 输出 ${s.output} · 工具 ${s.tools} · 错误 ${s.errors}`);
				return true;
			}
			case "/rollback": {
				const idx = Number(arg);
				const msgs = store.rollback(Number.isNaN(idx) ? arg : idx);
				(agent.state as any).messages = msgs;
				streaming = "";
				setStatus(`已回滚到快照 ${arg}`);
				refresh();
				return true;
			}
			default:
				return false;
		}
	}

	input.onSubmit = async (text: string) => {
		const value = text.trim();
		if (!value) return;

		if (pendingConfirm) {
			const ok = /^y(es)?$/i.test(value);
			const resolver = pendingConfirm.resolve;
			pendingConfirm = null;
			confirmPrompt = "";
			setStatus(`信任确认：${ok ? "已放行" : "已拒绝"}`);
			resolver(ok);
			return;
		}

		if (handleCommand(value)) {
			input.setValue("");
			return;
		}
		if (busy) return;
		busy = true;
		input.setValue("");
		setStatus("思考中…");
		streaming = "";
		refresh();
		try {
			await agent.prompt(value);
		} catch (err: any) {
			streaming = "";
			refresh();
			setStatus(`出错: ${err?.message ?? String(err)}`);
		} finally {
			busy = false;
		}
	};

	tui.setFocus(input);
	refresh();

	process.on("SIGINT", () => {
		tui.stop();
		process.exit(0);
	});
}

main().catch((err) => {
	console.error("启动失败:", err);
	process.exit(1);
});
