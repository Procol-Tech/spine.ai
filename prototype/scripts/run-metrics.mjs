// spine.ai run metrics (23 Dec 2026, Aanya: "metrics … how fast, for all clients for all features, how many bugs it
// reproduces"). One row per case run from data/sheet-runs/*.json (every sheet, typed-case and whole-sheet run).
// Counting rules:
//  - feature: the case's module sorted into a P2P feature by its words (the title when the module says nothing, as
//    "Typed" does); the module stays in `module`.
//  - minutes: the case's own run time; 0 (an imported result) is left empty, never counted as fast.
//  - bug: the bug row the run filed. Known = it reproduces a bug the team already wrote down: a "[R_123]" sheet row
//    in its title, or a case that names a "known bug". Anything else is new. bug_key counts one bug once.
//  - hold_up: why a "Couldn't tell" / "Partly checked" run did not reach a verdict, read from its own words.
// Run: node scripts/run-metrics.mjs <out.json>
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const DATA = join(HERE, "..", "data", "sheet-runs");
const out = process.argv[2] ?? "run-metrics.json";

const names = { 900004: "Jindal Redesign (p2p-v4 preview)", 54986: "Jindal sandbox" };
try { for (const a of JSON.parse(readFileSync(join(HERE, "..", "config", "qa-workspaces.json"), "utf8")).approved ?? []) names[a.companyId] = String(a.name).replace(/\s*\(UAT\)\s*$/, ""); } catch { /* ids only */ }

const RULES = [
  [/design|non-functional|accessib|announced with/i, "Design & accessibility"],
  [/\bGRN\b|\bSES\b|goods receipt|receiv/i, "GRN / SES"],
  [/\bASN\b|shipp|shipment/i, "Shipment (ASN)"],
  [/\bQAN\b|inspect|\bIRs?\b|rework|waive|offer(ing)?\b/i, "Inspection (IR / QAN)"],
  [/\bclos/i, "PO closing"],
  [/award/i, "Awarding"],
  [/\bbids?\b|quote|surrogate|revis|revert|revoke|regret|reject/i, "Bidding"],
  [/invoice|document match|\bdisplay\b|upload|DM_|\b[KVJ]\d? ·/i, "Invoice & document match"],
  [/requisitions? to po/i, "PR → event → PO flow"],
  [/\bpr\b|requisition/i, "Purchase requisition"],
  [/event|\brfq\b|\brfx\b|auction|line items|participants|terms|publish|status badge|e-?mail|sourcing|set-up/i, "Sourcing events (RFQ)"],
  [/\bpo\b|purchase ?order/i, "Purchase order"],
];
const sort = (s) => (RULES.find(([re]) => re.test(s ?? "")) ?? [null, "Other"])[1];
const featureOf = (module, title) => {
  const m = /^(typed|other|)$/i.test(String(module ?? "").trim()) ? "Other" : sort(module);
  return m === "Other" ? sort(title) : m;
};
const holdUp = (status, why) => {
  if (!/couldn't tell|partly/i.test(status)) return "";
  const w = String(why ?? "");
  if (/case limit|minute limit|time limit|all its \d+ moves|max.?turns|out of time/i.test(w)) return "Hit the time limit";
  if (/procol crashed|oops! something broke|error page|answered 5\d\d|internal server error/i.test(w)) return "Procol error page";
  if (/did not answer|network|504|50[23]|slow|hung|timed? ?out|environment/i.test(w)) return "Procol slow or down";
  if (/not covered|could not be checked|read-back|only part/i.test(w)) return "Part of it not checkable";
  if (/froze|watchdog|tools did not start|browser could not start|could not sign in|automation|spine's|ended without a result/i.test(w)) return "Automation stuck";
  if (/was stopped|stopped by|you stopped/i.test(w)) return "Stopped by hand";
  if (/blank statuses|no create ir|start state|no record|could not build|missing/i.test(w)) return "Start record not ready";
  if (/question|which behaviour|unclear|spec/i.test(w)) return "Needs a person's answer";
  return "Other";
};
const ist = (iso) => new Date(new Date(iso).getTime() + 5.5 * 3600e3).toISOString().slice(0, 10);

const rows = [];
for (const f of readdirSync(DATA).filter((x) => x.endsWith(".json")).sort()) {
  let r; try { r = JSON.parse(readFileSync(join(DATA, f), "utf8")); } catch { continue; }
  for (const c of r.cases ?? []) {
    const text = JSON.stringify([c.title, c.case?.steps, c.case?.expected]);
    const rid = c.bug?.title?.match(/^\[(R_\d+)\]/)?.[1];
    const known = !!c.bug && (!!rid || /known bug/i.test(text));
    rows.push({
      run: r.id, day: ist(c.startedAt ?? r.startedAt), company: r.companyId, client: names[r.companyId] ?? `Company ${r.companyId}`,
      feature: featureOf(c.module, c.title), module: c.module ?? "", case_id: c.id, title: c.title ?? "",
      kind: c.layer === "api" ? "API" : "Browser", status: c.status,
      minutes: c.ms > 0 ? Math.round(c.ms / 600) / 100 : null,
      bug: c.bug?.title ?? "", bug_kind: c.bug ? (known ? "Known, reproduced" : "New") : "",
      bug_key: c.bug ? `${r.companyId}:${rid ?? (/known bug #(\d+)/i.exec(text)?.[1] ? `KB${/known bug #(\d+)/i.exec(text)[1]}` : c.id)}` : "",
      hold_up: holdUp(c.status, c.why), turns: c.agent?.turns ?? null,
    });
  }
}
rows.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
const code = readFileSync(fileURLToPath(import.meta.url), "utf8");
writeFileSync(out, JSON.stringify({ rows, meta: [
  { label: "run-metrics.mjs", value: code, type: "code", lang: "javascript" },
  { label: "Input", value: `prototype/data/sheet-runs/*.json (${readdirSync(DATA).filter((x) => x.endsWith(".json")).length} runs)` },
] }));
console.log(rows.length, "rows →", out);
