/**
 * tests/integration.test.mts — 阶段九集成验收（根工具 bin.ts）。
 *
 * 本地综合服务：文章页（正文提取）、动态页（脚本渲染）、三引擎仿真检索。
 */

import * as http from "node:http";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { createPfetchTool } from "../bin.ts";
import { closeNetwork } from "../src/network.ts";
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
let loadErr = "";
let hooks: Record<string, unknown> = {};
try {
	if (!DEPS_DIR) throw new Error("PFETCH_TEST_DEPS not set");
	const req = createRequire(pathToFileURL(DEPS_DIR.replace(/\/?$/, "/") + "probe-entry.js").href);
	const pkg = (n: string) => req(`${DEPS_DIR.replace(/\/?$/, "/")}${n}`);
	hooks = {
		loadUndiciImpl: async () => pkg("undici"),
		loadJsdomImpl: async () => pkg("jsdom"),
		loadReadabilityImpl: async () => pkg("@mozilla/readability"),
		loadTurndownImpl: async () => pkg("turndown"),
		loadDomA11yImpl: async () => pkg("dom-accessibility-api"),
		loadAriaQueryImpl: async () => pkg("aria-query"),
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

const para = (n: number) =>
	`<p>Paragraph ${n} of the article body with sufficiently many words to look like genuine article prose for the readability scoring algorithm to treat it as the main content region of the page overall yes.</p>`;
const b64url = (s: string) => Buffer.from(s, "utf-8").toString("base64url");
const Shared = "https://shared.example/article?utm_source=x";
const bingCk = `https://www.bing.com/ck/a?u=a1${b64url(Shared)}&ntb=1`;

const server = http.createServer((req, res) => {
	const url = new URL(req.url ?? "/", "http://x");
	const send = (body: string, ct = "text/html; charset=utf-8") => {
		res.writeHead(200, { "content-type": ct });
		res.end(body);
	};
	if (url.pathname === "/article.html") {
		return send(`<!doctype html><html><head><title>Integration Article</title></head><body>
<nav>NAVNOISE home about</nav>
<article><h1>Integration Article</h1>${para(1)}<p>See <a href="https://example.org/ref">reference</a> here.</p>${para(2)}${para(3)}</article>
</body></html>`);
	}
	if (url.pathname === "/dynamic.html") {
		return send(`<!doctype html><html><body><p>base</p><script>setTimeout(() => { const d = document.createElement('div'); d.id='dyn'; d.textContent='DYNMARKER'; document.body.appendChild(d); }, 30);</script></body></html>`);
	}
	if (url.pathname === "/bin") {
		res.writeHead(200, { "content-type": "application/octet-stream" });
		return res.end(Buffer.from([1, 2, 3]));
	}
	if (url.pathname === "/bing/search") {
		return send(`<html><body><ol id="b_results"><li class="b_algo"><h2><a href="${bingCk}">Shared Via Bing</a></h2><p>bing snippet</p></li><li class="b_algo"><h2><a href="https://bing-only.example/o">Bing Only</a></h2><p>only snippet</p></li></ol></body></html>`);
	}
	if (url.pathname === "/ddg/html/") {
		let body = "";
		req.on("data", (c) => (body += c));
		req.on("end", () => {
			const link = (u: string) => `//duckduckgo.com/l/?uddg=${encodeURIComponent(u)}&rut=x`;
			return send(`<html><body><div id="links"><div class="result web-result"><h2><a href="${link(Shared)}">Shared Via DDG</a></h2><a class="result__snippet">ddg snippet</a></div></div></body></html>`);
		});
		return;
	}
	if (url.pathname === "/brave/search") {
		const payload = { data: [{}, { data: { body: { response: { web: { results: [{ title: "Shared Via Brave", url: Shared, description: "brave snippet" }] } } } } }] };
		return send(`<html><head><script>kit.start(app, el, ${JSON.stringify(payload)});</script></head><body></body></html>`);
	}
	res.writeHead(404);
	res.end("nf");
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

const tool = createPfetchTool({
	network: { allowPrivateHosts: true, proxy: false, timeoutMs: 15_000, settleMs: 300 } as never,
	hooks: hooks as never,
	searchEndpoints: { bing: `${base}/bing`, duckduckgo: `${base}/ddg`, brave: `${base}/brave` },
});
const call = async (params: never) => tool.execute("t1", params as never, undefined);

section("A. fetch markdown (light path)");
{
	const r = await call({ op: "fetch", url: `${base}/article.html` });
	const text = (r.content[0] as { text: string }).text;
	check("A1 tool name/structure", tool.name === "pfetch" && text.length > 0);
	check("A2 untrusted banner present", text.includes("不可信"));
	check("A3 body extracted", text.includes("Paragraph 1") && text.includes("Paragraph 3"));
	check("A4 nav noise excluded", !text.includes("NAVNOISE"));
	check("A5 markdown link kept", text.includes("[reference](https://example.org/ref)"));
	check("A6 details source/confidence", typeof r.details.source === "string" && typeof r.details.confidence === "string",
		JSON.stringify(r.details).slice(0, 160));
}

section("B. fetch text mode");
{
	const r = await call({ op: "fetch", url: `${base}/article.html`, mode: "text" });
	const text = (r.content[0] as { text: string }).text;
	check("B1 plain text no md link syntax", text.includes("Paragraph 2") && !text.includes("](https://"));
	check("B2 details mode", r.details.mode === "text");
}

section("C. fetch aria + meta + html modes");
{
	const aria = await call({ op: "fetch", url: `${base}/article.html`, mode: "aria" });
	const atext = (aria.content[0] as { text: string }).text;
	check("C1 aria snapshot mode labelled", atext.includes("aria-approx") || atext.includes("text-fallback"), atext.slice(0, 200));

	const meta = await call({ op: "fetch", url: `${base}/article.html`, mode: "meta" });
	const mtext = (meta.content[0] as { text: string }).text;
	check("C2 meta stats lines", mtext.includes("元素:") && mtext.includes("标题:"), mtext.slice(0, 200));

	const html = await call({ op: "fetch", url: `${base}/dynamic.html`, mode: "html" });
	const htext = (html.content[0] as { text: string }).text;
	check("C3 rendered dynamic DOM in html mode", htext.includes("DYNMARKER"), htext.slice(0, 300));
}

section("D. fetch param errors");
{
	const kinds: string[] = [];
	try { await call({ op: "fetch", url: "" }); } catch (e) { kinds.push(e instanceof PFetchError ? e.kind : "?"); }
	try { await call({ op: "nope", url: "http://x" }); } catch (e) { kinds.push(e instanceof PFetchError ? e.kind : "?"); }
	try { await call({ op: "fetch", url: `${base}/article.html`, mode: "video" }); } catch (e) { kinds.push(e instanceof PFetchError ? e.kind : "?"); }
	check("D1 empty url -> invalid-params", kinds[0] === "invalid-params", kinds.join(","));
	check("D2 unknown op -> invalid-params", kinds[1] === "invalid-params");
	check("D3 bad mode -> invalid-params", kinds[2] === "invalid-params");
}

section("E. non-HTML markdown request refused honestly");
{
	let kind = "";
	let msg = "";
	try {
		await call({ op: "fetch", url: `${base}/bin`, mode: "markdown" });
	} catch (e) {
		kind = e instanceof PFetchError ? e.kind : "?";
		msg = e instanceof Error ? e.message : "";
	}
	check("E1 render kind", kind === "render", `${kind} ${msg.slice(0, 80)}`);
}

section("F. search via root tool + filter");
{
	const r = await call({ op: "search", query: "shared", maxResults: 10 });
	const text = (r.content[0] as { text: string }).text;
	check("F1 results listed", text.includes("Shared Via Bing") || text.includes("shared.example/article"), text.slice(0, 300));
	check("F2 details results present", Array.isArray(r.details.results) && (r.details.results as unknown[]).length >= 2);
	check("F3 engines all used", (r.details.enginesUsed as string[]).length === 3, JSON.stringify(r.details.enginesUsed));

	const filtered = await call({ op: "search", query: "shared", allowDomains: ["bing-only.example"] });
	check("F4 domain filter narrows", (filtered.details.results as Array<{ url: string }>).every((x) => x.url.includes("bing-only.example")),
		JSON.stringify(filtered.details.results).slice(0, 200));
}

section("G. search total failure surfaces kind");
{
	const deadTool = createPfetchTool({
		network: { allowPrivateHosts: true, proxy: false, timeoutMs: 3000 } as never,
		hooks: hooks as never,
		searchEndpoints: { bing: "http://127.0.0.1:1/b", duckduckgo: "http://127.0.0.1:1/d", brave: "http://127.0.0.1:1/v" },
	});
	let kind = "";
	try {
		await deadTool.execute("t2", { op: "search", query: "x" } as never, undefined);
	} catch (e) {
		kind = e instanceof PFetchError ? e.kind : "?";
	}
	check("G1 kind=search", kind === "search", kind);
}

await closeNetwork();
server.close();
console.log(`\nTOTAL: ${passed} passed, ${failed} failed`);
if (failed > 0) console.log("FAILURES:\n" + failures.map((f) => " - " + f).join("\n"));
process.exitCode = failed > 0 ? 1 : 0;
