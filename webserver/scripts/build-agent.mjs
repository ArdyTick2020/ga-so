/**
 * pi-agent 打包脚本
 *
 * 产物布局（src/libs/pi-agent，构建时随 nest assets 原样复制到 dist/libs/pi-agent）：
 *   index.js              → 仅 import 入口 chunk
 *   package.json          → type: module，让 node 按 ESM 解析
 *   vendor/chunk-server.js→ esbuild 打出的单文件源码
 *   src/**\/*.d.ts         → 按 agent/src 目录结构镜像的类型声明
 *
 * 依赖策略：只把 openai 留给宿主 webserver 提供，其余依赖全部打进 chunk。
 */
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import ts from "typescript";

const here = path.dirname(fileURLToPath(import.meta.url));
const webserverRoot = path.resolve(here, "..");
const agentRoot = path.resolve(webserverRoot, "..", "agent");
const agentSrc = path.join(agentRoot, "src");
const entry = path.join(agentSrc, "pi-agent.ts");
const libDir = path.join(webserverRoot, "src", "libs", "pi-agent");
const vendorDir = path.join(libDir, "vendor");

if (!existsSync(entry)) {
	console.error(`[build-agent] 未找到入口：${entry}`);
	process.exit(1);
}

rmSync(libDir, { recursive: true, force: true });
mkdirSync(vendorDir, { recursive: true });

await build({
	entryPoints: [entry],
	outfile: path.join(vendorDir, "chunk-server.js"),
	bundle: true,
	format: "esm",
	platform: "node",
	target: "node20",
	// openai 体积大且升级独立，由宿主 webserver 的 node_modules 提供
	external: ["openai"],
	banner: { js: "// pi-agent bundled entry（由 webserver/scripts/build-agent.mjs 生成）" },
	logLevel: "info",
});

writeFileSync(
	path.join(libDir, "index.js"),
	'// pi-agent 入口：真正实现见 vendor/chunk-server.js\nimport "./vendor/chunk-server.js";\n',
	"utf8",
);

writeFileSync(
	path.join(libDir, "package.json"),
	`${JSON.stringify({ name: "pi-agent", version: "0.0.1", private: true, type: "module" }, null, 2)}\n`,
	"utf8",
);

/* ---------------- 类型声明：只输出 agent/src 下的 .d.ts ---------------- */

const configFile = path.join(agentRoot, "tsconfig.json");
const read = ts.readConfigFile(configFile, ts.sys.readFile);
if (read.error) {
	console.error("[build-agent] 读取 agent/tsconfig.json 失败");
	process.exit(1);
}

const parsed = ts.parseJsonConfigFileContent(read.config, ts.sys, agentRoot);
const program = ts.createProgram(parsed.fileNames, {
	...parsed.options,
	noEmit: false,
	emitDeclarationOnly: true,
	declaration: true,
	declarationMap: false,
	rootDir: undefined,
	outDir: undefined,
});

let emitted = 0;
for (const sourceFile of program.getSourceFiles()) {
	if (sourceFile.isDeclarationFile) continue;
	// 只看 agent/src 下的源文件；vendor 与 test 不产出声明
	const inside = path.relative(agentSrc, sourceFile.fileName);
	if (inside.startsWith("..") || path.isAbsolute(inside)) continue;

	const relative = path.relative(agentRoot, sourceFile.fileName);
	const target = path.join(libDir, relative).replace(/\.(ts|tsx|mts|cts)$/, ".d.ts");

	program.emit(
		sourceFile,
		(fileName, data) => {
			if (!fileName.endsWith(".d.ts")) return;
			mkdirSync(path.dirname(target), { recursive: true });
			writeFileSync(target, data, "utf8");
			emitted += 1;
		},
		undefined,
		true,
	);
}

rmSync(path.join(os.tmpdir(), "pi-agent-types.json"), { force: true });
console.log(`[build-agent] 完成：vendor/chunk-server.js + ${emitted} 个 .d.ts → ${libDir}`);
