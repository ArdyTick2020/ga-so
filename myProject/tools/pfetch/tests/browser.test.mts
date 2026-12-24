/**
 * tests/browser.test.mts — 阶段四 Browser + Accessibility 验收（本地可控页面）。
 *
 * 依赖经环境变量 PFETCH_TEST_DEPS（本地探针 node_modules 目录）注入
 * jsdom/undici/dom-accessibility-api/aria-query；未设置则按 missing-dep 失败呈现。
 */

import * as http from "node:http";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { loadPage } from "../src/browser.ts";
import { buildAriaSnapshot, renderAriaSnapshot } from "../src/accessibility.ts";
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
async function expectKind(name: string, fn: () => Promise<unknown>, kind: string): Promise<void> {
	try {
		await fn();
		check(name, false, "did not throw");
	} catch (e) {
		const k = e instanceof PFetchError ? e.kind : `OTHER:${(e as Error)?.message?.slice(0, 80)}`;
		check(name, k === kind, `kind=${k}`);
	}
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
		loadDomA11yImpl: async () => pkg("dom-accessibility-api"),
		loadAriaQueryImpl: async () => pkg("aria-query"),
	};
} catch (e) {
	loadErr = e instanceof Error ? e.message : String(e);
}

section("0. dependency availability");
check("deps dir injected", !loadErr, loadErr.slice(0, 120));
if (loadErr) {
	console.log(`TOTAL: 0 passed, 1 failed (deps unavailable: ${loadErr.slice(0, 120)})`);
	process.exit(1);
}

const server = http.createServer((req, res) => {
	const url = new URL(req.url ?? "/", "http://x");
	const send = (code: number, body: string | Buffer, ct = "text/html; charset=utf-8") => {
		res.writeHead(code, { "content-type": ct });
		res.end(body);
	};
	switch (url.pathname) {
		case "/static.html":
			return send(200, `<!doctype html><html><head><title>Static Page</title></head><body>
<h1>Static Heading</h1><p>Static paragraph text.</p>
<a href="/static.html">self</a><a href="https://example.org/">ext</a>
<form action="/s"><input name="q"></form>
<iframe src="/frame.html"></iframe><img src="/img.png">
<script src="/app.js"></script></body></html>`);
		case "/frame.html":
			return send(200, `<html><body><p>inside-frame</p></body></html>`);
		case "/app.js":
			res.writeHead(200, { "content-type": "text/javascript" });
			return res.end(`window.__appLoaded = true;`);
		case "/img.png":
			res.writeHead(200, { "content-type": "image/png" });
			return res.end(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
		case "/dynamic.html":
			return send(200, `<!doctype html><html><head><title>Dyn</title></head><body><p>base</p>
<script src="/dyn.js"></script>
<script>setTimeout(() => { const d = document.createElement('div'); d.id='dyn'; d.textContent='dynamic-dom-ready'; document.body.appendChild(d); }, 50);</script>
</body></html>`);
		case "/dyn.js":
			res.writeHead(200, { "content-type": "text/javascript" });
			return res.end(`document.title = document.title + '-js';`);
		case "/throw.html":
			return send(200, `<!doctype html><html><body><p>before</p><script>throw new Error('boom-script');</script><p>after</p></body></html>`);
		case "/many.html": {
			const scripts = Array.from({ length: 20 }, (_, i) => `<script src="/s.js?n=${i}"></script>`).join("");
			return send(200, `<!doctype html><html><body>${scripts}</body></html>`);
		}
		case "/s.js":
			res.writeHead(200, { "content-type": "text/javascript" });
			return res.end(`/* sub */`);
		case "/hang.html":
			return send(200, `<!doctype html><html><body><script src="/hang.js"></script><p>hanging</p></body></html>`);
		case "/hang.js": {
			// 永不返回（测试页超时）
			return;
		}
		case "/bin":
			res.writeHead(200, { "content-type": "application/octet-stream" });
			return res.end(Buffer.from([1, 2, 3, 4]));
		case "/a11y.html":
			return send(200, `<!doctype html><html><head><title>A11y Page</title></head><body>
<h2>Section Title</h2>
<button aria-label="Save document">Save</button>
<a href="/static.html">Go static</a>
<label for="q">Search box</label><input id="q" type="text">
<button id="ghost" style="display:none">GhostButton</button>
<ul><li>First item</li><li>Second item</li></ul>
</body></html>`);
		case "/redir.html":
			res.writeHead(302, { location: "/static.html" });
			return res.end();
		default:
			return send(404, "nf");
	}
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const port = (server.address() as { port: number }).port;
const base = `http://127.0.0.1:${port}`;
const ALLOW = { allowPrivateHosts: true, proxy: false as const, settleMs: 400 };

section("A. static page");
{
	const page = await loadPage(`${base}/static.html`, ALLOW, hooks);
	check("A1 title", page.title === "Static Page", page.title);
	check("A2 stats elements>0", page.stats.elements > 0, `elements=${page.stats.elements}`);
	check("A3 links=2 forms=1 iframes=1", page.stats.links === 2 && page.stats.forms === 1 && page.stats.iframes === 1, JSON.stringify(page.stats));
	check("A4 serialize contains body text", page.serialize().includes("Static Heading"));
	check("A5 subresource script loaded", page.stats.subresourcesLoaded >= 1, `loaded=${page.stats.subresourcesLoaded}`);
	check("A6 main status 200", page.status === 200);
	page.close();
	page.close();
	check("A7 double close idempotent", true);
}

section("B. dynamic DOM via scripts");
{
	const page = await loadPage(`${base}/dynamic.html`, ALLOW, hooks);
	const html = page.serialize();
	check("B1 setTimeout-injected content present", html.includes("dynamic-dom-ready"));
	check("B2 external script mutated title", page.title === "Dyn-js", page.title);
	check("B3 dynamicDom flag", page.stats.dynamicDom === true);
	check("B4 scripts counted", page.stats.scripts >= 2);
	page.close();
}

section("C. script error non-fatal");
{
	const page = await loadPage(`${base}/throw.html`, ALLOW, hooks);
	check("C1 page still renders around throw", page.serialize().includes("after"));
	check("C2 script error counted", page.stats.scriptErrors >= 1, `scriptErrors=${page.stats.scriptErrors}`);
	page.close();
}

section("D. subresource cap");
{
	const page = await loadPage(`${base}/many.html`, { ...ALLOW, maxSubresources: 5 }, hooks);
	check("D1 cap stops excess (loaded <= 5 failed >= 1)", page.stats.subresourcesLoaded <= 5 && page.stats.subresourcesFailed >= 10,
		`loaded=${page.stats.subresourcesLoaded} failed=${page.stats.subresourcesFailed}`);
	page.close();
}

section("E. page timeout on hanging subresource");
{
	const t0 = Date.now();
	await expectKind("E1 hanging script times out", () => loadPage(`${base}/hang.html`, { ...ALLOW, pageTimeoutMs: 1200, settleMs: 0 }, hooks), "timeout");
	check("E2 prompt timeout", Date.now() - t0 < 4000, `${Date.now() - t0}ms`);
}

section("F. SSRF + non-HTML guards");
{
	await expectKind("F1 loopback blocked by default policy", () => loadPage(`${base}/static.html`, { proxy: false }, hooks), "blocked-url");
	await expectKind("F2 octet-stream rejected", () => loadPage(`${base}/bin`, ALLOW, hooks), "render");
}

section("G. redirect final URL");
{
	const page = await loadPage(`${base}/redir.html`, ALLOW, hooks);
	check("G1 finalUrl after redirect", page.finalUrl === `${base}/static.html`, page.finalUrl);
	check("G2 title from target", page.title === "Static Page");
	page.close();
}

section("H. ARIA approx snapshot");
{
	const page = await loadPage(`${base}/a11y.html`, ALLOW, hooks);
	const snap = await buildAriaSnapshot(page.document as never, {}, hooks);
	check("H1 mode aria-approx", snap.mode === "aria-approx");
	const rendered = renderAriaSnapshot(snap);
	check("H2 heading role present", /heading/.test(rendered), rendered.slice(0, 300));
	check("H3 button with accessible name", rendered.includes("Save document"), rendered.slice(0, 300));
	check("H4 link role present", /link/.test(rendered));
	check("H5 textbox/searchbox labelled", /textbox|searchbox/.test(rendered), rendered.slice(0, 400));
	check("H6 ghost hidden button excluded", !rendered.includes("GhostButton"), rendered.slice(0, 400));
	check("H7 listitem text leaves present", rendered.includes("First item"));
	page.close();
}

section("I. no-scripts mode");
{
	const page = await loadPage(`${base}/dynamic.html`, { ...ALLOW, runScripts: false }, hooks);
	// 注意：字符串字面量本身存在于内联脚本源码中，故以动态元素 id 判定执行与否。
	check("I1 dynamic content absent without scripts", !page.serialize().includes('id="dyn"'));
	check("I2 title untouched", page.title === "Dyn");
	page.close();
}

server.close();
console.log(`\nTOTAL: ${passed} passed, ${failed} failed`);
if (failed > 0) console.log("FAILURES:\n" + failures.map((f) => " - " + f).join("\n"));
process.exitCode = failed > 0 ? 1 : 0;
