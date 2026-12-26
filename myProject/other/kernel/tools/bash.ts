import { spawn } from "node:child_process";
import type { AgentTool, AgentToolResult, AgentToolUpdateCallback } from "@earendil-works/pi-agent-core";

export interface BashParams {
	command: string;
	timeout?: number; // 秒
	description?: string;
}

export interface BashDetails {
	exitCode: number | null;
	durationMs: number;
	stdout: string;
	stderr: string;
}

const DEFAULT_TIMEOUT_S = 120;
const MAX_OUTPUT_BYTES = 50 * 1024;
const IS_WINDOWS = process.platform === "win32";

/** Windows 上无 bash，改用 PowerShell 执行；其它平台保持 bash -lc */
function shellCommand(command: string): { file: string; args: string[] } {
	if (IS_WINDOWS) {
		return { file: "powershell.exe", args: ["-NoProfile", "-NonInteractive", "-Command", command] };
	}
	return { file: "bash", args: ["-lc", command] };
}

function clip(text: string): string {
	if (Buffer.byteLength(text, "utf8") <= MAX_OUTPUT_BYTES) return text;
	return Buffer.from(text, "utf8").subarray(0, MAX_OUTPUT_BYTES).toString("utf8") + "\n...[输出已截断]";
}

/** 执行 shell 命令，合并输出返回；超时或退出码非 0 视为错误 */
export function createBashTool(cwd: string): AgentTool<BashParams, BashDetails> {
	return {
		name: "bash",
		label: "Bash",
		description: "在当前工作目录执行 shell 命令，返回 stdout/stderr 与退出码。长任务请设 timeout（秒）。",
		parameters: {
			type: "object",
			properties: {
				command: { type: "string", description: "要执行的 shell 命令" },
				timeout: { type: "number", description: "超时秒数，默认 120" },
				description: { type: "string", description: "这条命令做什么（一句话）" },
			},
			required: ["command"],
		},
		async execute(_id, params, signal, onUpdate?: AgentToolUpdateCallback<BashDetails>): Promise<AgentToolResult<BashDetails>> {
			const timeoutMs = (params.timeout ?? DEFAULT_TIMEOUT_S) * 1000;
			const startedAt = Date.now();

			return await new Promise((resolve, reject) => {
				const shell = shellCommand(params.command);
				const child = spawn(shell.file, shell.args, {
					cwd,
					env: process.env,
					stdio: ["ignore", "pipe", "pipe"],
				});

				let stdout = "";
				let stderr = "";
				let settled = false;

				const timer = setTimeout(() => {
					if (settled) return;
					child.kill("SIGKILL");
				}, timeoutMs);

				const abortHandler = () => {
					child.kill("SIGKILL");
				};
				signal?.addEventListener("abort", abortHandler);

				child.stdout.on("data", (chunk: Buffer) => {
					stdout += chunk.toString("utf8");
					onUpdate?.({
						content: [{ type: "text", text: clip(stdout).slice(-2000) }],
						details: { exitCode: null, durationMs: Date.now() - startedAt, stdout: clip(stdout), stderr: clip(stderr) },
					});
				});
				child.stderr.on("data", (chunk: Buffer) => {
					stderr += chunk.toString("utf8");
				});

				child.on("error", (err) => {
					if (settled) return;
					settled = true;
					clearTimeout(timer);
					signal?.removeEventListener("abort", abortHandler);
					reject(err);
				});

				child.on("close", (code) => {
					if (settled) return;
					settled = true;
					clearTimeout(timer);
					signal?.removeEventListener("abort", abortHandler);

					const durationMs = Date.now() - startedAt;
					const out = clip(stdout);
					const err = clip(stderr);
					const body = [out && `stdout:\n${out}`, err && `stderr:\n${err}`, `exit code: ${code}`]
						.filter(Boolean)
						.join("\n\n");

					const result: AgentToolResult<BashDetails> = {
						content: [{ type: "text", text: body || "(无输出)" }],
						details: { exitCode: code, durationMs, stdout: out, stderr: err },
						isError: code !== 0,
					};
					resolve(result);
				});
			});
		},
	};
}
