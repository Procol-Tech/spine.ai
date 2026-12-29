/**
 * API FLOWS OF A SHEET (28 Dec 2026) — the API twin of the browser run, from the sheet page.
 *
 * A browser case records every API call it makes (claude/apiCapture.ts). Here those recordings become API tests
 * ("procol test/src/recorded": flow files, a Playwright run, a Postman export):
 *
 *   GET  /api/api-flows?sheet=<id>                 per case: recorded? flow? last API result
 *   POST /api/api-flows/build   {sheet, cases?, force?}   recordings → flows (a reviewed flow is kept)
 *   GET  /api/api-flows/run?sheet=<id>&cases=S1,PO-01     (SSE) the Playwright run, line by line, then the results
 *   POST /api/api-flows/stop
 *   GET  /api/api-flows/postman?sheet=<id>[&part=environment][&secrets=1]   download for Postman / newman
 *   GET  /api/api-flows/flow?sheet=<id>&case=<id>  one flow file (what is sent and checked)
 *   POST /api/api-flows/review  {sheet, case}      a person checked the flow: its verdicts count, rebuilds keep it
 */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { RouteHandler } from "./index.js";

const SUITE = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "procol test");
const mod = (f: string) => import(pathToFileURL(join(SUITE, "src", "recorded", f)).href);
let live: { child: ChildProcess; sheet: string; startedAt: string } | null = null;

const readJson = (f: string) => { try { return JSON.parse(readFileSync(f, "utf8")); } catch { return null; } };

export const handle: RouteHandler = async (ctx) => {
  if (!ctx.path.startsWith("/api/api-flows")) return false;
  const sp = ctx.url.searchParams;
  const store = await mod("store.ts");
  const sheet = sp.get("sheet") ?? "";

  if (ctx.path === "/api/api-flows") {
    const cases = (readJson(join(SUITE, "..", "prototype", "data", "sheet-cases.json"))?.cases ?? []).filter((c: any) => c.sheet === sheet);
    const rows = cases.map((c: any) => {
      const capF = store.captureFile(sheet, c.id);
      const flowF = store.flowFile(sheet, c.id);
      const resF = store.resultFile(sheet, c.id);
      const cap = existsSync(capF) ? readJson(capF) : null;
      const flow = existsSync(flowF) ? readJson(flowF) : null;
      const res = existsSync(resF) ? readJson(resF) : null;
      return {
        id: c.id, title: c.title, module: c.module,
        recorded: cap ? { at: cap.endedAt ?? cap.startedAt, calls: cap.calls?.length ?? 0, run: cap.run } : null,
        flow: flow ? {
          steps: flow.steps.length, writes: flow.steps.filter((s: any) => s.kind === "write").length,
          checks: flow.steps.reduce((n: number, s: any) => n + 1 + (s.expect.schema ? 1 : 0) + (s.expect.fields?.length ?? 0) + Object.keys(s.capture ?? {}).length, 0),
          review: flow.review, notes: flow.notes, placeholders: flow.steps.filter((s: any) => s.placeholder).length,
          stale: !!cap && statSync(capF).mtimeMs > statSync(flowF).mtimeMs,
        } : null,
        result: res ? { status: res.status, at: res.startedAt, ms: res.ms, why: res.why, failed: res.steps.flatMap((s: any) => s.checks.filter((k: any) => !k.ok && !k.soft).map((k: any) => `${s.id} ${s.name} — ${k.what}: ${k.detail}`)).slice(0, 8) } : null,
      };
    });
    ctx.json({ sheet, running: live ? { sheet: live.sheet, startedAt: live.startedAt } : null, recorded: rows.filter((r: any) => r.recorded).length, flows: rows.filter((r: any) => r.flow).length, total: rows.length, cases: rows });
    return true;
  }

  if (ctx.path === "/api/api-flows/build" && ctx.req.method === "POST") {
    const b = await ctx.body();
    const { buildFlows } = await mod("build.ts");
    const lines = buildFlows({ sheet: b.sheet || undefined, cases: Array.isArray(b.cases) ? b.cases : undefined, force: !!b.force });
    ctx.json({ ok: true, built: lines.filter((l: any) => l.saved).length, kept: lines.filter((l: any) => !l.saved).length, lines });
    return true;
  }

  if (ctx.path === "/api/api-flows/flow") {
    const f = store.flowFile(sheet, sp.get("case") ?? "");
    ctx.json(existsSync(f) ? readJson(f) : { error: "No flow for this case yet." }, existsSync(f) ? 200 : 404);
    return true;
  }

  if (ctx.path === "/api/api-flows/review" && ctx.req.method === "POST") {
    const b = await ctx.body();
    const f = store.flowFile(b.sheet, b.case);
    const flow = readJson(f);
    if (!flow) { ctx.json({ ok: false, why: "No flow for this case." }, 404); return true; }
    flow.review = b.undo ? "generated" : "reviewed";
    writeFileSync(f, JSON.stringify(flow, null, 2));
    ctx.json({ ok: true, review: flow.review });
    return true;
  }

  if (ctx.path === "/api/api-flows/postman") {
    const flows = store.loadFlows({ sheet: sheet || undefined });
    const { toPostman } = await mod("toPostman.ts");
    // the app keys only when asked (a local file for newman / Postman on this Mac — never shared)
    let secrets: Record<string, string> | undefined;
    if (sp.get("secrets") === "1") {
      const { CONST } = await import(pathToFileURL(join(SUITE, "src", "config.ts")).href);
      secrets = { console_key: CONST.consoleKey, console_secret: CONST.consoleSecret, agribid_key: CONST.agribidKey, agribid_secret: CONST.agribidSecret };
    }
    const { collection, environment } = toPostman(flows, { secrets });
    const env = sp.get("part") === "environment";
    const name = `${store.safeName(sheet || "recorded-flows")}${env ? (secrets ? ".secrets" : "") + ".postman_environment" : ".postman_collection"}.json`;
    ctx.res.writeHead(200, { "content-type": "application/json", "content-disposition": `attachment; filename="${name}"` });
    ctx.res.end(JSON.stringify(env ? environment : collection, null, 2));
    return true;
  }

  if (ctx.path === "/api/api-flows/stop" && ctx.req.method === "POST") {
    if (live) { live.child.kill("SIGTERM"); live = null; }
    ctx.json({ ok: true });
    return true;
  }

  if (ctx.path === "/api/api-flows/run") {
    const ev = ctx.sse();
    if (live) { ev.send("error", { say: `An API run of ${live.sheet} is already going (since ${live.startedAt.slice(11, 16)} UTC).` }); ev.end(); return true; }
    const cases = (sp.get("cases") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    const flows = store.loadFlows({ sheet, cases });
    if (!flows.length) { ev.send("error", { say: "No API flows for these cases yet: run them in the browser once (each run records its calls), then Build." }); ev.end(); return true; }
    const bin = join(SUITE, "node_modules", ".bin", "playwright");
    const child = spawn(bin, ["test", "-c", "playwright.recorded.config.ts"], {
      cwd: SUITE,
      env: { ...process.env, FLOW_RESULTS_DIR: store.RESULTS_DIR, FLOWS_DIR: store.FLOWS_DIR, FLOW_SHEET: sheet, FLOW_CASES: cases.join(","), FLOW_JUNIT: join(SUITE, "reports", `recorded-junit-${store.safeName(sheet)}.xml`), FORCE_COLOR: "0" },
    });
    const startedAt = new Date().toISOString();
    live = { child, sheet, startedAt };
    ev.send("start", { cases: flows.map((f: any) => f.caseId), steps: flows.reduce((n: number, f: any) => n + f.steps.length, 0) });
    let buf = "";
    const onData = (b: Buffer) => {
      buf += b.toString();
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) { const l = buf.slice(0, nl).replace(/\x1b\[[0-9;]*m/g, ""); buf = buf.slice(nl + 1); if (l.trim()) ev.send("line", { text: l }); }
    };
    child.stdout?.on("data", onData);
    child.stderr?.on("data", onData);
    ctx.req.on("close", () => { /* the page went away: the run carries on; its results are on disk */ });
    child.on("close", (code) => {
      if (live?.child === child) live = null;
      const results = flows.map((f: any) => readJson(store.resultFile(f.sheet, f.caseId))).filter((r: any) => r && Date.parse(r.startedAt) >= Date.parse(startedAt));
      ev.send("done", {
        code,
        passed: results.filter((r: any) => r.status === "passed").length,
        failed: results.filter((r: any) => r.status === "failed").length,
        notRun: results.filter((r: any) => r.status === "not run").length,
        results: results.map((r: any) => ({ caseId: r.caseId, status: r.status, why: r.why, ms: r.ms, steps: r.steps.map((s: any) => ({ id: s.id, name: s.name, status: s.status, httpStatus: s.httpStatus, ms: s.ms, checks: s.checks, curl: s.curl, why: s.why })) })),
        report: join(SUITE, "reports", "recorded-html", "index.html"),
      });
      ev.end();
    });
    return true;
  }
  return false;
};
