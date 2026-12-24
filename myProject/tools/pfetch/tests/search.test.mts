/**
 * tests/search.test.mts — 阶段七 Search 验收（本地仿真搜索引擎）。
 *
 * 本地服务按 SearXNG 研究确认的各引擎响应结构产出仿真结果页；
 * 真实引擎在沙箱不可达（见 RESEARCH.md），故解析与合并口径以本地仿真验证，
 * 不对真实站点可用性做任何声明。
 */

import * as http from "node:http";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { searchWeb, SUPPORTED_ENGINES } from "../src/search.ts";
import { PFetchError } from "../abc.ts";

let passed = 0;
let failed = 0;
const failures: string[] = [];
function check(name: string, cond: boolean, extra = ""): void {
	if (cond) passed++;
	else {
		failed++;
		failures.push(`${name}${extra ? " :: " + extra : ""}`);
		console.log(`  FAIL ${name}${extra ? " :: " + extra : ""}`);
	}
}
function section(t: string): void {
	console.log(`\n== ${t} ==`);
}

const DEPS_DIR = process.env.PFETCH_TEST_DEPS ?? "";
const UNDICI_PATH = process.env.PFETCH_TEST_UNDICI ?? "";
let hooks: Record<string, unknown> = {};
let loadErr = "";
try {
	if (!DEPS_DIR) throw new Error("PFETCH_TEST_DEPS not set");
	const req = createRequire(pathToFileURL(DEPS_DIR.replace(/\/?$/, "/") + "probe-entry.js").href);
	const pkg = (n: string) => req(`${DEPS_DIR.replace(/\/?$/, "/")}${n}`);
	hooks = {
		loadUndiciImpl: async () => (UNDICI_PATH ? createRequire(pathToFileURL(UNDICI_PATH).href)(UNDICI_PATH) : pkg("undici")),
		loadJsdomImpl: async () => pkg("jsdom"),
	};
} catch (e) {
	loadErr = e instanceof Error ? e.message : String(e);
}
section("0. dependency availability");
check("deps injected", !loadErr, loadErr.slice(0, 120));
if (loadErr) {
	console.log(`TOTAL: 0 passed, 1 failed (${loadErr.slice(0, 120)})`);
	process.exit(1);
}

const Shared = "https://shared.example/article?utm_source=x";
const SharedCanon = "https://shared.example/article";
const b64url = (s: string) => Buffer.from(s, "utf-8").toString("base64url");
const bingCk = `https://www.bing.com/ck/a?u=a1${b64url(Shared)}&ntb=1`;

const server = http.createServer((req, res) => {
	const url = new URL(req.url ?? "/", "http://x");
	const sendHtml = (body: string) => {
		res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
		res.end(body);
	};
	let body = "";
	req.on("data", (c) => (body += c));
	req.on("end", () => {
		const p = url.pathname;
		if (p === "/bing/search") {
			// 必须携带 q 与 adlt
			if (!url.searchParams.get("q") || !url.searchParams.get("adlt")) {
				res.writeHead(400); res.end("missing params"); return;
			}
			return sendHtml(`<html><body><ol id="b_results">
<li class="b_algo"><h2><a href="${bingCk}">Shared Article Via Bing</a></h2><p><span class="algoSlug_icon">ico</span>Snippet about bing shared.</p></li>
<li class="b_algo"><h2><a href="https://bing-only.example/only">Bing Only Result</a></h2><p>Bing only snippet.</p></li>
<li class="b_algo"><h2><a href="https://bing-second.example/s">Second Bing</a></h2><p>Second snippet.</p></li>
</ol></body></html>`);
		}
		if (p === "/ddg/html/") {
			const form = new URLSearchParams(body);
			if (!form.get("q")) { res.writeHead(400); res.end("missing q"); return; }
			const ddgLink = (u: string) => `//duckduckgo.com/l/?uddg=${encodeURIComponent(u)}&rut=deadbeef`;
			return sendHtml(`<html><body><div id="links">
<div class="result web-result"><h2><a href="${ddgLink(Shared)}">Shared Article Via DDG</a></h2><a class="result__snippet">DDG shared snippet.</a></div>
<div class="result web-result result--ad"><h2><a href="${ddgLink("https://ad.example/buy")}">Sponsored Ad</a></h2><a class="result__snippet">buy now</a></div>
<div class="result web-result"><h2><a href="${ddgLink("https://ddg-only.example/o")}">DDG Only</a></h2><a class="result__snippet">DDG only snippet.</a></div>
</div></body></html>`);
		}
		if (p === "/brave/search") {
			if (!url.searchParams.get("q")) { res.writeHead(400); res.end("missing q"); return; }
			const payload = {
				data: [
					{},
					{
						data: {
							body: {
								response: {
									web: {
										results: [
											{ title: "Shared Article Via Brave", url: Shared, description: "Brave <b>shared</b> snippet." },
											{ title: "Brave Only", url: "https://brave-only.example/b", description: "Brave only." },
										],
									},
								},
							},
						},
					},
				],
			};
			return sendHtml(`<html><head><script>kit.start(app, el, ${JSON.stringify(payload)});</script></head><body></body></html>`);
		}
		res.writeHead(404);
		res.end("nf");
	});
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
const ENDPOINTS = {
	bing: `${base}/bing`,
	duckduckgo: `${base}/ddg`,
	brave: `${base}/brave`,
};

section("A. three-engine merge + dedupe");
{
	const out = await searchWeb("overlap query", { allowPrivateHosts: true, proxy: false, endpoints: ENDPOINTS }, hooks);
	const shared = out.results.find((r) => r.url === SharedCanon);
	check("A1 all engines used", out.enginesUsed.length === 3, out.enginesUsed.join(","));
	check("A2 shared article merged once", !!shared);
	check("A3 sources merged from 3 engines", shared?.sources.includes("bing") && shared?.sources.includes("duckduckgo") && shared?.sources.includes("brave"), JSON.stringify(shared?.sources));
	check("A4 first-seen (bing) title kept", shared?.title === "Shared Article Via Bing", shared?.title);
	check("A5 no errors", out.errors.length === 0, JSON.stringify(out.errors));
	const urls = out.results.map((r) => r.url);
	check("A6 ddg ad excluded", !urls.some((u) => u.includes("ad.example")));
	check("A7 engine order preserved (bing first item at head)", out.results[0]?.url === SharedCanon, out.results[0]?.url);
	check("A8 unique extras all present", urls.includes("https://bing-only.example/only") && urls.includes("https://ddg-only.example/o") && urls.includes("https://brave-only.example/b"));
	check("A9 supported engines list", SUPPORTED_ENGINES.join(",") === "bing,duckduckgo,brave");
}

section("B. decoders");
{
	// A 段已断言共享链接经 ck/a(.bing) 与 uddg(ddg) 解码至同一 canonical；
	// 此处单独检查 brave 描述去标签。
	const out = await searchWeb("q2", { engines: ["brave"], allowPrivateHosts: true, proxy: false, endpoints: ENDPOINTS }, hooks);
	const shared = out.results.find((r) => r.url === SharedCanon);
	check("B1 brave description tags stripped", shared?.snippet.includes("Brave shared snippet"), shared?.snippet);
}

section("C. partial engine failure recorded");
{
	const out = await searchWeb("q3", {
		allowPrivateHosts: true,
		proxy: false,
		endpoints: { ...ENDPOINTS, duckduckgo: "http://127.0.0.1:1/ddg" },
		retries: 0,
	} as never, hooks);
	check("C1 results from healthy engines", out.results.length >= 2);
	check("C2 failure recorded", out.errors.some((e) => e.engine === "duckduckgo"), JSON.stringify(out.errors));
	check("C3 enginesUsed excludes failed", !out.enginesUsed.includes("duckduckgo"));
}

section("D. total failure + param validation");
{
	let totalFailKind = "";
	try {
		await searchWeb("q", {
			allowPrivateHosts: true,
			proxy: false,
			endpoints: { bing: "http://127.0.0.1:1/b", duckduckgo: "http://127.0.0.1:1/d", brave: "http://127.0.0.1:1/v" },
			retries: 0,
		} as never, hooks);
	} catch (e) {
		totalFailKind = e instanceof PFetchError ? e.kind : "?";
	}
	check("D1 all-fail throws search kind", totalFailKind === "search", totalFailKind);

	let emptyKind = "";
	try { await searchWeb("   ", {}, hooks); } catch (e) { emptyKind = e instanceof PFetchError ? e.kind : "?"; }
	check("D2 empty query rejected", emptyKind === "invalid-params", emptyKind);

	let unknownKind = "";
	try { await searchWeb("q", { engines: ["nope"] }, hooks); } catch (e) { unknownKind = e instanceof PFetchError ? e.kind : "?"; }
	check("D3 unknown engine rejected", unknownKind === "invalid-params", unknownKind);
}

server.close();
console.log(`\nTOTAL: ${passed} passed, ${failed} failed`);
if (failed > 0) console.log("FAILURES:\n" + failures.map((f) => " - " + f).join("\n"));
process.exitCode = failed > 0 ? 1 : 0;
