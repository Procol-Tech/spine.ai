import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { expect, test } from "@playwright/test";
import { runFlow } from "../../src/recorded/runFlow.js";
import { authProvider, envHosts, envVars, loadFlows, resultFile } from "../../src/recorded/store.js";
import type { Actor, FlowResult } from "../../src/recorded/types.js";

/**
 * RECORDED FLOWS — the API twin of every sheet case that was run in the browser.
 *
 *   npm run test:flows                                   every flow in procol test/flows
 *   FLOW_SHEET=<sheet id> npm run test:flows             one sheet
 *   FLOW_SHEET=<sheet id> FLOW_CASES=S1,PO-01 npm run test:flows
 *
 * Sign-in: FLOW_BUYER_ACCESS_TOKEN / FLOW_VENDOR_ACCESS_TOKEN (CI secrets), else the company's live session from the
 * database (needs the VPN). Hosts: FLOW_HOST_API=…; variables: FLOW_VAR_<name>=… (a fresh record instead of the
 * recorded one). A slow answer is a warning unless FLOW_STRICT_TIME=1.
 * Each case also writes reports/recorded/<sheet>/<case>.result.json (spine reads it).
 */
const flows = loadFlows({ sheet: process.env.FLOW_SHEET || undefined, cases: (process.env.FLOW_CASES ?? "").split(",").map((s) => s.trim()).filter(Boolean) });

let db: ((sql: string, params: unknown[]) => Promise<any[]>) | undefined;
test.beforeAll(async () => {
  if (!process.env.DATABASE_URL) return;
  const { query } = await import("../../src/db/pool.js");
  db = (sql, params) => query(sql, params);
});
test.afterAll(async () => {
  if (!db) return;
  const { closePool } = await import("../../src/db/pool.js");
  await closePool().catch(() => {});
});

if (!flows.length) {
  test("recorded flows", () => {
    test.skip(true, "No recorded flows yet: run the sheet's cases in the browser once (spine records them), or build flows from captures (npm run flows -- build).");
  });
}

const signIns = new Map<number | undefined, ReturnType<typeof authProvider>>();

for (const flow of flows) {
  test.describe(`${flow.sheet ?? "recorded"} › ${flow.module ?? "flows"}`, () => {
    test(`${flow.caseId ?? flow.id} ${flow.title}`, async ({ request }, info) => {
      test.setTimeout(Math.max(120_000, flow.steps.length * 60_000));
      info.annotations.push({ type: "source", description: `browser run ${flow.source.run ?? "?"} (${flow.source.verdict ?? "no verdict"}), ${flow.source.kept} of ${flow.source.calls} calls kept` });
      if (flow.review === "generated") info.annotations.push({ type: "review", description: "generated from a browser run — the checks wait for a person's review" });
      for (const n of flow.notes) info.annotations.push({ type: "note", description: n });

      const need = [...new Set(flow.steps.filter((s) => !s.placeholder).map((s) => s.actor))] as Actor[];
      if (!signIns.has(flow.companyId)) signIns.set(flow.companyId, authProvider(flow.companyId, need));
      const res: FlowResult = await runFlow(flow, {
        request,
        auth: signIns.get(flow.companyId)!,
        vars: envVars(),
        hosts: envHosts(),
        db,
        strictTime: process.env.FLOW_STRICT_TIME === "1",
        step: (name, fn) => test.step(name, fn),
        onStep: (r) => {
          if (r.curl) void info.attach(`${r.id} curl`, { body: r.curl, contentType: "text/plain" });
          const slow = r.checks.filter((c) => c.soft && /answers within/.test(c.what) && /slower/.test(c.detail ?? ""));
          for (const c of slow) info.annotations.push({ type: "slow", description: `${r.id} ${r.name}: ${c.detail}` });
        },
      });

      const file = resultFile(flow.sheet, flow.caseId);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, JSON.stringify(res, null, 2));
      await info.attach("result", { body: JSON.stringify(res, null, 2), contentType: "application/json" });

      if (res.status === "not run") test.skip(true, res.why ?? "not run");
      const bad = res.steps.flatMap((s) => s.checks.filter((c) => !c.ok && !c.soft).map((c) => `${s.id} ${s.name} — ${c.what}: ${c.detail}`));
      expect(bad, `failed checks:\n${bad.join("\n")}`).toEqual([]);
    });
  });
}
