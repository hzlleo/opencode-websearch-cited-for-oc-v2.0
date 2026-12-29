/**
 * 按模块粒度执行覆盖率门禁。
 *
 * Bun 的测试覆盖率只支持一个全局阈值,无法对单个文件设限;而本仓库要求每个模块的
 * 行覆盖率和函数覆盖率都同时不低于 80%。该脚本解析 bun test 生成的 lcov 报告:
 * 预期模块列表从文件系统自动发现(仓库根的 index.ts 加上 src 下递归的全部 .ts,
 * 排除 *.d.ts 与 *.test.ts),从未被任何测试导入的新模块也会因缺席报告而让门禁失败;
 * NO_RUNTIME_MODULES 显式排除纯类型模块 src/types.ts,它在构建时被整体擦除,永远不会
 * 出现在 lcov 报告中。脚本随后校验所有预期模块是否出现在报告中、每个 SF 记录的行/函数
 * 覆盖率是否达标,并把结果写成 GitHub Step Summary 用的 markdown 表格;任一条件不满足
 * 即以非零码退出,让 CI 在任何单个模块覆盖率下滑时立即失败,而不是被全局平均数掩盖。
 */
import { readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptDir, "..");

const NO_RUNTIME_MODULES: readonly string[] = ["src/types.ts"];

interface LcovRecord {
	path: string;
	linesFound: number;
	linesHit: number;
	functionsFound: number;
	functionsHit: number;
}

interface GateArgs {
	lcov: string;
	threshold: number;
	summary: string | null;
}

interface CoverageEntry {
	record: LcovRecord;
	lineRatio: number;
	functionRatio: number;
}

function fail(message: string): never {
	console.error(`coverage-gate: ${message}`);
	process.exit(1);
}

function toNumber(value: string): number {
	const parsed = Number(value);
	return Number.isFinite(parsed) ? parsed : 0;
}

function normalizeRecordPath(sfPath: string): string {
	let normalized = sfPath.trim();
	if (normalized.startsWith("file://")) {
		normalized = fileURLToPath(normalized);
	}
	while (normalized.startsWith("./")) {
		normalized = normalized.slice(2);
	}
	return normalized;
}

function parseLcov(content: string): LcovRecord[] {
	const records: LcovRecord[] = [];
	let current: LcovRecord | null = null;
	for (const line of content.split("\n")) {
		if (line.startsWith("SF:")) {
			current = {
				path: normalizeRecordPath(line.slice(3)),
				linesFound: 0,
				linesHit: 0,
				functionsFound: 0,
				functionsHit: 0,
			};
			continue;
		}
		if (!current) continue;
		if (line.startsWith("LF:")) {
			current.linesFound = toNumber(line.slice(3));
		} else if (line.startsWith("LH:")) {
			current.linesHit = toNumber(line.slice(3));
		} else if (line.startsWith("FNF:")) {
			current.functionsFound = toNumber(line.slice(4));
		} else if (line.startsWith("FNH:")) {
			current.functionsHit = toNumber(line.slice(4));
		} else if (line === "end_of_record") {
			records.push(current);
			current = null;
		}
	}
	return records.sort((a, b) => a.path.localeCompare(b.path));
}

function ratio(hit: number, found: number): number {
	return found === 0 ? 1 : hit / found;
}

function matchesExpectedModule(recordPath: string, expected: string): boolean {
	return recordPath === expected || recordPath.endsWith(`/${expected}`);
}

async function discoverModules(): Promise<string[]> {
	const modules: string[] = [];
	const rootEntries = await readdir(repoRoot);
	if (rootEntries.includes("index.ts")) modules.push("index.ts");
	const srcEntries = await readdir(resolve(repoRoot, "src"), { recursive: true });
	for (const entry of srcEntries) {
		const modulePath = `src/${entry.split(sep).join("/")}`;
		if (!modulePath.endsWith(".ts")) continue;
		if (modulePath.endsWith(".d.ts") || modulePath.endsWith(".test.ts")) continue;
		if (NO_RUNTIME_MODULES.includes(modulePath)) continue;
		modules.push(modulePath);
	}
	return modules.sort((a, b) => a.localeCompare(b));
}

function findMissingModules(records: LcovRecord[], expectedModules: readonly string[]): string[] {
	return expectedModules.filter((expected) => !records.some((record) => matchesExpectedModule(record.path, expected)));
}

function findCoverageViolations(records: LcovRecord[], threshold: number): CoverageEntry[] {
	return records
		.map((record) => ({
			record,
			lineRatio: ratio(record.linesHit, record.linesFound),
			functionRatio: ratio(record.functionsHit, record.functionsFound),
		}))
		.filter((entry) => entry.lineRatio < threshold || entry.functionRatio < threshold);
}

function formatViolation(entry: CoverageEntry): string {
	const { record, lineRatio, functionRatio } = entry;
	return `${record.path} lines ${record.linesHit}/${record.linesFound} = ${lineRatio.toFixed(2)}, funcs ${record.functionsHit}/${record.functionsFound} = ${functionRatio.toFixed(2)}`;
}

function renderRow(record: LcovRecord): string {
	return `${record.path} | ${record.linesHit}/${record.linesFound} | ${record.functionsHit}/${record.functionsFound}`;
}

function printTable(records: LcovRecord[]): void {
	console.log("file | lines | funcs");
	for (const record of records) {
		console.log(renderRow(record));
	}
}

function renderSummaryMarkdown(records: LcovRecord[]): string {
	const lines = ["| file | lines | funcs |", "| --- | --- | --- |"];
	for (const record of records) {
		lines.push(
			`| ${record.path} | ${record.linesHit}/${record.linesFound} | ${record.functionsHit}/${record.functionsFound} |`
		);
	}
	return `${lines.join("\n")}\n`;
}

function resolveArgPath(value: string): string {
	return resolve(process.cwd(), value);
}

function parseArgs(argv: string[]): GateArgs {
	let lcov = resolve(repoRoot, "coverage/lcov.info");
	let threshold = 0.8;
	let summary: string | null = resolve(repoRoot, "coverage/summary.md");
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === undefined) break;
		if (arg === "--lcov") {
			const value = argv[i + 1];
			if (value === undefined) fail("--lcov requires a path");
			lcov = resolveArgPath(value);
			i += 1;
		} else if (arg === "--threshold") {
			const value = argv[i + 1];
			if (value === undefined) fail("--threshold requires a number between 0 and 1");
			const parsed = Number(value);
			if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) {
				fail(`invalid threshold ${value}, expected a number between 0 and 1`);
			}
			threshold = parsed;
			i += 1;
		} else if (arg === "--summary") {
			const value = argv[i + 1];
			if (value === undefined) fail("--summary requires a path");
			summary = resolveArgPath(value);
			i += 1;
		} else if (arg === "--no-summary") {
			summary = null;
		} else {
			fail(`unknown argument ${arg}`);
		}
	}
	return { lcov, threshold, summary };
}

const args = parseArgs(process.argv.slice(2));

let expectedModules: readonly string[];
try {
	expectedModules = await discoverModules();
} catch (error) {
	fail(`module discovery failed under ${repoRoot}: ${error instanceof Error ? error.message : String(error)}`);
}

let content: string;
try {
	content = await readFile(args.lcov, "utf8");
} catch (error) {
	fail(`lcov file missing or unreadable at ${args.lcov}: ${error instanceof Error ? error.message : String(error)}`);
}

const records = parseLcov(content);
const missingModules = findMissingModules(records, expectedModules);
if (missingModules.length > 0) {
	for (const missing of missingModules) {
		console.error(`coverage-gate: missing module in lcov report: ${missing}`);
	}
	process.exit(1);
}

const violations = findCoverageViolations(records, args.threshold);
if (violations.length > 0) {
	console.error(`coverage-gate: ${violations.length} file(s) below threshold ${args.threshold}`);
	for (const violation of violations) {
		console.error(`coverage-gate: ${formatViolation(violation)}`);
	}
	process.exit(1);
}

printTable(records);
if (args.summary) {
	await writeFile(args.summary, renderSummaryMarkdown(records), "utf8");
	console.log(`coverage summary written to ${args.summary}`);
}
