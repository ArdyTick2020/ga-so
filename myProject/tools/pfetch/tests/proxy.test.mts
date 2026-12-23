/**
 * tests/proxy.test.mts — 阶段三 Proxy 验收（本地可控代理）。
 *
 * 实现：最小 HTTP CONNECT 代理 + 最小 SOCKS5 代理（均无凭据转发到目标）；
 * 验证：显式 proxy 选项选路、HTTPS 经 CONNECT 隧道、环境变量
 * HTTPS_PROXY/HTTP_PROXY 选路、凭据错误信息不泄漏、无效代理协议被拒。
 * 真实代理服务器不可用（沙箱出网受限），故本阶段只做本地确定性验证，
 * 环境变量的真实远端代理行为标注为"未验证"（见 RESEARCH.md）。
 */

import * as http from "node:http";
import * as https from "node:https";
import * as net from "node:net";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { httpRequest, closeNetwork } from "../src/network.ts";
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
		const k = e instanceof PFetchError ? e.kind : `OTHER:${(e as Error)?.message?.slice(0, 120)}`;
		check(name, k === kind, `kind=${k} msg=${e instanceof Error ? e.message.slice(0, 100) : ""}`);
	}
}

let undiciMod: Record<string, any> | null = null;
let undiciLoadError = "";
try {
	const p = process.env.PFETCH_TEST_UNDICI;
	if (p) {
		const base = pathToFileURL(p.endsWith("/") ? p + "x" : p).href;
		undiciMod = createRequire(base)(p) as Record<string, any>;
	} else {
		undiciMod = (await import("undici")) as Record<string, any>;
	}
} catch (e) {
	undiciLoadError = e instanceof Error ? e.message : String(e);
}
const loadUndiciImpl = undiciMod ? async () => undiciMod as Record<string, unknown> : undefined;
// proxy 三态语义：false=直连 / 字符串=显式代理 / undefined=环境变量。
const ALLOW = { allowPrivateHosts: true, loadUndiciImpl, retries: 0, proxy: false } as const;

section("0. dependency availability");
check("undici loadable (injected)", undiciMod !== null, undiciLoadError.slice(0, 120));
if (!undiciMod) {
	console.log(`TOTAL: 0 passed, 1 failed (undici unavailable: ${undiciLoadError.slice(0, 120)})`);
	process.exit(1);
}
check("0b ProxyAgent exported", typeof undiciMod!.ProxyAgent === "function");

// ---------- 目标服务器 ----------
const appServer = http.createServer((_req, res) => {
	res.writeHead(200, { "content-type": "text/plain" });
	res.end("origin-ok");
});
await new Promise<void>((r) => appServer.listen(0, "127.0.0.1", r));
const appPort = (appServer.address() as { port: number }).port;
const target = `http://127.0.0.1:${appPort}/via-proxy`;

// HTTPS 目标（自签证书，仅测试；经 CONNECT 隧道验证）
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
const tlsApp = https.createServer({ cert: CERT, key: KEY }, (_req, res) => {
	res.writeHead(200, { "content-type": "text/plain" });
	res.end("tls-via-proxy");
});
await new Promise<void>((r) => tlsApp.listen(0, "127.0.0.1", r));
const tlsPort = (tlsApp.address() as { port: number }).port;

// ---------- 最小 CONNECT 代理（支持明文转发 + 隧道计数） ----------
let connectCount = 0;
let plainCount = 0;
const connectProxy = http.createServer();
connectProxy.on("connect", (req, clientSocket, head) => {
	connectCount++;
	const [host, portStr] = (req.url ?? "").split(":");
	const upstream = net.connect(Number(portStr), host, () => {
		clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
		if (head && head.length) upstream.write(head);
		upstream.pipe(clientSocket);
		clientSocket.pipe(upstream);
	});
	upstream.on("error", () => clientSocket.destroy());
	clientSocket.on("error", () => upstream.destroy());
});
connectProxy.on("request", (req, res) => {
	// 明文代理请求：req.url 为绝对 URL
	plainCount++;
	let u: URL;
	try { u = new URL(req.url ?? ""); } catch { res.writeHead(400); res.end(); return; }
	const upstream = http.request(
		{ hostname: u.hostname, port: u.port, path: u.pathname + u.search, method: req.method, headers: req.headers },
		(up) => {
			res.writeHead(up.statusCode ?? 502, up.headers);
			up.pipe(res);
		},
	);
	upstream.on("error", () => { res.writeHead(502); res.end("proxy-upstream-error"); });
	req.pipe(upstream);
});
await new Promise<void>((r) => connectProxy.listen(0, "127.0.0.1", r));
const proxyPort = (connectProxy.address() as { port: number }).port;
const httpProxy = `http://127.0.0.1:${proxyPort}`;

// ---------- 最小 SOCKS5 代理（仅无认证 + CONNECT 到 IPv4） ----------
let socksCount = 0;
const socks5 = net.createServer((socket) => {
	let stage = 0;
	const buf: Buffer[] = [];
	socket.on("data", (chunk) => {
		buf.push(chunk);
		const data = Buffer.concat(buf);
		if (stage === 0) {
			// greeting: [VER, NMETHODS, METHODS...]
			if (data.length < 2) return;
			socket.write(Buffer.from([5, 0])); // no-auth
			buf.length = 0;
			stage = 1;
			return;
		}
		if (stage === 1) {
			// request: [VER, CMD, RSV, ATYP, ADDR..., PORT]
			if (data.length < 10) return;
			const atyp = data[3];
			let host: string;
			let off = 4;
			if (atyp === 1) {
				host = `${data[4]}.${data[5]}.${data[6]}.${data[7]}`;
				off = 8;
			} else if (atyp === 3) {
				const len = data[4];
				host = data.subarray(5, 5 + len).toString();
				off = 5 + len;
			} else {
				socket.write(Buffer.from([5, 8, 0, 1, 0, 0, 0, 0, 0, 0]));
				socket.end();
				return;
			}
			const port = data.readUInt16BE(off);
			socksCount++;
			const upstream = net.connect(port, host, () => {
				socket.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 0]));
				const rest = data.subarray(off + 2);
				if (rest.length) upstream.write(rest);
				upstream.pipe(socket);
				socket.pipe(upstream);
			});
			upstream.on("error", () => socket.destroy());
			socket.on("error", () => upstream.destroy());
			stage = 2;
		}
	});
});
await new Promise<void>((r) => socks5.listen(0, "127.0.0.1", r));
const socksPort = (socks5.address() as { port: number }).port;

section("A. explicit HTTP proxy (plaintext forward)");
{
	const r = await httpRequest(target, { ...ALLOW, proxy: httpProxy });
	check("A1 via explicit proxy 200", r.status === 200 && r.body.toString() === "origin-ok");
	check("A2 proxy saw plaintext request", plainCount >= 1, `plainCount=${plainCount}`);
}

section("B. env proxy selection (HTTP_PROXY)");
{
	process.env.HTTP_PROXY = httpProxy;
	process.env.HTTPS_PROXY = "";
	process.env.NO_PROXY = "127.0.0.1,localhost";
	const before = plainCount;
	// NO_PROXY 命中本机目标时应直连、不经代理——这是 env 选路的期望语义。
	const rDirect = await httpRequest(target, { ...ALLOW, proxy: undefined });
	check("B1 NO_PROXY host bypasses proxy", rDirect.status === 200 && plainCount === before, `plainCount=${plainCount} before=${before}`);
	delete process.env.NO_PROXY;
	await closeNetwork();
	const r = await httpRequest(target, { ...ALLOW, proxy: undefined });
	check("B2 via env proxy 200", r.status === 200 && r.body.toString() === "origin-ok");
	check("B3 env proxy used", plainCount > before);
	delete process.env.HTTP_PROXY;
	await closeNetwork();
	const r2 = await httpRequest(target, { ...ALLOW, proxy: false });
	check("B4 explicit direct works", r2.status === 200 && plainCount === before + 1);
}

section("C. SOCKS5 proxy");
{
	connectCount = 0;
	const r = await httpRequest(target, { ...ALLOW, proxy: `socks5://127.0.0.1:${socksPort}` });
	check("C1 via SOCKS5 200", r.status === 200 && r.body.toString() === "origin-ok");
	check("C2 SOCKS5 server saw CONNECT", socksCount >= 1, `socksCount=${socksCount}`);
}

section("H. HTTPS via CONNECT tunnel");
{
	const before = connectCount;
	// 产品路径 ProxyAgent(url) 与此处同一类，区别仅构造参数（测试需放行自签证书）。
	const agent = new undiciMod!.ProxyAgent({
		uri: httpProxy,
		requestTls: { rejectUnauthorized: false },
	});
	const r = await httpRequest(`https://127.0.0.1:${tlsPort}/secure`, { ...ALLOW, dispatcherOverride: agent });
	check("H1 https via CONNECT 200", r.status === 200 && r.body.toString() === "tls-via-proxy");
	check("H2 CONNECT tunnel used", connectCount > before, `connectCount=${connectCount} before=${before}`);
	await agent.close().catch(() => {});
}

section("D. credential hygiene in errors");
{
	const secret = "s3cr3t-pw";
	try {
		await httpRequest(target, { ...ALLOW, proxy: `http://user:${secret}@127.0.0.1:1`, timeoutMs: 3000 });
		check("D1 unreachable proxy throws", false, "did not throw");
	} catch (e) {
		const msg = e instanceof Error ? e.message : String(e);
		check("D1 unreachable proxy throws", e instanceof PFetchError);
		check("D2 password not in error message", !msg.includes(secret), msg.slice(0, 160));
		check("D3 username not in error message", !msg.includes("user:"), msg.slice(0, 160));
	}
	await closeNetwork();
}

section("E. invalid proxy specs rejected");
{
	await expectKind("E1 bad protocol scheme", () => httpRequest(target, { ...ALLOW, proxy: "ftp://127.0.0.1:21" }), "proxy");
	await expectKind("E2 garbage proxy string", () => httpRequest(target, { ...ALLOW, proxy: "not a url" }), "proxy");
}

section("cleanup");
await closeNetwork();
appServer.close();
tlsApp.close();
connectProxy.close();
socks5.close();
console.log(`\nTOTAL: ${passed} passed, ${failed} failed`);
if (failed > 0) console.log("FAILURES:\n" + failures.map((f) => " - " + f).join("\n"));
process.exitCode = failed > 0 ? 1 : 0;
