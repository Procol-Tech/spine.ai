import type { APIRequestContext } from "playwright-core";
import type { Actor, ApiFlow, CheckResult, FlowResult, FlowStep, StepResult } from "./types.js";
import { fill, getPath, parseLoose } from "./json.js";
import { checkField, validateSchema } from "./schema.js";

/**
 * RUN A FLOW — one recorded case as an API test.
 *
 * Every step: send → status (hard: a wrong status stops the flow, unless the step is an optional read) →
 * response contract (schema) → data checks (saved as sent, read back, states) → captures for the next steps →
 * DB checks → time budget (a warning unless strict). A check that fails marks the case failed but the flow goes on
 * while it still can, so one run shows every problem.
 *
 * No Playwright-test import here: the spec, the CLI and spine all call this. `step` lets the spec wrap each step
 * in test.step so the HTML/JUnit reports read as the journey.
 */

export interface RunFlowOptions {
  request: APIRequestContext;
  /** sign-in headers for one actor (access-token, lightspeed-token, app-version) */
  auth: (actor: Actor) => Promise<Record<string, string>>;
  /** extra / overriding variables (FLOW_VAR_<name> from the environment are added by the caller) */
  vars?: Record<string, unknown>;
  hosts?: Record<string, string>;
  /** read-only SQL, for db checks; absent → db checks are reported as not run */
  db?: (sql: string, params: unknown[]) => Promise<any[]>;
  strictTime?: boolean;
  step?: <T>(name: string, fn: () => Promise<T>) => Promise<T>;
  onStep?: (r: StepResult) => void;
  timeoutMs?: number;
  /** a read whose data checks fail is read again (every 2 s) for up to this long — Procol's automations (Release PO,
   *  sync to the vendor copy) land a few seconds after the call that started them. Default FLOW_READ_WAIT_MS or 20 s. */
  readWaitMs?: number;
}

/** A curl that reproduces the step, with the sign-in left as shell variables (never the token itself). */
export function curlOf(method: string, url: string, headers: Record<string, string>, body: unknown, actor: Actor): string {
  const A = actor.toUpperCase();
  const h = Object.entries(headers).map(([k, v]) => {
    if (/^access-token$/i.test(k)) return `-H 'access-token: $${A}_ACCESS_TOKEN'`;
    if (/token|authori|cookie/i.test(k)) return `-H '${k}: $${A}_${k.replace(/\W+/g, "_").toUpperCase()}'`;
    return `-H '${k}: ${String(v).replace(/'/g, "'\\''")}'`;
  });
  const data = body === undefined || body === null ? "" : ` \\\n  --data '${JSON.stringify(body).replace(/'/g, "'\\''")}'`;
  return `curl -sS -X ${method} "${url}" \\\n  ${h.join(" \\\n  ")}${data}`;
}

export async function runFlow(flow: ApiFlow, o: RunFlowOptions): Promise<FlowResult> {
  const t0 = Date.now();
  const startedAt = new Date().toISOString();
  const wrap = o.step ?? (async <T>(_n: string, fn: () => Promise<T>) => fn());
  const hosts: Record<string, string> = { ...flow.hosts, ...o.hosts };
  const vars: Record<string, unknown> = { ...flow.vars, ...o.vars, $timestamp: String(Date.now()).slice(-9) };
  const results: StepResult[] = [];
  let stopped: string | null = null;
  let failed = false;

  const empty = Object.entries(hosts).filter(([k, v]) => !v && flow.steps.some((s) => s.url.includes(`{{${k}}}`)));
  if (empty.length) {
    return { flow: flow.id, caseId: flow.caseId, title: flow.title, status: "not run", why: `No address for ${empty.map(([k]) => k).join(", ")}: set FLOW_HOST_${empty[0][0].toUpperCase()}.`, startedAt, ms: 0, steps: [] };
  }

  for (const s of flow.steps) {
    const title = `${s.id} ${s.name}${s.actor !== "buyer" ? ` (${s.actor})` : ""}`;
    if (stopped) {
      const r: StepResult = { id: s.id, name: s.name, status: "skipped", checks: [], why: stopped };
      results.push(r);
      o.onStep?.(r);
      continue;
    }
    const r = await wrap(title, async () => {
      let res = await runStep(s, flow, o, hosts, vars);
      // a read that answered but does not show the data yet: give the app's automations a moment, then read again
      const wait = o.readWaitMs ?? (Number(process.env.FLOW_READ_WAIT_MS) || 20_000);
      const until = Date.now() + wait;
      let tries = 1;
      while (s.kind === "read" && res.status === "failed" && res.checks.some((c) => /^status/.test(c.what) && c.ok) && !res.why?.startsWith("stop:") && Date.now() < until) {
        await new Promise((r2) => setTimeout(r2, 2_000));
        res = await runStep(s, flow, o, hosts, vars);
        tries++;
      }
      if (tries > 1) res.checks.push({ what: "read again", ok: true, soft: true, detail: `read ${tries} times over ${Math.round((Date.now() - until + wait) / 1000)} s${res.status === "passed" ? " — the data landed after a moment" : " — still not there"}` });
      return res;
    });
    results.push(r);
    o.onStep?.(r);
    if (r.status === "failed") {
      failed = true;
      if (!s.optional && (r.why?.startsWith("stop:") || r.checks.some((c) => !c.ok && !c.soft && /^status|^capture|^needs/.test(c.what)))) stopped = `not run: ${s.id} ${s.name} failed before it`;
    }
    if (r.why?.startsWith("stop:")) r.why = r.why.slice(5).trim();
  }
  const placeholders = results.filter((r) => r.status === "skipped" && /agent tool/.test(r.why ?? "")).length;
  return {
    flow: flow.id, caseId: flow.caseId, title: flow.title,
    status: failed ? "failed" : "passed",
    ...(placeholders ? { why: `${placeholders} step(s) were done by an agent tool in the browser run and were not repeated.` } : {}),
    startedAt, ms: Date.now() - t0, steps: results,
  };
}

async function runStep(s: FlowStep, flow: ApiFlow, o: RunFlowOptions, hosts: Record<string, string>, vars: Record<string, unknown>): Promise<StepResult> {
  const checks: CheckResult[] = [];
  if (s.placeholder) return { id: s.id, name: s.name, status: "skipped", checks, why: `Done by an agent tool in the browser run (${s.recorded?.tool ?? "tool"}); not repeated here. ${s.placeholder}` };
  const missing: string[] = [];
  const env = { ...hosts, ...vars };
  const url = String(fill(s.url, env, (m) => missing.push(m)));
  const body = s.body === undefined ? undefined : fill(s.body, env, (m) => missing.push(m));
  if (missing.length) {
    const why = `needs ${[...new Set(missing)].map((m) => `{{${m}}}`).join(", ")}, which no earlier step gave (set FLOW_VAR_${missing[0]})`;
    return { id: s.id, name: s.name, status: "failed", checks: [{ what: "needs variables", ok: false, detail: why }], why: `stop: ${why}` };
  }
  let auth: Record<string, string>;
  try { auth = await o.auth(s.actor === "unknown" ? "buyer" : s.actor); }
  catch (e) { return { id: s.id, name: s.name, status: "failed", checks: [{ what: "sign-in", ok: false, detail: (e as Error).message }], why: `stop: could not sign in as the ${s.actor}: ${(e as Error).message}` }; }
  const headers: Record<string, string> = { ...(s.headers ?? {}), ...auth };
  if (body !== undefined && !Object.keys(headers).some((k) => /^content-type$/i.test(k))) headers["content-type"] = "application/json";
  const curl = curlOf(s.method, url, headers, body, s.actor);

  const t = Date.now();
  let status = 0, text = "";
  try {
    const res = await o.request.fetch(url, { method: s.method, headers, ...(body !== undefined ? { data: body as any } : {}), failOnStatusCode: false, timeout: o.timeoutMs ?? 90_000 });
    status = res.status();
    text = await res.text().catch(() => "");
  } catch (e) {
    return { id: s.id, name: s.name, status: "failed", ms: Date.now() - t, curl, checks: [{ what: "status", ok: false, detail: `no answer: ${(e as Error).message.split("\n")[0]}` }], why: `stop: no answer from ${url.split("?")[0]}` };
  }
  const ms = Date.now() - t;
  const data = parseLoose(text);

  const okStatus = s.expect.status.includes(status);
  checks.push({ what: `status ${s.expect.status.join("/")}`, ok: okStatus, detail: okStatus ? `${status}` : `got ${status}: ${String(typeof data === "object" ? JSON.stringify((data as any)?.error ?? (data as any)?.message ?? data) : data).slice(0, 300)}` });
  if (okStatus) {
    if (s.expect.schema) {
      const errs = validateSchema(data, s.expect.schema);
      checks.push({ what: "response contract (schema)", ok: !errs.length, detail: errs.length ? errs.slice(0, 6).join("; ") + (errs.length > 6 ? ` (+${errs.length - 6} more)` : "") : "every field has the type the recorded answer had" });
    }
    for (const f of s.expect.fields ?? []) {
      const want = { ...f, value: fill(f.value, env) };
      const bad = checkField(data, want);
      checks.push({ what: `${f.from}: ${f.why}`, ok: !bad, detail: bad ?? `${f.path} = ${JSON.stringify(getPath(data, f.path))?.slice(0, 80)}` });
    }
    for (const [name, path] of Object.entries(s.capture ?? {})) {
      const v = getPath(data, path);
      const ok = v !== undefined && v !== null && v !== "";
      if (ok) vars[name] = v;
      checks.push({ what: `capture {{${name}}}`, ok, detail: ok ? `${path} = ${String(v).slice(0, 60)}` : `${path} is missing in the answer, so later steps cannot use it` });
    }
    for (const d of s.db ?? []) {
      if (!o.db) { checks.push({ what: `db: ${d.name}`, ok: true, soft: true, detail: "not run: no database connection (DATABASE_URL)" }); continue; }
      try {
        const rows = await o.db(d.sql, (fill(d.params ?? [], { ...hosts, ...vars }) as unknown[]));
        const errs: string[] = [];
        if (d.expect.minRows !== undefined && rows.length < d.expect.minRows) errs.push(`${rows.length} row(s), expected at least ${d.expect.minRows}`);
        if (d.expect.maxRows !== undefined && rows.length > d.expect.maxRows) errs.push(`${rows.length} row(s), expected at most ${d.expect.maxRows}`);
        for (const f of d.expect.fields ?? []) { const bad = checkField(rows[0], { ...f, value: fill(f.value, { ...hosts, ...vars }) }); if (bad) errs.push(bad); }
        checks.push({ what: `db: ${d.name}`, ok: !errs.length, detail: errs.join("; ") || `${rows.length} row(s) as expected` });
      } catch (e) { checks.push({ what: `db: ${d.name}`, ok: false, detail: (e as Error).message.split("\n")[0] }); }
    }
  }
  if (s.expect.maxMs) {
    const ok = ms <= s.expect.maxMs;
    checks.push({ what: `answers within ${s.expect.maxMs} ms`, ok: ok || !o.strictTime, soft: !o.strictTime, detail: `${ms} ms${ok ? "" : ` — slower than the budget${s.recorded?.ms ? ` (the browser run: ${s.recorded.ms} ms)` : ""}`}` });
  }
  const hardFail = checks.some((c) => !c.ok && !c.soft);
  return { id: s.id, name: s.name, status: hardFail ? "failed" : "passed", httpStatus: status, ms, checks, curl, ...(hardFail ? { why: checks.filter((c) => !c.ok && !c.soft).map((c) => `${c.what}: ${c.detail}`).join(" · ").slice(0, 600) } : {}) };
}
