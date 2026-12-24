/**
 * tests/filter.test.mts — 阶段八 Filter 验收（纯函数，确定性）。
 */

import { canonicalizeUrl, normalizeTitle, applyResultFilter } from "../src/filter.ts";
import type { SearchResultItem } from "../abc.ts";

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

const item = (title: string, url: string, snippet = "", sources = ["bing"]): SearchResultItem => ({ title, url, snippet, sources });

section("A. canonicalizeUrl");
{
	check("A1 scheme/host lowercased", canonicalizeUrl("HTTPS://EXAMPLE.COM/Path") === "https://example.com/Path");
	check("A2 default port removed", canonicalizeUrl("http://example.com:80/a") === "http://example.com/a");
	check("A3 non-default port kept", canonicalizeUrl("https://example.com:8443/a") === "https://example.com:8443/a");
	check("A4 fragment dropped", canonicalizeUrl("https://example.com/a#sec") === "https://example.com/a");
	check("A5 utm stripped", canonicalizeUrl("https://example.com/a?utm_source=x&id=1") === "https://example.com/a?id=1");
	check("A6 fbclid/gclid stripped", canonicalizeUrl("https://example.com/a?fbclid=zzz&gclid=yyy") === "https://example.com/a");
	check("A7 query sorted", canonicalizeUrl("https://example.com/a?b=2&a=1") === "https://example.com/a?a=1&b=2");
	check("A8 trailing slash normalized", canonicalizeUrl("https://example.com/a/") === "https://example.com/a");
	check("A9 root slash preserved", canonicalizeUrl("https://example.com/") === "https://example.com/");
	check("A10 non-http rejected", canonicalizeUrl("ftp://example.com/a") === null);
	check("A11 garbage rejected", canonicalizeUrl("::not a url::") === null);
}

section("B. domain policy");
{
	const items = [
		item("Keep A", "https://good.example/a"),
		item("Drop B sub", "https://sub.bad.example/b"),
		item("Keep C", "https://other.example/c"),
	];
	const blocked = applyResultFilter(items, { blockDomains: [".bad.example"] });
	check("B1 blocked subdomain dropped, parent kept", blocked.items.length === 2 && blocked.stats.droppedByBlockDomain === 1, JSON.stringify(blocked.stats));
	const allowed = applyResultFilter(items, { allowDomains: ["good.example"] });
	check("B2 allowlist keeps only match", allowed.items.length === 1 && allowed.stats.droppedByAllowDomain === 2);
	const exact = applyResultFilter([item("X", "https://notbad.example/x")], { blockDomains: ["bad.example"] });
	check("B3 exact pattern does not over-match suffixless", exact.items.length === 1, "notbad.example should survive 'bad.example' pattern");
}

section("C. keyword requirement");
{
	const items = [
		item("All about TypeScript", "https://a.example/1", "Deep dive into the language"),
		item("Cooking pasta", "https://a.example/2", "Boil water first"),
		item("TS tips", "https://a.example/3", ""),
	];
	const r = applyResultFilter(items, { requireInclude: ["typescript", "ts"] });
	// 任一命中即保留：item1(title TS 全称命中 typescript), item3(TS tips 命中 ts)，item2 不含。
	check("C1 keyword any-match", r.items.length === 2 && r.stats.droppedByKeyword === 1, JSON.stringify(r.stats));
	const r2 = applyResultFilter(items, { requireInclude: [] });
	check("C2 empty keywords = no constraint", r2.items.length === 3);
}

section("D. dedupe");
{
	const items = [
		item("Same Page", "https://a.example/p?utm_medium=e"),
		item("Same Page", "https://a.example/p"),
		item("same page!", "https://b.example/q"),
		item("same page", "https://c.example/r"),
		item("Unique", "https://d.example/s"),
	];
	const r = applyResultFilter(items, {});
	check("D1 url duplicate dropped", r.stats.droppedDuplicateUrl === 1, JSON.stringify(r.stats));
	check("D2 title duplicate dropped (b: punctuation-norm)", r.stats.droppedDuplicateTitle === 2, JSON.stringify(r.stats));
	check("D3 survivors", r.items.length === 2 && r.items[0]?.url.includes("a.example") && r.items[1]?.title === "Unique");
	const r2 = applyResultFilter(items, { dedupe: false, dedupeTitles: false });
	check("D4 dedupe off keeps all", r2.items.length === 5);
	check("D5 normalizeTitle", normalizeTitle("  Hello   WORLD! ") === "hello world");
}

section("E. budget + invalid");
{
	const items = [
		item("Bad", "not a url"),
		item("F1", "ftp://x.example/f"),
		item("K1", "https://x.example/1"),
		item("K2", "https://x.example/2"),
		item("K3", "https://x.example/3"),
	];
	const r = applyResultFilter(items, { maxResults: 2 });
	check("E1 invalid urls dropped+counted", r.stats.droppedInvalidUrl === 2 && r.stats.input === 5, JSON.stringify(r.stats));
	check("E2 over-budget truncated from tail", r.items.length === 2 && r.items[1]?.title === "K2" && r.stats.droppedOverBudget === 1);
	check("E3 order preserved", r.items.map((i) => i.title).join(",") === "K1,K2");
}

section("F. determinism");
{
	const items = [item("B", "https://x.example/b"), item("A", "https://x.example/a")];
	const r1 = applyResultFilter(items, {});
	const r2 = applyResultFilter(items, {});
	check("F1 same input same output", JSON.stringify(r1) === JSON.stringify(r2));
	check("F2 no reordering by title", r1.items[0]?.title === "B");
}

console.log(`\nTOTAL: ${passed} passed, ${failed} failed`);
if (failed > 0) console.log("FAILURES:\n" + failures.map((f) => " - " + f).join("\n"));
process.exitCode = failed > 0 ? 1 : 0;
