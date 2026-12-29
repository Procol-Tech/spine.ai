import type { ApiFlow, FlowStep } from "./types.js";

/**
 * FLOWS → POSTMAN (collection v2.1 + environment). Built from the same flow files as the Playwright run, so a person
 * can open the case in Postman (or run it with newman) and see the same requests and the same checks.
 *
 *  folder per module → folder per case → one request per step, named "<case> · s01 Create the event"
 *  collection pre-request: signs each request in as its actor (buyer / vendor) from the environment:
 *    <actor>_access_token (a ready header) — or — <actor>_session + the app's key/secret (built like the console does)
 *  per request tests: status · response contract (jsonSchema) · data checks · captures → collection variables
 *  a failed step jumps to the next case (newman keeps going), never to the next step of the same case.
 *
 * The environment carries no secret unless `secrets` is given (the caller decides; never committed).
 */

export interface PostmanOptions {
  name?: string;
  /** fill these into the environment (local use only) */
  secrets?: Partial<Record<"console_key" | "console_secret" | "agribid_key" | "agribid_secret" | "buyer_session" | "vendor_session" | "buyer_access_token" | "vendor_access_token", string>>;
}

const AUTH_SCRIPT = `// Signs the request in as its actor (header x-flow-actor), the way the Procol console / vendor app does.
const actor = (pm.request.headers.get('x-flow-actor') || 'buyer') === 'vendor' ? 'vendor' : 'buyer';
pm.request.headers.remove('x-flow-actor');
const cryptoJs = require('crypto-js');
const b64 = (s) => cryptoJs.enc.Base64.stringify(cryptoJs.enc.Utf8.parse(s));
let token = pm.environment.get(actor + '_access_token');
if (!token) {
  const session = pm.environment.get(actor + '_session');
  const app = actor === 'vendor' ? 'agribid' : 'console';
  if (session) token = b64(pm.environment.get(app + '_key') + ':' + pm.environment.get(app + '_secret') + ':' + session);
}
if (token) pm.request.headers.upsert({ key: 'access-token', value: token });
else console.warn('No sign-in for the ' + actor + ': set ' + actor + '_access_token or ' + actor + '_session in the environment');
pm.request.headers.upsert({ key: 'lightspeed-token', value: b64(JSON.stringify({ 'device-type': 'web-console', uuid: Math.random().toString(36).slice(2, 12) })) });
const av = pm.environment.get(actor + '_app_version');
if (av) pm.request.headers.upsert({ key: 'app-version', value: av });`;

const HELPERS = `const get = (o, p) => (p ? String(p).split('.').reduce((a, k) => (a == null ? undefined : a[k]), o) : o);
const fillv = (v) => (typeof v === 'string' ? pm.variables.replaceIn(v) : v === undefined ? v : JSON.parse(pm.variables.replaceIn(JSON.stringify(v))));
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b) || (a !== null && typeof a !== 'object' && String(a) === String(b));
let body; try { body = pm.response.json(); } catch (e) { body = undefined; }
let failed = false;
const check = (name, fn) => { try { fn(); pm.test(name, () => {}); } catch (e) { failed = true; pm.test(name, () => { throw e; }); } };`;

const lines = (s: string) => s.split("\n");
const js = (v: unknown) => JSON.stringify(v);

function testScript(s: FlowStep, nextCase: string | null): string[] {
  const out: string[] = [HELPERS];
  out.push(`check(${js(`status ${s.expect.status.join("/")}`)}, () => pm.expect(${js(s.expect.status)}).to.include(pm.response.code));`);
  out.push(`const statusOk = ${js(s.expect.status)}.includes(pm.response.code);`);
  out.push("if (statusOk) {");
  if (s.expect.schema) out.push(`  check('response contract (schema)', () => pm.response.to.have.jsonSchema(${js(s.expect.schema)}));`);
  for (const f of s.expect.fields ?? []) {
    const name = `${f.from}: ${f.why}`;
    const v = js(f.value ?? null);
    const assert =
      f.op === "equals" ? `pm.expect(eq(get(body, ${js(f.path)}), fillv(${v})), ${js(f.path)} + ' is ' + JSON.stringify(get(body, ${js(f.path)})) + ', expected ' + JSON.stringify(fillv(${v}))).to.be.true`
      : f.op === "exists" ? `pm.expect(get(body, ${js(f.path)})).to.not.be.oneOf([undefined, null])`
      : f.op === "notEmpty" ? `pm.expect(get(body, ${js(f.path)})).to.not.be.oneOf([undefined, null, ''])`
      : f.op === "oneOf" ? `pm.expect(fillv(${v}).some((x) => eq(x, get(body, ${js(f.path)})))).to.be.true`
      : f.op === "matches" ? `pm.expect(String(get(body, ${js(f.path)}))).to.match(new RegExp(${v}))`
      : f.op === "gte" ? `pm.expect(get(body, ${js(f.path)})).to.be.at.least(Number(${v}))`
      : f.op === "lte" ? `pm.expect(get(body, ${js(f.path)})).to.be.at.most(Number(${v}))`
      : `pm.expect(typeof get(body, ${js(f.path)})).to.eql(${v})`;
    out.push(`  check(${js(name)}, () => ${assert});`);
  }
  for (const [name, path] of Object.entries(s.capture ?? {})) {
    out.push(`  check(${js(`capture {{${name}}}`)}, () => { const v = get(body, ${js(path)}); pm.expect(v, ${js(path)} + ' is missing').to.not.be.oneOf([undefined, null, '']); pm.collectionVariables.set(${js(name)}, v); });`);
  }
  out.push("}");
  if (s.expect.maxMs) out.push(`if (pm.response.responseTime > ${s.expect.maxMs}) console.warn(${js(`${s.id} took longer than ${s.expect.maxMs} ms: `)} + pm.response.responseTime + ' ms');`);
  const stops = !s.optional;
  if (stops) out.push(`if (failed) pm.execution.setNextRequest(${js(nextCase)}); // the rest of this case needs this step`);
  return lines(out.join("\n"));
}

function requestItem(f: ApiFlow, step: FlowStep, nextCase: string | null, first: boolean): any {
  // Postman's own {{$timestamp}} changes every time it is read: the case's one stamp (run_stamp) keeps the title sent
  // and the title checked the same
  const s: FlowStep = JSON.parse(JSON.stringify(step).replace(/\{\{\$timestamp\}\}/g, "{{run_stamp}}"));
  const name = `${f.caseId ?? f.id} · ${s.id} ${s.name}`;
  const url = s.url;
  const body = s.body;
  const header = [...Object.entries(s.headers ?? {}).map(([key, value]) => ({ key, value })), { key: "x-flow-actor", value: s.actor }];
  if (body !== undefined && !header.some((h) => /^content-type$/i.test(h.key))) header.push({ key: "content-type", value: "application/json" });
  const event: any[] = [{ listen: "test", script: { type: "text/javascript", exec: testScript(s, nextCase) } }];
  if (first) {
    // the case starts clean: its variables from the environment (FLOW vars) or the recorded defaults, a fresh stamp
    const pre = [`pm.collectionVariables.set('run_stamp', String(Date.now()).slice(-9));`,
      ...Object.entries(f.vars).map(([k, v]) => `pm.collectionVariables.set(${js(k)}, pm.environment.get(${js(k)}) ?? ${js(v)});`)];
    event.unshift({ listen: "prerequest", script: { type: "text/javascript", exec: pre } });
  }
  return {
    name,
    event,
    request: {
      method: s.method,
      header,
      url,
      ...(body !== undefined ? { body: { mode: "raw", raw: JSON.stringify(body, null, 2), options: { raw: { language: "json" } } } } : {}),
      description: [s.kind === "read" ? "Read" : "Write", s.optional ? "(optional check)" : "", s.recorded ? `— the browser run got ${s.recorded.status}${s.recorded.ms ? ` in ${s.recorded.ms} ms` : ""}` : ""].filter(Boolean).join(" "),
    },
  };
}

export function toPostman(flows: ApiFlow[], o: PostmanOptions = {}): { collection: any; environment: any; skipped: string[] } {
  const skipped: string[] = [];
  const runnable = flows.map((f) => ({ f, steps: f.steps.filter((s) => { if (s.placeholder) skipped.push(`${f.caseId} ${s.id}: ${s.name} (agent tool)`); return !s.placeholder && s.method !== "TOOL"; }) })).filter((x) => x.steps.length);
  const firstOf = runnable.map((x) => `${x.f.caseId ?? x.f.id} · ${x.steps[0].id} ${x.steps[0].name}`);
  const modules = new Map<string, any[]>();
  runnable.forEach(({ f, steps }, i) => {
    const next = firstOf[i + 1] ?? null;
    const folder = {
      name: `${f.caseId ?? ""} ${f.title}`.trim(),
      description: [f.expected ? `Expected: ${f.expected}` : "", ...f.notes.map((n) => `Note: ${n}`), f.review === "generated" ? "Generated from a browser run — review the checks before trusting a verdict." : ""].filter(Boolean).join("\n"),
      item: steps.map((s, j) => requestItem(f, s, next, j === 0)),
    };
    const m = f.module ?? f.sheet ?? "Recorded";
    if (!modules.has(m)) modules.set(m, []);
    modules.get(m)!.push(folder);
  });
  const hosts: Record<string, string> = {};
  for (const f of flows) for (const [k, v] of Object.entries(f.hosts)) if (!(k in hosts) && v) hosts[k] = v;
  const name = o.name ?? `Procol API — ${flows[0]?.sheet ?? "recorded flows"}`;
  const collection = {
    info: { name, schema: "https://schema.getpostman.com/json/collection/v2.1.0/collection.json", description: `Built by spine from browser runs of the sheet's cases (${new Date().toISOString().slice(0, 10)}). Same flows as the Playwright API run (procol test/tests/recorded).` },
    event: [{ listen: "prerequest", script: { type: "text/javascript", exec: lines(AUTH_SCRIPT) } }],
    variable: [],
    item: [...modules.entries()].map(([m, item]) => ({ name: m, item })),
  };
  const sec = o.secrets ?? {};
  const environment = {
    name: `${name} — environment`,
    values: [
      ...Object.entries(hosts).map(([k, v]) => ({ key: k, value: v, type: "default", enabled: true })),
      ...(["console_key", "console_secret", "agribid_key", "agribid_secret", "buyer_session", "vendor_session", "buyer_access_token", "vendor_access_token"] as const)
        .map((k) => ({ key: k, value: sec[k] ?? "", type: "secret", enabled: true })),
      { key: "buyer_app_version", value: "", type: "default", enabled: true },
      { key: "vendor_app_version", value: "", type: "default", enabled: true },
    ],
    _postman_variable_scope: "environment",
  };
  return { collection, environment, skipped };
}
