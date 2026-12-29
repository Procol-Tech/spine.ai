import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { flowFromCapture } from "./toFlow.js";
import { loadCaptures, ROOT, saveFlow } from "./store.js";
import type { ApiCapture } from "./types.js";

/** Captures → flows, with each case's verdict, module, title and Expected Result from spine's sheet store. */
const DATA = join(ROOT, "prototype", "data");

export function caseFacts(sheet: string | undefined, caseId: string | undefined): { module?: string; expected?: string; verdict?: string; title?: string } {
  if (!caseId) return {};
  let c: any;
  try { c = (JSON.parse(readFileSync(join(DATA, "sheet-cases.json"), "utf8")).cases ?? []).find((x: any) => x.id === caseId && (!sheet || x.sheet === sheet)); } catch { /* no store */ }
  let verdict: string | undefined;
  try {
    const dir = join(DATA, "sheet-runs");
    for (const f of readdirSync(dir).filter((n) => n.endsWith(".json")).map((n) => join(dir, n)).sort((a, b) => b.localeCompare(a))) {
      const r = JSON.parse(readFileSync(f, "utf8"));
      if (sheet && r.sheet !== sheet) continue;
      const hit = (r.cases ?? []).find((x: any) => x.id === caseId);
      if (hit) { verdict = hit.status; break; }
    }
  } catch { /* no runs */ }
  return { module: c?.module, expected: c?.expected, title: c?.title, verdict };
}

export interface BuildLine { caseId: string; steps: number; calls: number; saved: boolean; why?: string; file: string }

export function buildFlows(o: { sheet?: string; cases?: string[]; force?: boolean; readsAll?: boolean } = {}): BuildLine[] {
  const out: BuildLine[] = [];
  for (const f of loadCaptures(o.sheet)) {
    const cap = JSON.parse(readFileSync(f, "utf8")) as ApiCapture;
    if (o.cases?.length && !o.cases.includes(String(cap.caseId))) continue;
    const facts = caseFacts(cap.sheet, cap.caseId);
    const flow = flowFromCapture(cap, { verdict: facts.verdict, expected: facts.expected, module: facts.module, keepReads: o.readsAll ? "all" : "touched" });
    if (facts.title) flow.title = facts.title;
    const r = saveFlow(flow, { force: o.force });
    out.push({ caseId: String(cap.caseId), steps: flow.steps.length, calls: cap.calls.length, saved: r.saved, why: r.why, file: r.file });
  }
  return out;
}
