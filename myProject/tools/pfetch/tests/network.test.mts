/**
 * tests/network.test.mts — 阶段二 Network 验收（本地可控服务为主）。
 *
 *undici 经环境变量 PFETCH_TEST_UNDICI 指定的本地安装注入（与 officeparser 测试同惯例）；
 * 未设置则尝试普通 import("undici")，仍不可用则整文件按 missing-dep 失败呈现（不跳过伪装）。
 */

import * as http from "node:http";
import * as https from "node:https";
import * as zlib from "node:zlib";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import {
	httpRequest,
	assertUrlAllowed,
	decodeBodyText,
	sanitizeProxyForMessage,
	ConcurrencyLimiter,
	closeNetwork,
} from "../src/network.ts";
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
		const k = e instanceof PFetchError ? e.kind : `OTHER:${(e as Error)?.message?.slice(0, 60)}`;
		check(name, k === kind, `kind=${k}`);
	}
}

// ---------- undici 注入 ----------
let undiciMod: Record<string, any> | null = null;
let undiciLoadError = "";
try {
	const p = process.env.PFETCH_TEST_UNDICI;
	if (p) {
		const req = createRequire(pathToFileURL(p.endsWith("/") ? p + "x.js" : p).href);
		undiciMod = req(p) as Record<string, any>;
	} else {
		undiciMod = (await import("undici")) as Record<string, any>;
	}
} catch (e) {
	undiciLoadError = e instanceof Error ? e.message : String(e);
}
const loadUndiciImpl = undiciMod ? async () => undiciMod as Record<string, unknown> : undefined;
// proxy:false 固定直连，避免测试机环境变量干扰确定性。
const ALLOW = { allowPrivateHosts: true, loadUndiciImpl, proxy: false } as const;

// ---------- 本地服务 ----------
const counters = new Map<string, number>();
const bump = (k: string) => {
	const v = (counters.get(k) ?? 0) + 1;
	counters.set(k, v);
	return v;
};
let activeWork = 0;
let maxActiveWork = 0;
const sockets = new Set<import("node:net").Socket>();

const SJIS_KONNICHIWA = Buffer.from([0x82, 0xb1, 0x82, 0xf1, 0x82, 0xc9, 0x82, 0xbf, 0x82, 0xcd]);

const server = http.createServer((req, res) => {
	const url = new URL(req.url ?? "/", "http://x");
	const send = (code: number, body: string | Buffer, ct = "text/plain; charset=utf-8", extra: Record<string, string> = {}) => {
		res.writeHead(code, { "content-type": ct, ...extra });
		res.end(body);
	};
	switch (url.pathname) {
		case "/text": return send(200, "hello pfetch");
		case "/gzip": {
			const gz = zlib.gzipSync("gzip-body-content");
			res.writeHead(200, { "content-type": "text/plain", "content-encoding": "gzip" });
			return res.end(gz);
		}
		case "/deflate": {
			res.writeHead(200, { "content-type": "text/plain", "content-encoding": "deflate" });
			return res.end(zlib.deflateSync("deflate-body-content"));
		}
		case "/big": {
			res.writeHead(200, { "content-type": "application/octet-stream" });
			const chunk = Buffer.alloc(64 * 1024, 0x61);
			let sent = 0;
			const iv = setInterval(() => {
				if (sent >= 10 * 1024 * 1024) { clearInterval(iv); res.end(); return; }
				res.write(chunk);
				sent += chunk.length;
			}, 5);
			req.on("close", () => clearInterval(iv));
			return;
		}
		case "/bomb": {
			const gz = zlib.gzipSync(Buffer.alloc(20 * 1024 * 1024, 0x62));
			res.writeHead(200, { "content-type": "application/octet-stream", "content-encoding": "gzip" });
			return res.end(gz);
		}
		case "/redirect1": res.writeHead(302, { location: "/redirect2" }); return res.end();
		case "/redirect2": res.writeHead(302, { location: "/text" }); return res.end();
		case "/loop": res.writeHead(302, { location: "/loop" }); return res.end();
		case "/redir-file": res.writeHead(302, { location: "file:///etc/passwd" }); return res.end();
		case "/status404": return send(404, "nope");
		case "/flaky": {
			const n = bump("flaky");
			if (n <= 2) return send(503, "busy");
			return send(200, "recovered");
		}
		case "/always503": bump("always503"); return send(503, "down");
		case "/retry-after": {
			const n = bump("retry-after");
			if (n === 1) return send(429, "slow down", "text/plain", { "retry-after": "1" });
			return send(200, "after-wait");
		}
		case "/slow": {
			const t = setTimeout(() => { try { send(200, "slow-done"); } catch {} }, 2000);
			req.on("close", () => clearTimeout(t));
			return;
		}
		case "/slowbody": {
			res.writeHead(200, { "content-type": "text/plain" });
			let i = 0;
			const iv = setInterval(() => {
				if (i >= 20) { clearInterval(iv); res.end(); return; }
				res.write(`chunk-${i}\n`);
				i++;
			}, 100);
			req.on("close", () => clearInterval(iv));
			return;
		}
		case "/sjis": {
			res.writeHead(200, { "content-type": "text/plain; charset=shift_jis" });
			return res.end(SJIS_KONNICHIWA);
		}
		case "/work": {
			activeWork++;
			maxActiveWork = Math.max(maxActiveWork, activeWork);
			const ms = Number(url.searchParams.get("ms") ?? "150");
			setTimeout(() => { activeWork--; try { send(200, "worked"); } catch {} }, ms);
			return;
		}
		default: return send(404, "nf");
	}
});
server.on("connection", (s) => {
	sockets.add(s);
	s.on("close", () => sockets.delete(s));
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const port = (server.address() as { port: number }).port;
const base = `http://127.0.0.1:${port}`;

// HTTPS 本地服务（自签证书，测试专用）
const CERT = `-----BEGIN CERTIFICATE-----
MIIDJTCCAg2gAwIBAgIUdbaLF9mHOFBSnldUmmxiYHDUxZ0wDQYJKoZIhvcNAQEL
BQAwFDESMBAGA1UEAwwJbG9jYWxob3N0MB4XDTI2MTIyMzE1MjAzMVoXDTM2MTIy
MDE1MjAzMVowFDESMBAGA1UEAwwJbG9jYWxob3N0MIIBIjANBgkqhkiG9w0BAQEF
AAOCAQ8AMIIBCgKCAQEA4YW1m6WwlJrdsWi9dthgm5hFGjI329XZ2Q12HV/5xKxF
+qbCV155vpCR+qhVsX1Kh1Z01xVy6pS5k6MXetk2bXSG09e6jgQfCeJ5tsZrcYRP
aRK2V5eg6QV+LjtpAli4tyHfpx30eNjKXSdi+22SUzCKV597LCjq13XaZCLwpn3t
fdNstzkrJcwi7abG+l5wOlH+q77Hc2+aWz8VI61K/WaVHqWDZwUCLNR4C+Si4TT5
sHrQKHlEJrZgzx+i34Xr8AVDAuXr3Izb++bzwx/9AYYStfBBfbqxtzNF3Ggc0Oi8
PkOvYcgQWpVGSLvnMVRAqTNU6p43fBwtpx9pfWgqMQIDAQABo28wbTAdBgNVHQ4E
FgQUxgiyihHYbrLAU/hLo41s4Q19+ZswHwYDVR0jBBgwFoAUxgiyihHYbrLAU/hL
o41s4Q19+ZswDwYDVR0TAQH/BAUwAwEB/zAaBgNVHREEEzARgglsb2NhbGhvc3SH
BH8AAAEwDQYJKoZIhvcNAQELBQADggEBANyJ4oBAz5Gws+puYdaAUHUDAX5UJ2Qu
d3HlTct6uT3jHTzi1jaZlRn5jb8kJr20qjIyUKM63KFxFKBLRdSVqtmZqa4gXq6c
vqA8ePi8cEX26vWCvWKthnIKANgyVMrFFOEjPU97/2lMVKjWrjauREPMBy5w1WzQ
SI6ff0GCXdeFq+eOfZ3cmWEe2uat6djg4pYzWwsDE0rWyzdZe4rTg6lgk9IocFWD
2qbi/cVQBRe+DfSSovCKCLW4Hk1vInOgyfC0aBxxmVfLAv3UGw4knW2xgy7l6opD
vMlZfl2rMdK93iT4GmIenoQMmipF2kSQluiMSgoSIffBmvOKvjZazVM=
-----END CERTIFICATE-----`;
const KEY = `-----BEGIN PRIVATE KEY-----
MIIEvgIBADANBgkqhkiG9w0BAQEFAASCBKgwggSkAgEAAoIBAQDhhbWbpbCUmt2x
aL122GCbmEUaMjfb1dnZDXYdX/nErEX6psJXXnm+kJH6qFWxfUqHVnTXFXLqlLmT
oxd62TZtdIbT17qOBB8J4nm2xmtxhE9pErZXl6DpBX4uO2kCWLi3Id+nHfR42Mpd
J2L7bZJTMIpXn3ssKOrXddpkIvCmfe1902y3OSslzCLtpsb6XnA6Uf6rvsdzb5pb
PxUjrUr9ZpUepYNnBQIs1HgL5KLhNPmwetAoeUQmtmDPH6LfhevwBUMC5evcjNv7
5vPDH/0BhhK18EF9urG3M0XcaBzQ6Lw+Q69hyBBalUZIu+cxVECpM1Tqnjd8HC2n
H2l9aCoxAgMBAAECggEADFqMtjf/UkShfERmjIoR0LQopOS3Vp2CT3eDTtyhC/r7
4l0cLDkKpju5I2fxOcXJPVypDdco8lyvRb0bXilj598IO7aHi5wCL0JutGpuHEvJ
JdJWlrnBoMIiRVoPyIcfpzh9zePALpaBj1THAUrhRxlTmrUrxCGBq8fS7MVVNWl6
MO6n2WHGKavlksil+B4HNJJ+U8BipnMZYh31UAT8kvhsac1uJHNldZ6BzZ37bdtL
ROHEbjFX2aMK+3vblVcdgB/kVA2P24Dd8c1jmyF7GT6y12rB9F6d6o70i/mE91Ck
kgdtmAMZhSzEMW2c65TeRFPqPpYnLuLmbCeVMMwOuQKBgQD3h8n0N1t+gNA5b8sd
30NvjmK/3iWq1i1CBHOTGo5epmRhfUleN9wuuMYJW9lMjm+kQGvPkN/mWBf+bGRT
8iECxqYr0BVLoGQVAKhK0AtA8fRLpPuEWAQeunZvZ9qj1ywRKB4OIR0HFLnQNEUZ
YMningIjVGMogpkR4hrtL7neGwKBgQDpPSSntBdTHqIdyLeGQJ1C8kRTCZbxoGol
w/HpuIUjZMV9fZLqJhCWVxtzq6NvuIx9yUOI8C5mS1iZiprbmzI4p31LHZKX4x0f
Nugh/tc/7lqUACfXTwghqhl1+pvz2mOKPILt4Ov1//Qt5rKJRcmzYwg4rpcQU6Qa
RKkdJl8towKBgQDl97MKAFAxpE1Pv2wu0ZkeUGOwLBxErn0Xo3kYxwhUKTSDWlnK
fg1DHwll8n5c4MwaBnvjOI67u0Z3ao5/ayl+Ib6KX+UZAOdal+TCtKxv5xp3GM1P
9FHHlqan9A2uQB9BxUq/B8anKHtFUvqLjF+j+fa0ihchsMuzUKSBjeCZ1wKBgQDW
rsvlfTOW83RfG9gpP6JA88QF9qa0Q2ZQ2pn5+ji6ClBpoMMwuNa9uvHut0aZV/Ig
+bcq/YCH8cRcl6LQjnpcgXYnRNIg8hBlIeHrIKm6E8fVwIrreLhQXERRPtp7S0Ii
BG6zTDuE1BJKibU9+zmb34S6v6EWixZag2ZyCVbEJwKBgAGH6DBqWHRnwiOvD3rS
uXREZxMiE1hdd9vKv9S0HrRR4EpezvrpklhKxfMws/jOErqK4Z9qPEyDZPsfjlUR
g9iQKEO7lPQou3B49PAPLDjyvt5aq1GokM1r8Y9u7t6lzOeCLi37st+1YVQF7RKj
kd0UMmNyGHAQE7mYdMGoT+vK
-----END PRIVATE KEY-----`;
const tlsServer = https.createServer({ cert: CERT, key: KEY }, (_req, res) => {
	res.writeHead(200, { "content-type": "text/plain" });
	res.end("tls-secure-ok");
});
await new Promise<void>((r) => tlsServer.listen(0, "127.0.0.1", r));
const tlsPort = (tlsServer.address() as { port: number }).port;

section("0. dependency availability");
check("undici loadable (injected)", undiciMod !== null, undiciLoadError.slice(0, 120));
if (!undiciMod) {
	console.log(`TOTAL: 0 passed, 1 failed (undici unavailable: ${undiciLoadError.slice(0, 120)})`);
	process.exit(1);
}

section("A. basic fetch / encoding / compression");
{
	const r = await httpRequest(`${base}/text`, { ...ALLOW });
	check("A1 GET 200 body", r.status === 200 && r.body.toString() === "hello pfetch");
	check("A2 headers lowercased", r.headers["content-type"]?.includes("text/plain") === true);
	check("A3 attempts=1 no redirect", r.attempts === 1 && r.redirects.length === 0 && r.finalUrl === `${base}/text`);

	const gz = await httpRequest(`${base}/gzip`, { ...ALLOW });
	check("A4 gzip decompressed", gz.body.toString() === "gzip-body-content");
	const df = await httpRequest(`${base}/deflate`, { ...ALLOW });
	check("A5 deflate decompressed", df.body.toString() === "deflate-body-content");

	const sjis = await httpRequest(`${base}/sjis`, { ...ALLOW });
	check("A6 shift_jis decoded via header", decodeBodyText(sjis.body, sjis.headers["content-type"]) === "こんにちは");
	check("A7 decodeBodyText fallback on bad label", decodeBodyText(Buffer.from("abc"), "text/plain; charset=x-bogus-label") === "abc");

	const head = await httpRequest(`${base}/text`, { ...ALLOW, method: "HEAD" });
	check("A8 HEAD empty body", head.status === 200 && head.body.length === 0);
	await expectKind("A9 POST rejected", () => httpRequest(`${base}/text`, { ...ALLOW, method: "POST" }), "invalid-params");
}

section("B. redirects");
{
	const r = await httpRequest(`${base}/redirect1`, { ...ALLOW });
	check("B1 chain followed", r.status === 200 && r.body.toString() === "hello pfetch");
	check("B2 redirects recorded", r.redirects.length === 2 && r.finalUrl === `${base}/text`, JSON.stringify(r.redirects));
	await expectKind("B3 loop hits limit", () => httpRequest(`${base}/loop`, { ...ALLOW, maxRedirects: 3, retries: 0 }), "redirect-limit");
	await expectKind("B4 redirect to file: blocked", () => httpRequest(`${base}/redir-file`, { ...ALLOW, retries: 0 }), "blocked-url");
}

section("C. status handling and selective retry");
{
	const r404 = await httpRequest(`${base}/status404`, { ...ALLOW });
	check("C1 404 returned not thrown", r404.status === 404 && r404.attempts === 1);

	counters.set("flaky", 0);
	const fl = await httpRequest(`${base}/flaky`, { ...ALLOW, retries: 2 });
	check("C2 503x2 then 200 recovered", fl.status === 200 && fl.body.toString() === "recovered" && fl.attempts === 3, `attempts=${fl.attempts}`);

	counters.set("always503", 0);
	const a5 = await httpRequest(`${base}/always503`, { ...ALLOW, retries: 1 });
	check("C3 persistent 503 exhausts retries returns status", a5.status === 503 && a5.attempts === 2 && (counters.get("always503") ?? 0) === 2);

	counters.set("retry-after", 0);
	const t0 = Date.now();
	const ra = await httpRequest(`${base}/retry-after`, { ...ALLOW, retries: 1 });
	const elapsed = Date.now() - t0;
	check("C4 429 Retry-After honored (~1s)", ra.status === 200 && elapsed >= 900, `elapsed=${elapsed}ms`);
}

section("D. timeout and abort");
{
	const t0 = Date.now();
	await expectKind("D1 slow endpoint times out", () => httpRequest(`${base}/slow`, { ...ALLOW, timeoutMs: 300, retries: 0 }), "timeout");
	check("D2 timeout prompt", Date.now() - t0 < 1500);

	const ac = new AbortController();
	const p = httpRequest(`${base}/slowbody`, { ...ALLOW, signal: ac.signal, retries: 0 });
	setTimeout(() => ac.abort(), 250);
	await expectKind("D3 caller abort mid-body", () => p, "aborted");

	const pre = new AbortController();
	pre.abort();
	await expectKind("D4 pre-aborted signal", () => httpRequest(`${base}/text`, { ...ALLOW, signal: pre.signal }), "aborted");
}

section("E. size caps (streaming)");
{
	const big = await httpRequest(`${base}/big`, { ...ALLOW, maxBytes: 1024 * 1024 });
	check("E1 10MB capped at 1MB truncated", big.truncated === true && big.body.length === 1024 * 1024);

	const bomb = await httpRequest(`${base}/bomb`, { ...ALLOW, maxBytes: 1024 * 1024 });
	check("E2 gzip bomb capped on decompressed stream", bomb.truncated === true && bomb.body.length === 1024 * 1024);
}

section("F. SSRF / URL policy");
{
	await expectKind("F1 loopback blocked by default", () => httpRequest(`${base}/text`, { loadUndiciImpl, retries: 0 }), "blocked-url");
	await expectKind("F2 file: protocol blocked", () => httpRequest("file:///etc/passwd", { loadUndiciImpl }), "blocked-url");
	await expectKind("F3 gopher blocked", () => httpRequest("gopher://example.com/", { loadUndiciImpl }), "blocked-url");
	await expectKind("F4 invalid URL", () => httpRequest("::not a url::", { loadUndiciImpl }), "invalid-url");
	await expectKind("F5 private IP literal blocked", () => assertUrlAllowed("http://10.0.0.5/", false), "blocked-url");
	await expectKind("F6 192.168 blocked", () => assertUrlAllowed("http://192.168.1.1/", false), "blocked-url");
	await expectKind("F7 ::1 blocked", () => assertUrlAllowed("http://[::1]/", false), "blocked-url");
	await expectKind("F8 v4-mapped loopback blocked", () => assertUrlAllowed("http://[::ffff:127.0.0.1]/", false), "blocked-url");
	await expectKind("F9 localhost blocked (resolves loopback)", () => assertUrlAllowed("http://localhost/", false), "blocked-url");
	const pub = await assertUrlAllowed("http://8.8.8.8/", false);
	check("F10 public IP literal allowed", pub.hostname === "8.8.8.8");
	await expectKind("F11 nonexistent host -> dns kind", () => httpRequest("http://nonexistent-host-xyz.invalid/", { loadUndiciImpl, retries: 0, timeoutMs: 8000 }), "dns");
}

section("G. concurrency limiter");
{
	maxActiveWork = 0;
	const limiter = new ConcurrencyLimiter(2);
	const results = await Promise.all(
		Array.from({ length: 10 }, () => httpRequest(`${base}/work?ms=150`, { ...ALLOW, limiter })),
	);
	check("G1 all concurrent complete", results.every((r) => r.status === 200));
	check("G2 server-observed max concurrent <= 2", maxActiveWork <= 2, `max=${maxActiveWork}`);
}

section("H. HTTPS (local TLS, test dispatcher)");
{
	check("H0 undici Agent available", typeof undiciMod!.Agent === "function");
	const insecureAgent = new undiciMod!.Agent({ connect: { rejectUnauthorized: false } });
	const ok = await httpRequest(`https://127.0.0.1:${tlsPort}/`, { ...ALLOW, dispatcherOverride: insecureAgent });
	check("H1 https via test dispatcher", ok.status === 200 && ok.body.toString() === "tls-secure-ok");
	await insecureAgent.close().catch(() => {});
	await expectKind("H2 self-signed rejected by default", () => httpRequest(`https://127.0.0.1:${tlsPort}/`, { ...ALLOW, retries: 0 }), "connect");
}

section("I. proxy credential redaction (unit)");
{
	check("I1 userinfo stripped", sanitizeProxyForMessage("http://user:secret@proxy.local:8080") === "http://proxy.local:8080");
	check("I2 no-auth unchanged", sanitizeProxyForMessage("socks5://proxy.local:1080") === "socks5://proxy.local:1080");
	check("I3 invalid redacted placeholder", sanitizeProxyForMessage("not a url at all :::") === "(invalid-proxy-url)");
}

section("J. resource release");
{
	await closeNetwork();
	// 给连接回收留出时间后断言 socket 已释放
	const deadline = Date.now() + 3000;
	while (sockets.size > 0 && Date.now() < deadline) {
		await new Promise((r) => setTimeout(r, 100));
	}
	check("J1 sockets released after closeNetwork", sockets.size === 0, `remaining=${sockets.size}`);
	const again = await httpRequest(`${base}/text`, { ...ALLOW });
	check("J2 fresh dispatcher works after close", again.status === 200);
	await closeNetwork();
}

server.close();
tlsServer.close();
console.log(`\nTOTAL: ${passed} passed, ${failed} failed`);
if (failed > 0) console.log("FAILURES:\n" + failures.map((f) => " - " + f).join("\n"));
process.exitCode = failed > 0 ? 1 : 0;
