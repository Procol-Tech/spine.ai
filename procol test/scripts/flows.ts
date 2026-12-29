/**
 * Recorded API flows — command line.
 *
 *   npm run flows -- build   [--sheet <id>] [--case S1,PO-01] [--force] [--reads all]
 *        captures (prototype/data/api-captures) → flows (procol test/flows), with the case's verdict, module and
 *        Expected Result read from spine's sheet store
 *   npm run flows -- import  <recording.flow.json> [--sheet <id>] [--host https://…]
 *        an old FlowRecorder recording (procol-ui-tests/recordings) → a flow
 *   npm run flows -- capture --endpoint http://127.0.0.1:9222 --sheet <id> --case <id> [--company 47053]
 *        record a Chrome you drive yourself (started with --remote-debugging-port=9222) until you press Enter
 *   npm run flows -- postman [--sheet <id>] [--out <dir>] [--secrets]
 *        flows → Postman collection + environment (secrets only with --secrets: local use, never commit)
 *   npm run flows -- list    [--sheet <id>]
 *   npm run flows -- summary [--sheet <id>]   the last API run as a Markdown table (CI job summary)
 *
 * Then run them:  npm run test:flows   (FLOW_SHEET / FLOW_CASES narrow it)
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { captureFromRecording, startCapture } from "../src/recorded/capture.js";
import { flowFromCapture } from "../src/recorded/toFlow.js";
import { toPostman } from "../src/recorded/toPostman.js";
import { CAPTURES_DIR, FLOWS_DIR, SUITE, flowFile, loadFlows, resultFile, safeName, saveCapture, saveFlow } from "../src/recorded/store.js";
import { buildFlows, caseFacts } from "../src/recorded/build.js";
import type { ApiFlow } from "../src/recorded/types.js";

const argv = process.argv.slice(2);
const cmd = argv[0] ?? "help";
const opt = (k: string) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : undefined; };
const flag = (k: string) => argv.includes(`--${k}`);

function build(): void {
  const sheet = opt("sheet");
  const lines = buildFlows({ sheet, cases: (opt("case") ?? "").split(",").filter(Boolean), force: flag("force"), readsAll: opt("reads") === "all" });
  if (!lines.length) { console.log(`No captures${sheet ? ` for ${sheet}` : ""} in ${CAPTURES_DIR}. Run the cases in the browser first (spine records each one), or use "capture".`); return; }
  for (const l of lines) console.log(`${l.saved ? "✓" : "·"} ${l.caseId}: ${l.steps} steps from ${l.calls} calls${l.saved ? "" : ` — kept the old one (${l.why})`}`);
  console.log(`${lines.filter((l) => l.saved).length} flow(s) written to ${FLOWS_DIR}`);
}

function importRecording(): void {
  const file = argv[1];
  if (!file || !existsSync(file)) { console.log("usage: flows import <recording.flow.json> [--sheet <id>] [--host https://…]"); process.exit(1); }
  const cap = captureFromRecording(JSON.parse(readFileSync(file, "utf8")));
  cap.sheet = opt("sheet") ?? "recordings";
  const flow = flowFromCapture(cap, { keepReads: opt("reads") === "all" ? "all" : "touched" });
  if (opt("host")) flow.hosts.api = String(opt("host")).replace(/\/+$/, "");
  const r = saveFlow(flow, { force: true });
  console.log(`✓ ${flow.id}: ${flow.steps.length} steps from ${cap.calls.length} calls → ${r.file}`);
  for (const n of flow.notes) console.log(`  note: ${n}`);
}

async function capture(): Promise<void> {
  const endpoint = opt("endpoint") ?? "http://127.0.0.1:9222";
  const meta = { sheet: opt("sheet"), caseId: opt("case"), title: opt("title") ?? opt("case"), companyId: opt("company") ? Number(opt("company")) : undefined, run: `by-hand-${new Date().toISOString().slice(0, 10)}` };
  const live = await startCapture(endpoint, meta, (l) => console.log(l));
  console.log(`Recording every API call of the Chrome at ${endpoint}. Do the case in that browser, then press Enter here.`);
  await new Promise<void>((res) => { process.stdin.once("data", () => res()); });
  const cap = await live.stop();
  const f = saveCapture(cap);
  const facts = caseFacts(cap.sheet, cap.caseId);
  const flow = flowFromCapture(cap, { verdict: facts.verdict, expected: facts.expected, module: facts.module });
  const r = saveFlow(flow, { force: flag("force") });
  console.log(`${cap.calls.length} calls → ${f}\n${flow.steps.length} steps → ${r.file}${r.saved ? "" : ` (not saved: ${r.why})`}`);
  process.exit(0);
}

function postman(): void {
  const sheet = opt("sheet");
  const flows = loadFlows({ sheet });
  if (!flows.length) { console.log(`No flows${sheet ? ` for ${sheet}` : ""}. Run "flows build" first.`); return; }
  let secrets: Record<string, string> | undefined;
  if (flag("secrets")) {
    // the console / vendor app keys the suite already uses; sessions stay for the person to fill (or newman --env-var)
    const cfg = readFileSync(join(SUITE, "src", "config.ts"), "utf8");
    const grab = (k: string) => cfg.match(new RegExp(`${k}:\\s*(?:process\\.env\\.[A-Z_]+\\s*\\?\\?\\s*)?"([^"]+)"`))?.[1] ?? "";
    secrets = { console_key: grab("consoleKey"), console_secret: grab("consoleSecret"), agribid_key: grab("agribidKey"), agribid_secret: grab("agribidSecret") };
  }
  const { collection, environment, skipped } = toPostman(flows, { secrets });
  const out = opt("out") ?? join(SUITE, "reports", "postman");
  mkdirSync(out, { recursive: true });
  const base = safeName(sheet ?? "recorded-flows");
  const cf = join(out, `${base}.postman_collection.json`);
  const ef = join(out, `${base}${secrets ? ".secrets" : ""}.postman_environment.json`);
  writeFileSync(cf, JSON.stringify(collection, null, 2));
  writeFileSync(ef, JSON.stringify(environment, null, 2));
  const reqs = flows.reduce((n, f) => n + f.steps.filter((s) => !s.placeholder).length, 0);
  console.log(`${flows.length} case(s), ${reqs} request(s)\ncollection: ${cf}\nenvironment: ${ef}${secrets ? "  ← holds the app keys: keep it local" : ""}`);
  if (skipped.length) console.log(`left out (agent tools, not one request): ${skipped.join("; ")}`);
  console.log(`run it:  npx newman run "${cf}" -e "${ef}" --env-var buyer_session=… --reporters cli,junit`);
}

function list(): void {
  const flows: ApiFlow[] = loadFlows({ sheet: opt("sheet") });
  if (!flows.length) { console.log("No flows yet."); return; }
  for (const f of flows) {
    const checks = f.steps.reduce((n, s) => n + (s.expect.fields?.length ?? 0) + (s.expect.schema ? 1 : 0) + 1, 0);
    console.log(`${String(f.caseId).padEnd(10)} ${String(f.module ?? "").padEnd(20).slice(0, 20)} ${String(f.steps.length).padStart(3)} steps ${String(checks).padStart(4)} checks  ${f.source.verdict ?? ""}  ${f.title.slice(0, 60)}`);
  }
  console.log(`\n${flows.length} flow(s) in ${FLOWS_DIR}`);
}

function summary(): void {
  const sheet = opt("sheet");
  const rows = loadFlows({ sheet }).map((f) => ({ f, r: readJson(resultFile(f.sheet, f.caseId)) })).filter((x) => x.r);
  if (!rows.length) { console.log("No API run results yet."); return; }
  const pass = rows.filter((x) => x.r.status === "passed").length, fail = rows.filter((x) => x.r.status === "failed").length;
  console.log(`### API tests${sheet ? ` — ${sheet}` : ""}\n\n**${pass} pass · ${fail} fail · ${rows.length - pass - fail} not run**\n`);
  console.log("| Case | Title | Result | What failed |\n|---|---|---|---|");
  for (const { f, r } of rows) {
    const bad = (r.steps ?? []).flatMap((st: any) => (st.checks ?? []).filter((c: any) => !c.ok && !c.soft).map((c: any) => `${st.id} ${st.name}: ${c.detail}`));
    const cell = (t: string) => String(t).replace(/\|/g, "\\|").replace(/\n/g, " ").slice(0, 300);
    console.log(`| ${cell(f.caseId ?? f.id)} | ${cell(f.title)} | ${r.status === "passed" ? "✅ Pass" : r.status === "failed" ? "❌ Fail" : "⏭ Not run"} | ${cell(bad.slice(0, 2).join(" · ") || r.why || "")} |`);
  }
}
const readJson = (f: string) => { try { return JSON.parse(readFileSync(f, "utf8")); } catch { return null; } };

switch (cmd) {
  case "build": build(); break;
  case "import": importRecording(); break;
  case "capture": void capture(); break;
  case "postman": postman(); break;
  case "list": list(); break;
  case "summary": summary(); break;
  default: console.log(readFileSync(new URL(import.meta.url), "utf8").split("*/")[0]);
}
export { flowFile };
