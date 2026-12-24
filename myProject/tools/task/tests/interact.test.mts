/**
 * tests/interact.test.mts — ask/approval 验收（§9.7/9.19/§5.7/§5.19）：
 * 单选/多选/文本、取消、超时、Agent 无法伪造回答、审批绑定操作+参数指纹、
 * Agent 不能自批、单次消费、过期拒绝。宿主可信通道直接以内部函数测试
 * （bin.ts 故意不导出——隔离验收见 isolation.test.mts）。
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createTaskTools } from "../bin.ts";
import { TaskStore } from "../src/store.ts";
import { submitUserAnswer, decideApproval } from "../src/interact.ts";
import { TaskError } from "../abc.ts";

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
async function kindOf(fn: () => Promise<unknown>): Promise<string> {
	try {
		await fn();
		return "OK";
	} catch (e) {
		return e instanceof TaskError ? e.kind : `OTHER:${(e as Error)?.message?.slice(0, 60)}`;
	}
}
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const base = fs.mkdtempSync(path.join(os.tmpdir(), "task-interact-"));
const ws = path.join(base, "ws");
fs.mkdirSync(ws, { recursive: true });
const store = new TaskStore({ dataDir: path.join(base, "data"), workspaceRoot: ws });
const T = createTaskTools({ store });

const QS = [
	{ id: "env", text: "选择环境？", kind: "single" as const, options: [{ id: "dev", label: "开发" }, { id: "prod", label: "生产" }] },
	{ id: "mods", text: "选模块？", kind: "multi" as const, options: [{ id: "a", label: "A" }, { id: "b", label: "B" }, { id: "c", label: "C" }], defaultValue: ["a"] },
	{ id: "note", text: "备注？", kind: "text" as const, required: false },
];

section("A. ask create + validation");
let askId = "";
{
	const r = await T.ask.execute("x", { action: "create", questions: QS, timeoutMs: 60000 });
	askId = r.details.askId;
	check("A1 create 3 questions pending", typeof askId === "string" && r.details.status === "pending" && r.details.questions.length === 3);
	check("A2 note discloses trusted channel", r.details.note.includes("可信通道") && r.details.note.includes("Agent"));
	check("A3 empty questions rejected", (await kindOf(() => T.ask.execute("x", { action: "create", questions: [] }))) === "invalid-params");
	check("A4 bad kind rejected", (await kindOf(() => T.ask.execute("x", { action: "create", questions: [{ text: "x", kind: "checkbox" }] }))) === "invalid-params");
	check("A5 choice without options rejected", (await kindOf(() => T.ask.execute("x", { action: "create", questions: [{ text: "x", kind: "single" }] }))) === "invalid-params");
	check("A6 duplicate ids rejected", (await kindOf(() => T.ask.execute("x", { action: "create", questions: [{ id: "q", text: "a", kind: "text" }, { id: "q", text: "b", kind: "text" }] }))) === "invalid-params");
	check("A7 >20 questions rejected", (await kindOf(() => T.ask.execute("x", { action: "create", questions: Array.from({ length: 21 }, (_, i) => ({ id: `q${i}`, text: "x", kind: "text" })) }))) === "invalid-params");
	check("A8 empty text rejected", (await kindOf(() => T.ask.execute("x", { action: "create", questions: [{ text: "  ", kind: "text" }] }))) === "invalid-params");
}

section("B. Agent-face anti-forgery（接口层拒绝可信通道字段）");
{
	check("B1 answers field rejected", (await kindOf(() => T.ask.execute("x", { action: "wait", askId, answers: [{ questionId: "env", values: ["dev"] }] }))) === "permission");
	check("B2 approval decision field rejected", (await kindOf(() => T.approval.execute("x", { action: "create", operation: "deploy", params: { a: 1 }, decision: "approved" }))) === "permission");
	check("B3 approved/decidedBy rejected", (await kindOf(() => T.approval.execute("x", { action: "consume", approvalId: "x", params: {}, approved: true, decidedBy: "agent" }))) === "permission");
	check("B4 answeredBy rejected", (await kindOf(() => T.ask.execute("x", { action: "get", askId, answeredBy: "agent" }))) === "permission");
}

section("C. answer flow（宿主可信通道）");
{
	// 必答缺失
	const e1 = await kindOf(() => Promise.resolve(submitUserAnswer(store, { askId, answers: [{ questionId: "mods", values: ["b"] }] })));
	check("C1 required answer missing rejected", e1 === "invalid-params", e1);
	// 非法选项
	const e2 = await kindOf(() => Promise.resolve(submitUserAnswer(store, { askId, answers: [{ questionId: "env", values: ["staging"] }, { questionId: "mods", values: ["b"] }] })));
	check("C2 value not in options rejected", e2 === "invalid-params", e2);
	// 单选多值
	const e3 = await kindOf(() => Promise.resolve(submitUserAnswer(store, { askId, answers: [{ questionId: "env", values: ["dev", "prod"] }, { questionId: "mods", values: ["b"] }] })));
	check("C3 single-choice with 2 values rejected", e3 === "invalid-params", e3);
	// 合法回答（multi 缺省补 defaultValue）
	const sub = submitUserAnswer(store, { askId, answers: [{ questionId: "env", values: ["prod"] }, { questionId: "mods", values: ["b", "c"] }, { questionId: "note", values: ["ok"] }] });
	check("C4 valid submit -> answered", sub.status === "answered", JSON.stringify(sub));
	// multi 默认值：另一 ask 只答 required，mods 取默认 [a]
	const r2 = await T.ask.execute("x", { action: "create", questions: QS });
	const sub2 = submitUserAnswer(store, { askId: r2.details.askId, answers: [{ questionId: "env", values: ["dev"] }, { questionId: "note", values: [] }] });
	check("C5 multi defaultValue applied", sub2.status === "answered", JSON.stringify(sub2));
	const got2 = await T.ask.execute("x", { action: "get", askId: r2.details.askId });
	const modsAns = (got2.details.ask.answers as Array<{ questionId: string; values: string[] }>).find((a) => a.questionId === "mods");
	check("C6 default values recorded", JSON.stringify(modsAns?.values) === '["a"]', JSON.stringify(modsAns));
	// 已回答再提交
	const e4 = kindOf(() => Promise.resolve(submitUserAnswer(store, { askId, answers: [{ questionId: "env", values: ["dev"] }, { questionId: "mods", values: ["a"] }] })));
	check("C7 re-answer rejected (claim-once)", (await e4) === "already-decided");
	// Agent wait 拿到回答
	const w = await T.ask.execute("x", { action: "wait", askId, timeoutMs: 1000 });
	check("C8 wait returns answers", w.details.status === "answered" && Array.isArray(w.details.answers) && w.details.answers.length === 3, JSON.stringify(w.details.status));
	const env = w.details.answers.find((a: { questionId: string }) => a.questionId === "env");
	check("C9 answers carry chosen values", env?.values?.[0] === "prod");
}

section("D. expiry/cancel");
{
	const r = await T.ask.execute("x", { action: "create", questions: [{ text: "在吗？", kind: "text" }], timeoutMs: 1000 });
	await sleep(1100);
	const g = await T.ask.execute("x", { action: "get", askId: r.details.askId });
	check("D1 expired ask surfaces timed_out on get", g.details.ask.status === "timed_out", g.details.ask.status);
	const e = await kindOf(() => Promise.resolve(submitUserAnswer(store, { askId: r.details.askId, answers: [{ questionId: "q1", values: ["x"] }] })));
	check("D2 submit on ended ask rejected", e === "already-decided", e);
	const r3 = await T.ask.execute("x", { action: "create", questions: [{ text: "直接过期", kind: "text" }], timeoutMs: 1000 });
	await sleep(1100);
	const e7 = await kindOf(() => Promise.resolve(submitUserAnswer(store, { askId: r3.details.askId, answers: [{ questionId: "q1", values: ["x"] }] })));
	check("D2b submit on silently-expired -> expired", e7 === "expired", e7);
	const w = await T.ask.execute("x", { action: "wait", askId: r.details.askId, timeoutMs: 300 });
	check("D3 wait returns timed_out (not hang)", w.details.status === "timed_out");
	const r2 = await T.ask.execute("x", { action: "create", questions: [{ text: "取消我", kind: "text" }] });
	await T.ask.execute("x", { action: "cancel", askId: r2.details.askId, reason: "不再需要" });
	const w2 = await T.ask.execute("x", { action: "wait", askId: r2.details.askId, timeoutMs: 300 });
	check("D4 cancelled ask wait -> cancelled", w2.details.status === "cancelled");
	check("D5 cancel non-pending rejected", (await kindOf(() => T.ask.execute("x", { action: "cancel", askId: r2.details.askId }))) === "conflict");
	check("D6 wait unknown ask -> not-found", (await kindOf(() => T.ask.execute("x", { action: "wait", askId: "ask-nope", timeoutMs: 200 }))) === "not-found");
}

section("E. approval: create/decide/consume/revoke/expire");
{
	const p = { action: "deploy", env: "prod" };
	const a1 = await T.approval.execute("x", { action: "create", operation: "deploy", params: p, ttlMs: 60000 });
	const apId = a1.details.approvalId;
	check("E1 create binds fingerprint", typeof apId === "string" && a1.details.paramsFingerprint.length > 0 && a1.details.status === "pending");
	const w0 = await T.approval.execute("x", { action: "wait", approvalId: apId, timeoutMs: 200 });
	check("E2 wait window exhausted -> still pending（不虚构批准）", w0.details.status === "pending");
	const d1 = decideApproval(store, { approvalId: apId, decision: "approved", decidedBy: "user-1", reason: "同意" });
	check("E3 host decide -> approved + decidedBy", d1.status === "approved");
	const e1 = kindOf(() => Promise.resolve(decideApproval(store, { approvalId: apId, decision: "rejected", decidedBy: "user-2" })));
	check("E4 second decide -> already-decided (claim-once)", (await e1) === "already-decided");
	const c1 = await T.approval.execute("x", { action: "consume", approvalId: apId, params: p });
	check("E5 consume matching params ok", c1.details.status === "consumed");
	check("E6 second consume -> already-decided (单次授权)", (await kindOf(() => T.approval.execute("x", { action: "consume", approvalId: apId, params: p }))) === "already-decided");
	// 指纹不匹配
	const a2 = await T.approval.execute("x", { action: "create", operation: "deploy", params: p, ttlMs: 60000 });
	await decideApproval(store, { approvalId: a2.details.approvalId, decision: "approved", decidedBy: "user-1" });
	check("E7 params changed after approval -> fingerprint-mismatch", (await kindOf(() => T.approval.execute("x", { action: "consume", approvalId: a2.details.approvalId, params: { action: "deploy", env: "dev" } }))) === "fingerprint-mismatch");
	// 拒绝路径
	const a3 = await T.approval.execute("x", { action: "create", operation: "rm", params: { path: "/" }, ttlMs: 60000 });
	await decideApproval(store, { approvalId: a3.details.approvalId, decision: "rejected", decidedBy: "user-1", reason: "危险" });
	check("E8 rejected approval not consumable", (await kindOf(() => T.approval.execute("x", { action: "consume", approvalId: a3.details.approvalId, params: { path: "/" } }))) === "blocked");
	// 撤销
	const a4 = await T.approval.execute("x", { action: "create", operation: "deploy", params: p, ttlMs: 60000 });
	await T.approval.execute("x", { action: "revoke", approvalId: a4.details.approvalId, reason: "计划变更" });
	const g4 = await T.approval.execute("x", { action: "get", approvalId: a4.details.approvalId });
	check("E9 revoke -> revoked", g4.details.approval.status === "revoked");
	check("E10 consume revoked -> blocked", (await kindOf(() => T.approval.execute("x", { action: "consume", approvalId: a4.details.approvalId, params: p }))) === "blocked");
	const e5 = kindOf(() => Promise.resolve(decideApproval(store, { approvalId: a4.details.approvalId, decision: "approved", decidedBy: "user-1" })));
	check("E11 decide after revoke rejected", ["conflict", "already-decided"].includes(await e5), await e5);
	// 过期
	const a5 = await T.approval.execute("x", { action: "create", operation: "deploy", params: p, ttlMs: 1000 });
	await sleep(1100);
	const e6 = kindOf(() => Promise.resolve(decideApproval(store, { approvalId: a5.details.approvalId, decision: "approved", decidedBy: "user-1" })));
	check("E12 decide on expired rejected", ["expired", "conflict"].includes(await e6), await e6);
	check("E13 consume expired -> blocked（已过期不可消费）", (await kindOf(() => T.approval.execute("x", { action: "consume", approvalId: a5.details.approvalId, params: p }))) === "blocked");
	check("E14 create without params rejected", (await kindOf(() => T.approval.execute("x", { action: "create", operation: "x" }))) === "invalid-params");
	const a7 = await T.approval.execute("x", { action: "create", operation: "y", params: { z: 1 }, ttlMs: 60000 });
	check("E15 consume unapproved pending -> blocked", (await kindOf(() => T.approval.execute("x", { action: "consume", approvalId: a7.details.approvalId, params: { z: 1 } }))) === "blocked");
	// 审批通过后 Agent wait 立即返回 approved
	const a6 = await T.approval.execute("x", { action: "create", operation: "deploy", params: p, ttlMs: 60000 });
	await decideApproval(store, { approvalId: a6.details.approvalId, decision: "approved", decidedBy: "user-1" });
	const w6 = await T.approval.execute("x", { action: "wait", approvalId: a6.details.approvalId, timeoutMs: 500 });
	check("E16 wait returns approved", w6.details.status === "approved");
}

await store.close();
console.log(`\nTOTAL: ${passed} passed, ${failed} failed`);
if (failed > 0) console.log("FAILURES:\n" + failures.map((f) => " - " + f).join("\n"));
process.exitCode = failed > 0 ? 1 : 0;
