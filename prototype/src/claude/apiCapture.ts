/**
 * API CAPTURE OF A BROWSER CASE (28 Dec 2026, Aanya: "if the user also wants the api automation of the same then he
 * should be able to do so").
 *
 * While the agent drives its Chrome, spine listens to every API call the page makes (one more CDP client — it never
 * clicks), plus the calls of the agent's own API tools (procol_request / vendor_request from its stream; make_po and
 * the rest once the tools log to SPINE_API_CAPTURE). At the end of the case the capture is saved to
 * data/api-captures/<sheet>/<case>.capture.json — tokens, cookies and authorization headers are never kept.
 * "procol test" turns a capture into an API flow (Playwright + Postman): routes/apiFlows.ts, npm run flows.
 *
 * Off: SPINE_API_CAPTURE_OFF=1. Nothing here can fail a case: any problem is one line in the server log.
 */
import { dirname, join } from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { SheetCase } from "../checks/sheetCases.js";

const SUITE = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "procol test");
const mod = (f: string) => import(pathToFileURL(join(SUITE, "src", "recorded", f)).href);

export interface CaseCapture {
  /** the file the procol tools append their own calls to (SPINE_API_CAPTURE) */
  toolLog: string;
  /** stop listening, save; returns a line for the page, or null */
  finish(stream: string[], streamAt: number[]): Promise<string | null>;
}

export async function startCaseCapture(endpoint: string, c: SheetCase, companyId: number, run: string, dir: string): Promise<CaseCapture | null> {
  if (process.env.SPINE_API_CAPTURE_OFF === "1") return null;
  try {
    const t0 = Date.now();
    const { startCapture } = await mod("capture.ts");
    const live = await startCapture(endpoint, { sheet: c.sheet, caseId: c.id, title: c.title, companyId, run }, (l: string) => console.log(l));
    const toolLog = join(dir, `${c.id.replace(/[^\w.-]/g, "_")}-${t0}.api-tools.jsonl`);
    return {
      toolLog,
      async finish(stream, streamAt) {
        try {
          const cap = await live.stop();
          const { callsFromAgentStream, callsFromToolLog, mergeCalls } = await mod("capture.ts");
          const { saveCapture } = await mod("store.ts");
          // the tools' own log when they wrote one (every call, timed); else what the stream shows of them
          const tools = existsSync(toolLog)
            ? callsFromToolLog(readFileSync(toolLog, "utf8"), t0)
            : callsFromAgentStream(stream, (i: number) => (streamAt[i] ?? t0) - t0);
          const all = mergeCalls(cap, tools);
          if (!all.calls.length) return null;
          saveCapture(all);
          const writes = all.calls.filter((x: { method: string }) => x.method !== "GET").length;
          return `» Recorded ${all.calls.length} API calls (${writes} changes) — this case can now run as an API test (sheet → API).`;
        } catch (e) {
          console.log(`[api capture] ${c.id}: not saved — ${(e as Error).message.split("\n")[0]}`);
          return null;
        }
      },
    };
  } catch (e) {
    console.log(`[api capture] ${c.id}: not started — ${(e as Error).message.split("\n")[0]}`);
    return null;
  }
}
