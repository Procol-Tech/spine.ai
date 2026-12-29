import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Actor, ApiCapture, ApiFlow } from "./types.js";

/**
 * Where recorded flows live, and how a run signs in.
 *  - captures: prototype/data/api-captures/<sheet>/<case>.capture.json   (raw: bodies included — never committed)
 *  - flows:    procol test/flows/<sheet>/<case>.flow.json                 (FLOWS_DIR overrides; git-ignored: they hold
 *              company data, and this repository is public)
 */
const here = dirname(fileURLToPath(import.meta.url));
export const SUITE = join(here, "..", "..");
export const ROOT = join(SUITE, "..");
export const FLOWS_DIR = process.env.FLOWS_DIR || join(SUITE, "flows");
export const CAPTURES_DIR = process.env.API_CAPTURES_DIR || join(ROOT, "prototype", "data", "api-captures");
/** where each case's API result lands (spine reads it) */
export const RESULTS_DIR = process.env.FLOW_RESULTS_DIR || join(SUITE, "reports", "recorded");
export function resultFile(sheet: string | undefined, caseId: string | undefined): string {
  return join(RESULTS_DIR, safeName(sheet ?? "recorded"), `${safeName(caseId ?? "flow")}.result.json`);
}

export const safeName = (s: string) => s.replace(/[^\w.-]+/g, "_").slice(0, 80) || "x";

export function captureFile(sheet: string | undefined, caseId: string | undefined): string {
  return join(CAPTURES_DIR, safeName(sheet ?? "unsorted"), `${safeName(caseId ?? "case")}.capture.json`);
}
export function flowFile(sheet: string | undefined, caseId: string | undefined): string {
  return join(FLOWS_DIR, safeName(sheet ?? "recorded"), `${safeName(caseId ?? "flow")}.flow.json`);
}

export function saveCapture(cap: ApiCapture): string {
  const f = captureFile(cap.sheet, cap.caseId);
  mkdirSync(dirname(f), { recursive: true });
  writeFileSync(f, JSON.stringify(cap));
  return f;
}

/** A flow a person reviewed is never overwritten by a new recording (they edited its checks). */
export function saveFlow(flow: ApiFlow, opts: { force?: boolean } = {}): { file: string; saved: boolean; why?: string } {
  const f = flowFile(flow.sheet, flow.caseId);
  if (!opts.force && existsSync(f)) {
    try {
      const old = JSON.parse(readFileSync(f, "utf8")) as ApiFlow;
      if (old.review === "reviewed") return { file: f, saved: false, why: "the saved flow was reviewed by a person; pass force to replace it" };
    } catch { /* unreadable: replace */ }
  }
  mkdirSync(dirname(f), { recursive: true });
  writeFileSync(f, JSON.stringify(flow, null, 2));
  return { file: f, saved: true };
}

function walk(dir: string, ext: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p, ext) : n.endsWith(ext) ? [p] : [];
  });
}

/** Flows to run: FLOW_SHEET=<sheet id>, FLOW_CASES=S1,PO-01 narrow it. */
export function loadFlows(f: { sheet?: string; cases?: string[]; dir?: string } = {}): ApiFlow[] {
  const dir = f.dir ?? FLOWS_DIR;
  const root = f.sheet ? join(dir, safeName(f.sheet)) : dir;
  const want = f.cases?.length ? new Set(f.cases) : null;
  return walk(root, ".flow.json")
    .map((p) => { try { return JSON.parse(readFileSync(p, "utf8")) as ApiFlow; } catch { return null; } })
    .filter((x): x is ApiFlow => !!x && x.kind === "api-flow" && (!want || want.has(String(x.caseId))))
    .sort((a, b) => `${a.sheet}/${a.module}/${a.caseId}`.localeCompare(`${b.sheet}/${b.module}/${b.caseId}`, undefined, { numeric: true }));
}

export function loadCaptures(sheet?: string): string[] {
  return walk(sheet ? join(CAPTURES_DIR, safeName(sheet)) : CAPTURES_DIR, ".capture.json");
}

/** FLOW_VAR_<name>=value → { name: value } */
export function envVars(env = process.env): Record<string, string> {
  return Object.fromEntries(Object.entries(env).filter(([k, v]) => k.startsWith("FLOW_VAR_") && v !== undefined).map(([k, v]) => [k.slice(9), v as string]));
}
/** FLOW_HOST_<NAME>=https://… → { name: … } */
export function envHosts(env = process.env): Record<string, string> {
  return Object.fromEntries(Object.entries(env).filter(([k, v]) => k.startsWith("FLOW_HOST_") && v).map(([k, v]) => [k.slice(10).toLowerCase(), String(v).replace(/\/+$/, "")]));
}

/**
 * Sign-in per actor, cached for the run:
 *  1. FLOW_<ACTOR>_ACCESS_TOKEN (+ FLOW_<ACTOR>_LIGHTSPEED_TOKEN, FLOW_<ACTOR>_APP_VERSION) — CI secrets;
 *  2. else scripts/flow-auth.ts with spine's tsx — the company's live session / the QA vendor's sign-in (DB, VPN).
 */
export function authProvider(companyId: number | undefined, need: Actor[] = ["buyer"], env = process.env): (actor: Actor) => Promise<Record<string, string>> {
  const want = [...new Set(need.map((x) => (x === "unknown" ? "buyer" : x)))].join(",") || "buyer";
  const cache = new Map<string, Record<string, string>>();
  let helper: Record<string, any> | null = null;
  return async (actor: Actor) => {
    const a = actor === "unknown" ? "buyer" : actor;
    if (cache.has(a)) return cache.get(a)!;
    const A = a.toUpperCase();
    if (env[`FLOW_${A}_ACCESS_TOKEN`]) {
      const h: Record<string, string> = { "access-token": env[`FLOW_${A}_ACCESS_TOKEN`]! };
      h["lightspeed-token"] = env[`FLOW_${A}_LIGHTSPEED_TOKEN`] ?? Buffer.from(JSON.stringify({ "device-type": "web-console", uuid: Math.random().toString(36).slice(2, 12) })).toString("base64");
      if (env[`FLOW_${A}_APP_VERSION`]) h["app-version"] = env[`FLOW_${A}_APP_VERSION`]!;
      cache.set(a, h);
      return h;
    }
    if (!companyId) throw new Error(`no company on the flow and no FLOW_${A}_ACCESS_TOKEN`);
    if (!helper || !helper[a]) {
      const tsx = join(ROOT, "prototype", "node_modules", ".bin", "tsx");
      if (!existsSync(tsx)) throw new Error(`set FLOW_${A}_ACCESS_TOKEN (spine's tsx is not here to sign in from the database)`);
      const r = spawnSync(tsx, [join(SUITE, "scripts", "flow-auth.ts"), String(companyId), helper ? a : want], { cwd: join(ROOT, "prototype"), encoding: "utf8", timeout: 180_000, env: { ...env } });
      const lastLine = String(r.stdout ?? "").trim().split("\n").pop() ?? "";
      try { helper = { ...(helper ?? {}), ...JSON.parse(lastLine) }; } catch { throw new Error(`the sign-in helper gave no answer (${String(r.stderr ?? "").trim().split("\n").pop()?.slice(0, 200) ?? r.status})`); }
    }
    const h = helper![a];
    if (!h) throw new Error(helper!.errors?.[a] ?? `no ${a} sign-in`);
    // drop empty values (a client with no app-version)
    const clean = Object.fromEntries(Object.entries(h as Record<string, string>).filter(([, v]) => v));
    cache.set(a, clean);
    return clean;
  };
}
