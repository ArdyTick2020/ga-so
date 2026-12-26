/**
 * configuration 契约测试（propmt-8 §11.3 全矩阵 + 边界情况）。
 * 每个用例在临时目录构造真实的 .agent 夹具（不 Mock 文件系统）。
 */
import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { loadAgentConfiguration } from "../configuration.parse.ts";
import { isAgentError } from "../../shares/errors.ts";
import { CONFIGURATION_KEYS, validateConfiguration } from "../configuration.keys.ts";

/** 构造临时根目录 + .agent 夹具；返回根目录路径。调用方负责清理。 */
function makeRoot(files: Record<string, string>, options: { agentAsFile?: boolean } = {}): string {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "agent-cfg-"));
	const agentDir = path.join(root, ".agent");
	if (options.agentAsFile) {
		fs.writeFileSync(agentDir, "not a directory");
		return root;
	}
	fs.mkdirSync(agentDir, { recursive: true });
	for (const [rel, content] of Object.entries(files)) {
		const target = path.join(agentDir, rel);
		fs.mkdirSync(path.dirname(target), { recursive: true });
		fs.writeFileSync(target, content);
	}
	return root;
}

function expectFatalCode(fn: () => unknown, code: string): void {
	try {
		fn();
		assert.fail(`应抛出 ${code}`);
	} catch (err) {
		assert.equal(isAgentError(err), true, "错误应为 AgentError");
		if (isAgentError(err)) {
			assert.equal(err.code, code, `错误码不匹配：${err.code}（${err.message}）`);
			assert.equal(err.isBlocking, true);
		}
	}
}

const VALID_JSON = JSON.stringify({
	model: { provider: "deepseek", id: "deepseek-chat", apiKey: "sk-test-123", params: { temperature: 0.7 } },
});
const VALID_YAML = [
	"# 主配置（YAML 允许注释）",
	"model:",
	"  provider: deepseek",
	"  id: deepseek-chat",
	"  apiKey: sk-test-123",
].join("\n");

test("1+.agent 存在 + JSON 配置：加载成功，格式与模型节点正确", () => {
	const root = makeRoot({ "agent.config.json": VALID_JSON });
	try {
		const cfg = loadAgentConfiguration(root);
		assert.equal(cfg.format, "json");
		const m = cfg.getModel();
		assert.equal(m.provider, "deepseek");
		assert.equal(m.id, "deepseek-chat");
		assert.equal(m.apiKey, "sk-test-123");
		assert.equal(m.params?.temperature, 0.7);
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("2. .agent 不存在：阻断错误 CONFIG_AGENT_DIR_MISSING，且不自动创建", () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "agent-cfg-"));
	try {
		expectFatalCode(() => loadAgentConfiguration(root), "CONFIG_AGENT_DIR_MISSING");
		assert.equal(fs.existsSync(path.join(root, ".agent")), false, "不得自动创建 .agent");
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("3. .agent 是文件而非目录：CONFIG_AGENT_DIR_NOT_DIRECTORY", () => {
	const root = makeRoot({}, { agentAsFile: true });
	try {
		expectFatalCode(() => loadAgentConfiguration(root), "CONFIG_AGENT_DIR_NOT_DIRECTORY");
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("5+9. YAML 配置：加载成功且注释正常解析", () => {
	const root = makeRoot({ "agent.config.yml": VALID_YAML });
	try {
		const cfg = loadAgentConfiguration(root);
		assert.equal(cfg.format, "yml");
		assert.equal(cfg.getModel().provider, "deepseek");
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("6. JSON 与 YAML 同时存在：CONFIG_CONFLICT，不擅自选择、不合并", () => {
	const root = makeRoot({ "agent.config.json": VALID_JSON, "agent.config.yml": VALID_YAML });
	try {
		expectFatalCode(() => loadAgentConfiguration(root), "CONFIG_CONFLICT");
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("7. 两个配置文件都不存在：CONFIG_MISSING，不自动创建默认配置", () => {
	const root = makeRoot({});
	try {
		expectFatalCode(() => loadAgentConfiguration(root), "CONFIG_MISSING");
		assert.equal(fs.existsSync(path.join(root, ".agent", "agent.config.json")), false);
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("8+10+11. JSON 注释 / JSONC / JSON5 特性均解析失败（严格 JSON）", () => {
	const cases: Array<[string, string]> = [
		["注释", '{"model": {/* 注释 */}}'],
		["JSONC 尾逗号", '{"model": {"provider": "deepseek", "id": "x",}}'],
		["JSON5 无引号键", '{model: {provider: deepseek}}'],
	];
	for (const [name, content] of cases) {
		const root = makeRoot({ "agent.config.json": content });
		try {
			expectFatalCode(() => loadAgentConfiguration(root), "CONFIG_PARSE_FAILURE");
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	}
});

test("16. 语法错误：JSON 断括号 / YAML 缩进错误 → CONFIG_PARSE_FAILURE", () => {
	const root1 = makeRoot({ "agent.config.json": '{"model": {"provider": "deepseek"' });
	try {
		expectFatalCode(() => loadAgentConfiguration(root1), "CONFIG_PARSE_FAILURE");
	} finally {
		fs.rmSync(root1, { recursive: true, force: true });
	}
	const root2 = makeRoot({
		"agent.config.yml": "model:\n provider: deepseek\n  id: bad-indent",
	});
	try {
		expectFatalCode(() => loadAgentConfiguration(root2), "CONFIG_PARSE_FAILURE");
	} finally {
		fs.rmSync(root2, { recursive: true, force: true });
	}
});

test("12. 未知 Key：根节点 / model 节点 / params 节点逐字段定位", () => {
	const root = makeRoot({
		"agent.config.yml": [
			"unknownSetting: something",
			"model:",
			"  provider: deepseek",
			"  id: deepseek-chat",
			"  unknownModelKey: 1",
			"  params:",
			"    temperature: 0.7",
			"    unknownParam: true",
		].join("\n"),
	});
	try {
		try {
			loadAgentConfiguration(root);
			assert.fail("应抛出聚合校验错误");
		} catch (err) {
			assert.equal(isAgentError(err), true);
			if (isAgentError(err)) {
				assert.equal(err.code, "CONFIG_INVALID");
				assert.equal(err.message.includes("unknownSetting"), true);
				assert.equal(err.message.includes("model.unknownModelKey"), true);
				assert.equal(err.message.includes("model.params.unknownParam"), true);
			}
		}
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("13. 已知 Key 类型错误（provider 传数字 / params.temperature 传字符串）", () => {
	const root = makeRoot({
		"agent.config.yml": "model:\n  provider: 123\n  id: deepseek-chat",
	});
	try {
		try {
			loadAgentConfiguration(root);
			assert.fail("应抛出聚合校验错误");
		} catch (err) {
			assert.equal(isAgentError(err), true);
			if (isAgentError(err)) assert.equal(err.message.includes("[model.provider]"), true);
		}
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
	const result = validateConfiguration({ model: { provider: "deepseek", id: "x", params: { temperature: "hot" } } }, { location: "t" });
	assert.equal(result.issues.some((e) => e.path === "model.params.temperature"), true);
});

test("14. 必填缺失：model 节点缺失 / model.id 缺失", () => {
	const result1 = validateConfiguration({}, { location: "t" });
	assert.equal(result1.issues.some((e) => e.code === "CONFIG_MISSING_KEY" && e.path === "model"), true);
	const result2 = validateConfiguration({ model: { provider: "deepseek" } }, { location: "t" });
	assert.equal(result2.issues.some((e) => e.code === "CONFIG_MISSING_KEY" && e.path === "model.id"), true);
});

test("15. 约束超出：temperature 域 / stopSequences 条数与元素 / baseURL 协议 / provider 格式", () => {
	const result = validateConfiguration(
		{
			model: {
				provider: "DeepSeek!", // 非法标识
				id: "x",
				baseURL: "ftp://nope",
				params: { temperature: 5, topP: 0, maxOutputTokens: 0, stopSequences: ["a", "b", "c", "d", "e"] },
			},
		},
		{ location: "t" },
	);
	const paths = result.issues.map((e) => e.path);
	for (const p of ["model.provider", "model.baseURL", "model.params.temperature", "model.params.topP", "model.params.maxOutputTokens", "model.params.stopSequences"]) {
		assert.equal(paths.includes(p), true, `缺少 ${p} 的问题报告：${JSON.stringify(paths)}`);
	}
});

test("17. 子目录配置不被递归发现（.agent/sub/agent.config.yml 不算数）", () => {
	const root = makeRoot({ "sub/agent.config.yml": VALID_YAML });
	try {
		expectFatalCode(() => loadAgentConfiguration(root), "CONFIG_MISSING");
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("18. 配置操作对象：规范化（trim）与完整字段", () => {
	const root = makeRoot({
		"agent.config.json": JSON.stringify({
			model: {
				provider: " anthropic ",
				id: " claude-sonnet ",
				baseURL: "https://proxy.example.com/v1",
				params: { maxOutputTokens: 4096, stopSequences: [" a ", "b"] },
			},
		}),
	});
	try {
		const cfg = loadAgentConfiguration(root);
		const m = cfg.getModel();
		assert.equal(m.provider, "anthropic");
		assert.equal(m.id, "claude-sonnet");
		assert.equal(m.baseURL, "https://proxy.example.com/v1");
		assert.deepEqual(m.params?.stopSequences, ["a", "b"]);
		assert.equal(m.apiKey, undefined); // 缺省 = 环境变量回退（model 模块行为）
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("补充：顶层非对象（数组/标量/null）→ CONFIG_INVALID_STRUCTURE", () => {
	for (const raw of [[1], "text", null]) {
		const r = validateConfiguration(raw, { location: "t" });
		assert.equal(r.issues.some((e) => e.code === "CONFIG_INVALID_STRUCTURE"), true);
	}
});

test("补充：注册表元数据完整（每个 Key 具备 §5.3 要求的八项定义）", () => {
	assert.ok(CONFIGURATION_KEYS.length >= 6);
	for (const k of CONFIGURATION_KEYS) {
		assert.equal(typeof k.path, "string");
		assert.equal(typeof k.type, "string");
		assert.equal(typeof k.required, "boolean");
		assert.ok(k.defaultBehavior.length > 0);
		assert.ok(k.constraints.length > 0);
		assert.ok(k.purpose.length > 0);
		assert.equal(k.extensible, false);
		assert.equal(typeof k.validate, "function");
	}
});
