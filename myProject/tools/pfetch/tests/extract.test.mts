/**
 * tests/extract.test.mts — 阶段六 Extract 验收（Readability/回退/Markdown）。
 *
 * 本地页面服务提供文章页、瘦页、空页；离线 HTML 字符串验证不经网络路径。
 */

import * as http from "node:http";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { loadPage } from "../src/browser.ts";
import { extractFromDocument, extractFromHtml } from "../src/extract.ts";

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
let hooks: Record<string, unknown> = {};
let loadErr = "";
try {
	if (!DEPS_DIR) throw new Error("PFETCH_TEST_DEPS not set");
	const req = createRequire(pathToFileURL(DEPS_DIR.replace(/\/?$/, "/") + "probe-entry.js").href);
	const pkg = (n: string) => req(`${DEPS_DIR.replace(/\/?$/, "/")}${n}`);
	hooks = {
		loadUndiciImpl: async () => pkg("undici"),
		loadJsdomImpl: async () => pkg("jsdom"),
		loadReadabilityImpl: async () => pkg("@mozilla/readability"),
		loadTurndownImpl: async () => pkg("turndown"),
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

const server = http.createServer((req, res) => {
	const url = new URL(req.url ?? "/", "http://x");
	const send = (body: string) => {
		res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
		res.end(body);
	};
	switch (url.pathname) {
		case "/article.html":
			return send(`<!doctype html><html><head><title>Deep Dive Article</title></head><body>
<nav><a href="/">Home</a> <a href="/about">About</a> NAVNOISE menu links</nav>
<aside>ADNOISE sidebar promo</aside>
<article>
<h1>Deep Dive Article</h1>
${para(1)}
<p>See <a href="https://example.org/ref">the reference</a> for details.</p>
<img src="/diagram.png" alt="Architecture diagram">
${para(2)}
${para(3)}
${para(4)}
</article>
<footer>FOOTERNOISE copyright</footer>
</body></html>`);
		case "/thin.html":
			return send(`<!doctype html><html><body><p>Short.</p></body></html>`);
		case "/empty.html":
			return send(`<!doctype html><html><head><title>Empty</title></head><body><script>void 0</script></body></html>`);
		case "/long.html": {
			const body = Array.from({ length: 400 }, (_, i) => `<p>Long paragraph ${i} with enough words to pass readability thresholds and form a substantial article body for truncation testing purposes today now.</p>`).join("");
			return send(`<!doctype html><html><head><title>Long</title></head><body><article>${body}</article></body></html>`);
		}
		default:
			res.writeHead(404);
			return res.end("nf");
	}
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
const ALLOW = { allowPrivateHosts: true, proxy: false as const, settleMs: 0 };

section("A. article page (readability path)");
{
	const page = await loadPage(`${base}/article.html`, ALLOW, hooks);
	const before = page.serialize();
	const r = await extractFromDocument(page.document as never, `${base}/article.html`, {}, hooks);
	check("A1 source=readability", r.source === "readability", r.source);
	check("A2 title from article", r.title.includes("Deep Dive"), r.title);
	check("A3 body paragraph present", r.text.includes("Paragraph 1") && r.text.includes("Paragraph 4"));
	check("A4 nav noise excluded", !r.text.includes("NAVNOISE"), r.text.slice(0, 200));
	check("A5 footer noise excluded", !r.text.includes("FOOTERNOISE"));
	check("A6 confidence high/medium", r.confidence === "high" || r.confidence === "medium", r.confidence);
	check("A7 markdown heading", /(^|\n)#\s/.test(r.markdown), r.markdown.slice(0, 200));
	check("A8 markdown link preserved", r.markdown.includes("[the reference](https://example.org/ref)"), r.markdown.slice(0, 400));
	check("A9 markdown image alt preserved", r.markdown.includes("![Architecture diagram]"), r.markdown.slice(0, 400));
	check("A10 markdownAvailable true", r.markdownAvailable === true);
	check("A11 original document unmutated", page.serialize() === before && before.includes("NAVNOISE"));
	page.close();
}

section("B. thin page (fallback path)");
{
	const page = await loadPage(`${base}/thin.html`, ALLOW, hooks);
	const r = await extractFromDocument(page.document as never, `${base}/thin.html`, {}, hooks);
	check("B1 source=dom-fallback", r.source === "dom-fallback", r.source);
	check("B2 short text captured", r.text.includes("Short."));
	check("B3 confidence low", r.confidence === "low", r.confidence);
	page.close();
}

section("C. empty page");
{
	const page = await loadPage(`${base}/empty.html`, ALLOW, hooks);
	const r = await extractFromDocument(page.document as never, `${base}/empty.html`, {}, hooks);
	check("C1 no throw, empty text", r.text === "" && r.markdown === "");
	check("C2 confidence low + reason present", r.confidence === "low" && r.reason.length > 0);
	page.close();
}

section("D. truncation budget");
{
	const page = await loadPage(`${base}/long.html`, ALLOW, hooks);
	const r = await extractFromDocument(page.document as never, `${base}/long.html`, { maxChars: 2000 }, hooks);
	check("D1 truncated at budget", r.truncated === true && r.chars <= 2000, `chars=${r.chars}`);
	check("D2 source still identified", r.source === "readability" || r.source === "dom-fallback");
	page.close();
}

section("E. offline HTML string mode");
{
	const html = `<!doctype html><html><head><title>Offline Piece</title></head><body><article><h1>Offline Piece</h1>${para(1)}${para(2)}${para(3)}</article></body></html>`;
	const r = await extractFromHtml(html, "https://example.org/offline", {}, hooks);
	check("E1 title", r.title.includes("Offline"), r.title);
	check("E2 body present", r.text.includes("Paragraph 1"));
	check("E3 url echoed", r.url === "https://example.org/offline");
}

section("F. missing readability graceful fallback");
{
	const page = await loadPage(`${base}/article.html`, ALLOW, hooks);
	const r = await extractFromDocument(page.document as never, `${base}/article.html`, {}, {
		...hooks,
		loadReadabilityImpl: async () => { throw new Error("simulated missing dep"); },
	});
	check("F1 falls back without throw", r.source === "dom-fallback");
	check("F2 reason mentions fallback cause", /Readability 不可用/.test(r.reason), r.reason);
	check("F3 body still extracted", r.text.includes("Paragraph 1"));
	page.close();
}

server.close();
console.log(`\nTOTAL: ${passed} passed, ${failed} failed`);
if (failed > 0) console.log("FAILURES:\n" + failures.map((f) => " - " + f).join("\n"));
process.exitCode = failed > 0 ? 1 : 0;
