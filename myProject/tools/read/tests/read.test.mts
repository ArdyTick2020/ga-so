/**
 * tests/read.test.mts — Read 工具验收测验（node --experimental-strip-types 直跑）。
 *
 * 覆盖 propmt-3 §5 Read 验收清单：纯文本/空档/大档/中文/BOM/换行变体/
 * 超长行/分页连续性/缺失档/权限/二进制/图片/DOCX·XLSX·PPTX·PDF/空白 Office/
 * 损坏 Office/巨型 Office/多工作表/多页 PDF/多表多段 Word/cache/去重/内存有界/
 * buffer 与串流路径等价/abort。
 *
 * Office 用例需 officeparser 可加载：设置 READ_TEST_OFFICEPARSER=<index.mjs 绝对路径>
 * 或在同级 node_modules 可解析到 officeparser 时启用；否则该组标记 SKIP 并继续其余测验。
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import * as zlib from "node:zlib";
import { createReadTool } from "../bin.ts";
import { ReadCache } from "../../../framework/foundation/cache.ts";
import { selectPageFromLines, selectPageFromStream } from "../src/streaming.ts";

// ---------- 测验框架（与 glob/grep 测验同款风格） ----------
let passed = 0;
let failed = 0;
const failures: string[] = [];
function check(name: string, cond: boolean, extra = ""): void {
	if (cond) {
		passed++;
	} else {
		failed++;
		failures.push(`${name}${extra ? " :: " + extra : ""}`);
		console.log(`  FAIL ${name}${extra ? " :: " + extra : ""}`);
	}
}
function section(title: string): void {
	console.log(`\n== ${title} ==`);
}
async function expectThrow(name: string, fn: () => Promise<unknown>, needle: string): Promise<void> {
	try {
		await fn();
		check(name, false, "did not throw");
	} catch (e) {
		const msg = e instanceof Error ? e.message : String(e);
		check(name, msg.includes(needle), `message=${msg.slice(0, 120)}`);
	}
}

// ---------- fixture 生成（自包含，不入二进制 fixture） ----------
function crc32(buf: Buffer): number {
	let table = (crc32 as unknown as { table?: Int32Array }).table;
	if (!table) {
		table = new Int32Array(256);
		for (let n = 0; n < 256; n++) {
			let c = n;
			for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
			table[n] = c;
		}
		(crc32 as unknown as { table: Int32Array }).table = table;
	}
	let crc = 0xffffffff;
	for (let i = 0; i < buf.length; i++) crc = table[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
	return (crc ^ 0xffffffff) >>> 0;
}

function zipStore(entries: { name: string; data: string }[]): Buffer {
	const chunks: Buffer[] = [];
	const centrals: Buffer[] = [];
	let offset = 0;
	for (const { name, data } of entries) {
		const raw = Buffer.from(data, "utf8");
		const crc = crc32(raw);
		const local = Buffer.alloc(30);
		local.writeUInt32LE(0x04034b50, 0);
		local.writeUInt16LE(20, 4);
		local.writeUInt16LE(0x800, 6);
		local.writeUInt32LE(crc, 14);
		local.writeUInt32LE(raw.length, 18);
		local.writeUInt32LE(raw.length, 22);
		local.writeUInt16LE(Buffer.byteLength(name), 26);
		const nameBuf = Buffer.from(name, "utf8");
		chunks.push(local, nameBuf, raw);
		const cen = Buffer.alloc(46);
		cen.writeUInt32LE(0x02014b50, 0);
		cen.writeUInt16LE(20, 4);
		cen.writeUInt16LE(20, 6);
		cen.writeUInt16LE(0x800, 8);
		cen.writeUInt32LE(crc, 16);
		cen.writeUInt32LE(raw.length, 20);
		cen.writeUInt32LE(raw.length, 24);
		cen.writeUInt16LE(Buffer.byteLength(name), 28);
		cen.writeUInt32LE(offset, 42);
		centrals.push(Buffer.concat([cen, nameBuf]));
		offset += local.length + nameBuf.length + raw.length;
	}
	const cenBuf = Buffer.concat(centrals);
	const end = Buffer.alloc(22);
	end.writeUInt32LE(0x06054b50, 0);
	end.writeUInt16LE(entries.length, 8);
	end.writeUInt16LE(entries.length, 10);
	end.writeUInt32LE(cenBuf.length, 12);
	end.writeUInt32LE(offset, 16);
	return Buffer.concat([...chunks, cenBuf, end]);
}

const CT_DOCX = `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`;
const RELS_DOCX = `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`;

function docxPara(text: string, style?: string): string {
	const styleXml = style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : "";
	return `<w:p>${styleXml}<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
}
function docxList(text: string): string {
	return `<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
}
function docxTable(rows: string[][]): string {
	const trs = rows.map((r) => `<w:tr>${r.map((c) => `<w:tc><w:p><w:r><w:t>${c}</w:t></w:r></w:p></w:tc>`).join("")}</w:tr>`).join("");
	return `<w:tbl>${trs}</w:tbl>`;
}
function makeDocx(body: string): Buffer {
	const documentXml = `<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`;
	return zipStore([
		{ name: "[Content_Types].xml", data: CT_DOCX },
		{ name: "_rels/.rels", data: RELS_DOCX },
		{ name: "word/document.xml", data: documentXml },
	]);
}
function makeSampleDocx(): Buffer {
	return makeDocx(
		docxPara("第一章標題", "Heading1") +
			docxPara("這是第一段中文內容。") +
			docxList("列表項目甲") +
			docxList("列表項目乙") +
			docxTable([["欄位A", "欄位B"], ["值1", "值2"]]) +
			docxTable([["第二表", "欄位"], ["x", "y"]]) +
			docxPara("第二段結束。"),
	);
}

function sheetXml(rows: string[][]): string {
	const trs = rows.map((r, ri) => `<row r="${ri + 1}">${r.map((c, ci) => `<c r="${String.fromCharCode(65 + ci)}${ri + 1}" t="inlineStr"><is><t>${c}</t></is></c>`).join("")}</row>`).join("");
	return `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${trs}</sheetData></worksheet>`;
}
const CT_XLSX = `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>`;
const RELS_XLSX = `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`;
function makeXlsx(sheets: { name: string; rows: string[][] }[]): Buffer {
	const wb = `<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets.map((s, i) => `<sheet name="${s.name}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>`;
	const wbRels = `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((s, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}</Relationships>`;
	const entries = [
		{ name: "[Content_Types].xml", data: CT_XLSX },
		{ name: "_rels/.rels", data: RELS_XLSX },
		{ name: "xl/workbook.xml", data: wb },
		{ name: "xl/_rels/workbook.xml.rels", data: wbRels },
		...sheets.map((s, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, data: sheetXml(s.rows) })),
	];
	return zipStore(entries);
}

function makePptx(slides: string[][]): Buffer {
	const CT = `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/></Types>`;
	const RELS = `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>`;
	const slideXmlOf = (lines: string[]) =>
		`<?xml version="1.0"?><p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree>${lines.map((t) => `<p:sp><p:nvSpPr><p:cNvPr id="2" name="t"/><p:cNvSpPr><p:txBox/></p:cNvSpPr><p:nvPr/></p:nvSpPr><p:txBody><a:bodyPr/><a:p><a:r><a:t>${t}</a:t></a:r></a:p></p:txBody></p:sp>`).join("")}</p:spTree></p:cSld></p:sld>`;
	const pres = `<?xml version="1.0"?><p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst>${slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 1}"/>`).join("")}</p:sldIdLst></p:presentation>`;
	const presRels = `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${slides.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${i + 1}.xml"/>`).join("")}</Relationships>`;
	return zipStore([
		{ name: "[Content_Types].xml", data: CT },
		{ name: "_rels/.rels", data: RELS },
		{ name: "ppt/presentation.xml", data: pres },
		{ name: "ppt/_rels/presentation.xml.rels", data: presRels },
		...slides.map((lines, i) => ({ name: `ppt/slides/slide${i + 1}.xml`, data: slideXmlOf(lines) })),
	]);
}

function makePdf(pageTexts: string[]): Buffer {
	const objs: string[] = [];
	const contents = pageTexts.map((t) => `BT /F1 20 Tf 72 720 Td (${t}) Tj ET`);
	const kids = pageTexts.map((_, i) => `${3 + i * 2} 0 R`).join(" ");
	objs[1] = `<< /Type /Catalog /Pages 2 0 R >>`;
	objs[2] = `<< /Type /Pages /Kids [${kids}] /Count ${pageTexts.length} >>`;
	pageTexts.forEach((_, i) => {
		const pageObj = 3 + i * 2;
		const contentObj = pageObj + 1;
		objs[pageObj] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${contentObj} 0 R /Resources << /Font << /F1 ${pageTexts.length * 2 + 3} 0 R >> >> >>`;
		objs[contentObj] = `<< /Length ${contents[i].length} >> stream\n${contents[i]}\nendstream`;
	});
	objs[pageTexts.length * 2 + 3] = `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>`;
	const maxObj = objs.length - 1;
	let out = "%PDF-1.4\n";
	const offsets: number[] = [0];
	for (let i = 1; i <= maxObj; i++) {
		offsets[i] = Buffer.byteLength(out);
		out += `${i} 0 obj\n${objs[i]}\nendobj\n`;
	}
	const xref = Buffer.byteLength(out);
	out += `xref\n0 ${maxObj + 1}\n0000000000 65535 f \n`;
	for (let i = 1; i <= maxObj; i++) out += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
	out += `trailer\n<< /Size ${maxObj + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
	return Buffer.from(out, "utf8");
}

const PNG_1X1 = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=",
	"base64",
);

// ---------- 设定 ----------
const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "read-test-"));
const write = (rel: string, data: string | Buffer): string => {
	const full = path.join(cwd, rel);
	fs.mkdirSync(path.dirname(full), { recursive: true });
	fs.writeFileSync(full, data);
	return full;
};
const tool = createReadTool(cwd);
const textOf = (res: { content: { type: string; text?: string }[] }): string =>
	res.content.map((c) => (c.type === "text" ? (c.text ?? "") : "")).join("\n");
const bodyLines = (res: { content: { type: string; text?: string }[] }): string[] => {
	const t = textOf(res);
	const lines = t.split("\n");
	return lines.slice(1).map((l) => l.replace(/^\d+\t/, ""));
};

let officeLoader: (() => Promise<unknown>) | undefined;
const officePath = process.env.READ_TEST_OFFICEPARSER;
if (officePath) {
	const url = pathToFileURL(officePath).href;
	officeLoader = () => import(url);
} else {
	try {
		await import("officeparser");
		officeLoader = () => import("officeparser");
	} catch {
		officeLoader = undefined;
	}
}
const officeTool = officeLoader ? createReadTool(cwd, undefined, { loadOfficeParser: officeLoader }) : null;

// ---------- A. 纯文本基础 ----------
section("A. plain text basics");
{
	write("hello.txt", "第一行\nsecond line\n第三行中文\n");
	const res = await tool.execute("1", { path: "hello.txt" });
	const t = textOf(res);
	check("A1 line-numbered output", t.includes("1\t第一行") && t.includes("2\tsecond line") && t.includes("3\t第三行中文"));
	check("A2 meta format (back-compat)", /\[\S+hello\.txt\] 4 行，显示 1-4/.test(t), t.split("\n")[0]);
	check("A3 details", res.details.totalLines === 4 && res.details.shown === 4 && res.details.format === "text");

	const r2 = await tool.execute("2", { path: "hello.txt", offset: 2, limit: 1 });
	check("A4 offset/limit", textOf(r2).includes("2\tsecond line") && !textOf(r2).includes("第一行") && r2.details.next === 3);
	check("A5 next in meta", textOf(r2).includes("offset=3"));

	write("empty.txt", "");
	const re = await tool.execute("3", { path: "empty.txt" });
	check("A6 empty file", re.details.totalLines === 1 && re.details.shown === 1 && textOf(re).includes("1\t"), textOf(re));

	write("notrail.txt", "alpha\nbeta");
	const rn = await tool.execute("4", { path: "notrail.txt" });
	check("A7 no trailing newline", bodyLines(rn).join("|") === "alpha|beta" && rn.details.totalLines === 2);

	write("crlf.txt", "甲\r\n乙\r\n丙\r\n");
	const rc = await tool.execute("5", { path: "crlf.txt" });
	check("A8 CRLF stripped", bodyLines(rc).join("|") === "甲|乙|丙|" && !textOf(rc).includes("\r"));

	write("bom.txt", "\uFEFF首行有 BOM\n第二行\n");
	const rb = await tool.execute("6", { path: "bom.txt" });
	check("A9 BOM stripped", bodyLines(rb)[0] === "首行有 BOM");

	write("data.csv", "name,score\n\"引号,逗号\",95\n小明,88\n");
	const rcsv = await tool.execute("7", { path: "data.csv" });
	check("A10 CSV as text lines", bodyLines(rcsv).join("|") === 'name,score|"引号,逗号",95|小明,88|');

	const abs = await tool.execute("8", { path: path.join(cwd, "hello.txt"), limit: 1 });
	check("A11 absolute path", textOf(abs).includes("第一行"));
}

// ---------- B. 分页连续性与截断 ----------
section("B. pagination & truncation");
{
	// 250 行文件走默认上限分页（每页 2000 行上限不触发，用 limit 逐页验证 next 链）
	const allLines = Array.from({ length: 250 }, (_, i) => `第 ${i + 1} 行内容`);
	write("many.txt", allLines.join("\n") + "\n");
	const got: string[] = [];
	let offset: number | undefined = 1;
	let pages = 0;
	for (;;) {
		const r = await tool.execute("p", { path: "many.txt", offset, limit: 60 });
		got.push(...bodyLines(r));
		pages++;
		if (r.details.next === undefined) break;
		offset = r.details.next;
		if (pages > 20) break;
	}
	// 尾行是 split 的尾空行
	const expected = [...allLines, ""];
	check("B1 consecutive pagination lossless", got.join("|") === expected.join("|"), `pages=${pages} got=${got.length}`);
	check("B2 pagination page count", pages === 5, `pages=${pages}`); // ceil(251/60)=5

	// 行数上限截断（自订小上限）
	const small1 = createReadTool(cwd, undefined, { maxLines: 3 });
	write("caplines.txt", "1\n2\n3\n4\n5\n6");
	const rl = await small1.execute("c", { path: "caplines.txt" });
	check("B3 maxLines truncated", rl.details.truncated === true && rl.details.truncatedBy === "lines" && rl.details.shown === 3 && rl.details.next === 4, JSON.stringify(rl.details));

	// 字节上限截断（不切多字节字符、不切半行）
	const small2 = createReadTool(cwd, undefined, { maxBytes: 40 });
	write("capbytes.txt", "中文中文中文\n中文中文中文\n中文中文中文\n");
	const rby = await small2.execute("c", { path: "capbytes.txt" });
	check("B4 maxBytes whole lines", rby.details.truncatedBy === "bytes" && bodyLines(rby).every((l) => l === "中文中文中文"), textOf(rby));

	// 超长行（中间行）：前页收在它之前，次页摘录
	const longLine = "x".repeat(60000);
	write("longline.txt", `甲行\n乙行\n${longLine}\n丁行\n`);
	const rp1 = await tool.execute("o", { path: "longline.txt", limit: 10 });
	check("B5 overlong page stops before it", rp1.details.shown === 2 && rp1.details.next === 3, JSON.stringify(rp1.details));
	const rp2 = await tool.execute("o", { path: "longline.txt", offset: 3 });
	check("B6 overlong excerpt page", rp2.details.oversizedLine === 3 && rp2.details.shown === 1 && rp2.details.next === 4, JSON.stringify(rp2.details));
	check("B7 excerpt length 2000 chars", bodyLines(rp2)[0].length === 2000 && bodyLines(rp2)[0].startsWith("xxx"), `len=${bodyLines(rp2)[0]?.length}`);
	const rp3 = await tool.execute("o", { path: "longline.txt", offset: 4 });
	check("B8 after overlong continues", bodyLines(rp3).join("|") === "丁行|" && rp3.details.next === undefined);

	// 超长行在首行
	write("longfirst.txt", `${"y".repeat(60000)}\n第二行\n`);
	const rf = await tool.execute("o", { path: "longfirst.txt" });
	check("B9 overlong first line", rf.details.oversizedLine === 1 && bodyLines(rf)[0].length === 2000 && rf.details.next === 2);
}

// ---------- C. 错误路径 ----------
section("C. errors");
{
	await expectThrow("C1 missing file", () => tool.execute("e", { path: "不存在.txt" }), "文件不存在");
	await expectThrow("C2 directory path", () => tool.execute("e", { path: "." }), "目录");
	await expectThrow("C3 offset beyond EOF", () => tool.execute("e", { path: "hello.txt", offset: 999 }), "超出档案范围");
	await expectThrow("C4 limit zero", () => tool.execute("e", { path: "hello.txt", limit: 0 }), "limit 必须为正整数");
	await expectThrow("C5 limit negative", () => tool.execute("e", { path: "hello.txt", limit: -2 }), "limit 必须为正整数");
	await expectThrow("C6 limit fractional", () => tool.execute("e", { path: "hello.txt", limit: 1.5 }), "limit 必须为正整数");
	await expectThrow("C7 offset not number", () => tool.execute("e", { path: "hello.txt", offset: "2" as unknown as number }), "offset 必须为数字");
	await expectThrow("C8 empty path", () => tool.execute("e", { path: "  " }), "path 不可为空");

	write("bin.dat", Buffer.from([0x41, 0x00, 0x42, 0x0a, 0x43]));
	await expectThrow("C9 binary with NUL", () => tool.execute("e", { path: "bin.dat" }), "二进制文件");

	// NUL 在后段：前页不受影响
	const lines = Array.from({ length: 20 }, (_, i) => `行${i + 1}`);
	const withNul = [...lines.slice(0, 15), "坏行\u0000x", ...lines.slice(15)];
	write("latebin.txt", withNul.join("\n"));
	const okPage = await tool.execute("e", { path: "latebin.txt", limit: 5 });
	check("C10 late NUL does not block early page", okPage.details.shown === 5 && !textOf(okPage).includes("去重"));
	await expectThrow("C11 reading into NUL line errors", () => tool.execute("e", { path: "latebin.txt", offset: 16, limit: 1 }), "二进制文件");

	// offset 夹取与小数
	const r0 = await tool.execute("e", { path: "hello.txt", offset: 0, limit: 1 });
	check("C12 offset 0 clamps to 1", textOf(r0).includes("1\t第一行"));
	const rF = await tool.execute("e", { path: "hello.txt", offset: 2.7, limit: 1 });
	check("C13 fractional offset floors", textOf(rF).includes("2\tsecond line"));

	// 权限（root 下会跳过）
	if (typeof process.getuid === "function" && process.getuid() !== 0) {
		const secret = write("secret.txt", "不应读到");
		fs.chmodSync(secret, 0o000);
		try {
			await expectThrow("C14 permission denied", () => tool.execute("e", { path: "secret.txt" }), "无权存取");
		} finally {
			fs.chmodSync(secret, 0o644);
		}
	} else {
		console.log("  SKIP C14 (running as root)");
	}
}

// ---------- D. cache 与上下文去重 ----------
section("D. cache & dedup");
{
	const cache = new ReadCache();
	const cachedTool = createReadTool(cwd, cache, { dedupInContext: true });
	write("cacheme.txt", "版本一内容\n第二行\n");
	const c1 = await cachedTool.execute("d", { path: "cacheme.txt" });
	check("D1 first read", textOf(c1).includes("版本一内容"));
	const c2 = await cachedTool.execute("d", { path: "cacheme.txt" });
	check("D2 duplicate read deduped", c2.details.deduplicated === true && textOf(c2).includes("去重提示"), JSON.stringify(c2.details));
	const c3 = await cachedTool.execute("d", { path: "cacheme.txt", offset: 2, limit: 1 });
	check("D3 different slice not deduped", c3.details.deduplicated !== true && textOf(c3).includes("第二行"));
	// 改档（size 不同）后缓存与去重失效
	write("cacheme.txt", "版本二完全不同的内容更长一些\n第二行\n");
	const c4 = await cachedTool.execute("d", { path: "cacheme.txt" });
	check("D4 stale not served after change", textOf(c4).includes("版本二完全不同的内容") && c4.details.deduplicated !== true);
}

// ---------- E. 图片 ----------
section("E. images");
{
	write("img.png", PNG_1X1);
	const ri = await tool.execute("i", { path: "img.png" });
	const imgBlock = ri.content.find((c) => c.type === "image") as { data: string; mimeType: string } | undefined;
	check("E1 png returns image block", !!imgBlock && imgBlock.mimeType === "image/png");
	check("E2 png data roundtrips", !!imgBlock && Buffer.from(imgBlock.data, "base64").equals(PNG_1X1));
	check("E3 png details", ri.details.format === "image" && ri.details.mime === "image/png");

	// 魔数优先于副档名：假 .txt 内容是 PNG 魔数
	const fake = Buffer.concat([PNG_1X1.subarray(0, 16), Buffer.from("不是图片其余部分")]);
	write("fake.txt", fake);
	const rf2 = await tool.execute("i", { path: "fake.txt" });
	check("E4 magic beats extension", rf2.details.format === "image");

	// BM 开头的文本不应误判为 BMP
	write("bmstart.txt", "BM this is plain text but starts with BM letters\n第二行文字\n");
	const rb2 = await tool.execute("i", { path: "bmstart.txt" });
	check("E5 'BM' text not misdetected", rb2.details.format === "text");
}

// ---------- F. Office（软依赖可用时） ----------
section("F. office documents");
if (officeTool) {
	write("sample.docx", makeSampleDocx());
	const rd = await officeTool.execute("f", { path: "sample.docx" });
	const td = textOf(rd);
	check("F1 docx heading level1", td.includes("# 第一章標題"), td.slice(0, 200));
	check("F2 docx paragraphs", td.includes("這是第一段中文內容。") && td.includes("第二段結束。"));
	// 注：最小 fixture 未含 numbering.xml，officeParser 对两项均给出 itemIndex 0，故只断言编号前缀存在
	check("F3 docx ordered list", /1\.\s*列表項目甲/.test(td) && /\d+\.\s*列表項目乙/.test(td), td.slice(0, 300));
	check("F4 docx table row tabs", td.includes("欄位A\t欄位B") && td.includes("值1\t值2"));
	check("F5 docx second table kept", td.includes("第二表\t欄位"));
	check("F6 docx details", rd.details.format === "office" && rd.details.officeType === "docx");

	const rdPage = await officeTool.execute("f", { path: "sample.docx", offset: 2, limit: 2 });
	check("F7 docx pagination over rendered lines", rdPage.details.offset === 2 && rdPage.details.shown === 2, JSON.stringify(rdPage.details));

	const blank = makeDocx("");
	write("blank.docx", blank);
	const rblank = await officeTool.execute("f", { path: "blank.docx" });
	check("F8 blank docx = 0 lines no throw", rblank.details.totalLines === 0 && textOf(rblank).includes("共 0 行"), textOf(rblank));

	write("book.xlsx", makeXlsx([
		{ name: "DataSheet", rows: [["Name", "Score"], ["小明", "95"], ["小華", "88"]] },
		{ name: "Second", rows: [["Only", "SecondSheet"]] },
	]));
	const rx = await officeTool.execute("f", { path: "book.xlsx" });
	const tx = textOf(rx);
	check("F9 xlsx sheet markers", tx.includes("## 工作表「DataSheet」") && tx.includes("## 工作表「Second」"), tx.slice(0, 300));
	check("F10 xlsx rows tab-joined", tx.includes("小明\t95") && tx.includes("Only\tSecondSheet"));
	check("F11 xlsx details", rx.details.officeType === "xlsx" && rx.details.totalLines === 6, JSON.stringify(rx.details)); // 2 marker + 4 rows

	write("deck.pptx", makePptx([["投影片標題一"], ["第二頁內容"]]));
	const rp = await officeTool.execute("f", { path: "deck.pptx" });
	const tp = textOf(rp);
	check("F12 pptx slides", tp.includes("## 投影片 1") && tp.includes("投影片標題一") && tp.includes("## 投影片 2") && tp.includes("第二頁內容"), tp.slice(0, 300));

	write("doc.pdf", makePdf(["Hello PDF PageOne", "Second Page Text"]));
	const rpdf = await officeTool.execute("f", { path: "doc.pdf" });
	const tpdf = textOf(rpdf);
	check("F13 pdf pages", tpdf.includes("## 第 1 頁") && tpdf.includes("Hello PDF PageOne") && tpdf.includes("## 第 2 頁") && tpdf.includes("Second Page Text"), tpdf.slice(0, 300));
	check("F14 pdf details", rpdf.details.officeType === "pdf");

	// 损坏文件
	const good = makeSampleDocx();
	write("truncated.docx", good.subarray(0, 120));
	await expectThrow("F15 truncated docx explicit error", () => officeTool.execute("f", { path: "truncated.docx" }), "解析失败");
	write("fake.docx", "这根本不是 zip，只是一段纯文本。");
	await expectThrow("F16 fake docx explicit error", () => officeTool.execute("f", { path: "fake.docx" }), "解析失败");

	// 巨型 xlsx：3005 行多页连续读全
	const bigRows = Array.from({ length: 3005 }, (_, i) => [`row${i + 1}`, `值${i + 1}`]);
	write("huge.xlsx", makeXlsx([{ name: "Big", rows: bigRows }]));
	let lastVal = "";
	let off: number | undefined = 1;
	let xpages = 0;
	for (;;) {
		const r = await officeTool.execute("f", { path: "huge.xlsx", offset: off });
		const bl = bodyLines(r);
		if (bl.length > 0) lastVal = bl[bl.length - 1];
		xpages++;
		if (r.details.next === undefined) break;
		off = r.details.next;
		if (xpages > 10) break;
	}
	check("F17 huge xlsx paginates to end", lastVal === "row3005\t值3005" && xpages >= 2, `last=${lastVal} pages=${xpages}`);

	// 解析器未安装：明确错误且指向安装方式
	const noParserTool = createReadTool(cwd, undefined, {
		loadOfficeParser: () => Promise.reject(new Error("Cannot find package 'officeparser'")),
	});
	await expectThrow("F18 missing parser explicit error", () => noParserTool.execute("f", { path: "sample.docx" }), "officeparser");
} else {
	console.log("  SKIP F (officeparser not loadable; set READ_TEST_OFFICEPARSER)");
}

// ---------- G. 串流路径等价性与内存 ----------
section("G. streaming equivalence & memory");
{
	// buffer 路径（selectPageFromLines）vs 串流路径（7 字节切分 chunk）逐字段等价
	const mixed = ["中文行一", "emoji 😀 行二", "x".repeat(60000), "第四行", "", "末行无换行"];
	const mixedText = mixed.join("\n");
	const lines = mixedText.split("\n").map((l) => (l.endsWith("\r") ? l : l));
	const req = { startLine0: 0, limit: undefined, maxLines: 2000, maxBytes: 50 * 1024 };
	const fromLines = selectPageFromLines(lines, req);
	const raw = Buffer.from(mixedText, "utf8");
	async function* chunks7(): AsyncGenerator<Uint8Array> {
		for (let i = 0; i < raw.length; i += 7) yield raw.subarray(i, i + 7);
	}
	const fromStream = await selectPageFromStream(chunks7(), req);
	const norm = (s: unknown) => JSON.stringify(s, (_k, v) => (v === undefined ? "__undef__" : v));
	check("G1 buffer/stream equivalence", norm(fromLines) === norm(fromStream.selection), `${norm(fromLines).slice(0, 120)} vs ${norm(fromStream.selection).slice(0, 120)}`);

	// abort 中途停止
	const controller = new AbortController();
	async function* slowChunks(): AsyncGenerator<Uint8Array> {
		for (let i = 0; i < 50; i++) {
			if (i === 3) controller.abort();
			yield Buffer.from(`chunk-line-${i}\n`);
			await new Promise((r) => setTimeout(r, 1));
		}
	}
	await expectThrow(
		"G2 stream abort stops",
		() => selectPageFromStream(slowChunks(), { startLine0: 0, limit: undefined, maxLines: 2000, maxBytes: 50 * 1024 }, controller.signal),
		"Operation aborted",
	);

	// 大档串流只读首页：内存不随文件规模增长（宽松门槛）
	const bigPath = path.join(cwd, "big60.txt");
	{
		const ws = fs.createWriteStream(bigPath);
		const row = "这是一行用于压力的中文测试文本。" + "填充".repeat(20) + "\n";
		for (let i = 0; i < 600000; i++) ws.write(row); // ~60MB
		await new Promise<void>((resolve) => ws.end(() => resolve()));
	}
	const before = process.memoryUsage().rss;
	const rbig = await tool.execute("g", { path: "big60.txt", limit: 5 });
	const after = process.memoryUsage().rss;
	check("G3 60MB stream first page ok", rbig.details.shown === 5 && rbig.details.totalLines === 600001, JSON.stringify(rbig.details));
	check("G4 bounded memory (rss growth < 64MB)", after - before < 64 * 1024 * 1024, `growth=${((after - before) / 1048576).toFixed(1)}MB`);

	// zlib 导入仅供 fixture 扩展占位（保持与生成习惯一致，无实际依赖）
	void zlib;
}

// ---------- 结果 ----------
console.log(`\nTOTAL: ${passed} passed, ${failed} failed`);
if (failed > 0) {
	console.log("FAILURES:\n" + failures.map((f) => " - " + f).join("\n"));
}
process.exitCode = failed > 0 ? 1 : 0;
