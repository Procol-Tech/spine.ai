import type { ApiCapture, ApiFlow, CapturedCall, FieldCheck, FlowStep } from "./types.js";
import { getPath, leaves, parseLoose, same } from "./json.js";
import { inferSchema } from "./schema.js";

/**
 * CAPTURE → FLOW. Turns everything a browser run sent into the short list of calls that make the case, with:
 *  - ids chained: a value a later call sends that an earlier answer gave becomes {{variable}} + a capture;
 *  - an id nothing earlier gave (a record the case opened by its link) becomes a variable with the recorded value
 *    as its default, so a run can point it at a fresh record (FLOW_VAR_<name>);
 *  - unique titles ("QA … 92539511") made fresh per run with {{$timestamp}};
 *  - data checks: status, the response contract (schema), the app saved what was sent, a later read shows it too,
 *    the state fields the run saw, and a time budget.
 * Screen chatter (config, preferences, counters, polling) is dropped unless it supplies an id that is used.
 */

export interface ToFlowOptions {
  /** the case's verdict in the browser run (Pass / Fail / …): recorded states are only trusted as expected from a Pass */
  verdict?: string;
  expected?: string;
  module?: string;
  /** "touched" (default): reads that supply an id or read back a record this run touched · "all": every non-chatter read */
  keepReads?: "touched" | "all";
}

const CHATTER = /server_current_time|dashboard_configuration|pending_tasks|filters_schema|user_preferences|tabs_status|\/config\/?(\?|$)|\/configs?\b|notification|unread|feature_flag|features\b|translation|\/me\/?(\?|$)|whoami|heartbeat|\/ping\b|health|pusher|socket|count(s)?\/?(\?|$)|badge|announcement|tour|onboarding_status|recent_search|current_user|permissions\/?(\?|$)/i;
const QUERY_POST = /filter|search|list\b|_list|options|count|preview|lookup|suggest|autocomplete|validate|export|query|fetch_|get_/i;
const SENSITIVE_KEY = /password|token|otp|secret/i;
const STATE_KEY = /^(status|state|stage|.+_status|.+_state|is_[a-z_]+)$/i;

const isIdLike = (v: unknown, key = ""): v is string | number => {
  if (typeof v === "number") return Number.isInteger(v) && v >= 1000 && /(^|_)(id|ids|uuid|no|number)$|^\d+$/.test(key);
  if (typeof v !== "string") return false;
  if (v.length < 6 || v.length > 64 || /\s/.test(v)) return false;
  if (!/^[A-Za-z0-9+/=_.:-]+$/.test(v) || /\/|^[^=]*=[^=]/.test(v)) return false;
  if (/^(true|false|null|active|draft|pending|closed|approved|rejected|released|submitted)$/i.test(v)) return false;
  if (/^\d{4}-\d{2}-\d{2}/.test(v)) return false; // a date
  if (/\d/.test(v) || /=$/.test(v)) return true;
  // letters only: a base64 id mixes cases at random ("WFpOa1Fn"); a type name is Capitalised words ("EventGroup")
  return /[a-z]/.test(v) && /[A-Z]/.test(v) && !/^([A-Z][a-z]+)+$/.test(v) && v.length >= 8;
};

function pathOf(url: string): string {
  const u = url.replace(/^\{\{(\w+)\}\}/, "http://h").replace(/\{\{[^}]+\}\}/g, ":v");
  try { return new URL(u).pathname; } catch { return u.split("?")[0]; }
}
const lastKey = (p: string) => p.split(".").filter((x) => !/^\d+$/.test(x)).pop() ?? p;

/** Values a call SENDS that could be ids: URL tokens and body leaves. */
function sentValues(c: CapturedCall): Array<{ value: string | number; where: "url" | "body"; path?: string }> {
  const out: Array<{ value: string | number; where: "url" | "body"; path?: string }> = [];
  let dec = c.url;
  try { dec = decodeURIComponent(c.url); } catch { /* keep raw */ }
  dec = dec.replace(/^\{\{\w+\}\}/, "").replace(/^https?:\/\/[^/]+/, "");
  const [pathPart, ...q] = dec.split("?");
  // a path segment, or a query VALUE (never a parameter's name) — split further on JSON / list punctuation
  const pieces = [...pathPart.split("/"), ...q.join("?").split("&").map((kv) => kv.slice(kv.indexOf("=") + 1))];
  for (const piece of pieces) {
    for (const tok of piece.split(/[,[\]{}":\s]+/)) {
      if (isIdLike(tok)) out.push({ value: tok, where: "url" });
    }
  }
  if (c.request && typeof c.request === "object") for (const l of leaves(c.request)) if (isIdLike(l.value, lastKey(l.path))) out.push({ value: l.value, where: "body", path: l.path });
  const seen = new Set<string>();
  const urlVals = new Set(out.filter((x) => x.where === "url").map((x) => String(x.value)));
  return out.filter((x) => {
    // "ZGtaUXA" cut from "ZGtaUXA=" by the token split is the same id: keep the whole one only
    if (x.where === "url" && (urlVals.has(`${x.value}=`) || urlVals.has(`${x.value}==`))) return false;
    const k = `${x.where}:${x.value}:${x.path ?? ""}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** Where in an answer a value sits (shortest path wins: data.uuid beats data.items.3.company.uuid). */
function findIn(response: unknown, v: string | number): string | null {
  if (response == null || typeof response !== "object") return null;
  let best: string | null = null;
  for (const l of leaves(response, 20000)) if (l.value === v || (typeof v === "number" && String(l.value) === String(v))) if (best === null || l.path.split(".").length < best.split(".").length) best = l.path;
  return best;
}

/** Replace a value in a raw URL where it stands as a whole token (raw or percent-encoded). */
export function replaceInUrl(url: string, v: string, by: string): string {
  const forms = [...new Set([v, encodeURIComponent(v)])].sort((a, b) => b.length - a.length);
  let out = url;
  for (const f of forms) {
    const esc = f.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    out = out.replace(new RegExp(`(^|[^A-Za-z0-9_-]|%[0-9A-Fa-f]{2})${esc}(?=$|[^A-Za-z0-9_=%-]|%(?!3[Dd])[0-9A-Fa-f]{2})`, "g"), (_m, pre: string) => `${pre}${by}`);
    // (a "%22" before is a delimiter; a "%3D" after is an encoded "=" — part of a longer id, so not this one)
  }
  return out;
}

function replaceInBody(body: unknown, v: string | number, by: string): unknown {
  if (body === v || (typeof body === "string" && typeof v === "number" && body === String(v))) return by;
  if (Array.isArray(body)) return body.map((x) => replaceInBody(x, v, by));
  if (body && typeof body === "object") return Object.fromEntries(Object.entries(body).map(([k, x]) => [k, replaceInBody(x, v, by)]));
  return body;
}

const words = (seg: string) => seg.replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim().replace(/^get /i, "");
const VERB = /^(create|trigger|resolve|submit|approve|reject|send|publish|release|cancel|close|award|accept|start|end|update|add|remove|upload|generate|verify|sync|convert|invite|withdraw|extend|reopen|amend|acknowledge|assign|attach|copy|duplicate|mark|set|save|apply|confirm|complete|force|bulk)/i;
const singular = (w: string) => w.replace(/ies$/, "y").replace(/(ss)es$/, "$1").replace(/([^s])s$/, "$1");
/** Plain words for a step: "Create event group", "Update event group", "Read fx response back". */
export function stepName(method: string, url: string, kind: "write" | "read", recordRead: boolean): string {
  if (method === "TOOL") return `Agent tool ${url}`;
  const all = pathOf(url).split("/").filter((s) => s && !/^(api|v\d+)$/i.test(s));
  const segs = all.filter((s) => s !== ":v" && !isIdLike(s));
  const last = segs[segs.length - 1] ?? "record";
  const res = words(last);
  const one = all[all.length - 1] === ":v" || isIdLike(all[all.length - 1] ?? "");
  const cap = (x: string) => x.replace(/^\w/, (c) => c.toUpperCase());
  // an action endpoint (trigger_automation, update_vendor_validations, create_row) reads as that action
  if (method !== "GET" && VERB.test(last)) return cap(words(last));
  if (method === "GET") return recordRead ? `Read ${singular(res)} back` : one ? `Read ${singular(res)}` : `List ${res}`;
  if (method === "DELETE") return `Delete ${singular(res)}`;
  if (method === "PATCH" || method === "PUT") return `Update ${singular(res)}`;
  if (kind === "read") return `Look up ${res}`;
  return `Create ${singular(res)}`;
}

function varName(producer: CapturedCall, path: string, taken: Set<string>): string {
  const segs = pathOf(producer.url).split("/").filter((s) => s && s !== ":v" && !/^(api|v\d+)$/i.test(s) && !isIdLike(s));
  const res = (segs[segs.length - 1] ?? "record").replace(/[^A-Za-z0-9]+/g, "_").toLowerCase();
  const key = lastKey(path).replace(/[^A-Za-z0-9]+/g, "_").toLowerCase();
  let base = producer.method === "TOOL" ? `${producer.url}_${key}` : `${singular(res.replace(/_/g, " ")).replace(/ /g, "_")}_${key}`;
  base = base.replace(/^_+|_+$/g, "") || "id";
  let n = base, i = 2;
  while (taken.has(n)) n = `${base}_${i++}`;
  taken.add(n);
  return n;
}

function hostVars(calls: CapturedCall[]): { names: Map<string, string>; hosts: Record<string, string> } {
  const count = new Map<string, number>();
  for (const c of calls) { try { const o = new URL(c.url).origin; count.set(o, (count.get(o) ?? 0) + (c.actor === "buyer" ? 2 : 1)); } catch { /* {{api}} */ } }
  const names = new Map<string, string>();
  const hosts: Record<string, string> = {};
  const ordered = [...count.entries()].sort((a, b) => b[1] - a[1]);
  ordered.forEach(([origin], i) => {
    let n = i === 0 ? "api" : `api_${new URL(origin).hostname.split(".")[0].replace(/[^A-Za-z0-9]+/g, "_")}`;
    while (n in hosts) n += "_";
    names.set(origin, n);
    hosts[n] = origin;
  });
  if (!hosts.api) hosts.api = "";
  return { names, hosts };
}

function templUrl(url: string, names: Map<string, string>): string {
  try { const o = new URL(url).origin; const n = names.get(o); if (n) return `{{${n}}}${url.slice(o.length)}`; } catch { /* already templated */ }
  return url;
}

/** Unique titles: a run stamp of 6+ digits in a "QA …" / automation title is made fresh per run. */
function freshTitles(body: unknown): { body: unknown; stamps: string[] } {
  const stamps: string[] = [];
  const walk = (x: unknown, k: string): unknown => {
    if (typeof x === "string" && /title|name|subject|remarks|description/i.test(k) && /(^|\b)(QA|spine|test|automation)\b/i.test(x) && /\d{6,}/.test(x)) {
      const m = x.match(/\d{6,}/)![0];
      stamps.push(m);
      return x.replace(m, "{{$timestamp}}");
    }
    if (Array.isArray(x)) return x.map((y) => walk(y, k));
    if (x && typeof x === "object") return Object.fromEntries(Object.entries(x).map(([kk, y]) => [kk, walk(y, kk)]));
    return x;
  };
  return { body: walk(body, ""), stamps };
}

/** Where a sent value shows up again in an answer: same path, under data., or (one hit only) the same last key. */
function echoPath(response: unknown, path: string, value: unknown): string | null {
  for (const p of [path, `data.${path}`, `result.${path}`]) if (same(getPath(response, p), value)) return p;
  // elsewhere in the answer: only a distinctive value (not 0 / 1 / true / a short word) under the same two keys
  if (typeof value === "boolean" || (typeof value === "number" && Math.abs(value) < 2) || (typeof value === "string" && value.length < 3)) return null;
  const tail = (p: string) => p.split(".").filter((x) => !/^\d+$/.test(x)).slice(-2).join(".");
  if (tail(path).split(".").length < 2) return null;
  const hits = leaves(response, 20000).filter((l) => tail(l.path) === tail(path) && same(l.value, value));
  return hits.length === 1 ? hits[0].path : null;
}

export function flowFromCapture(cap: ApiCapture, o: ToFlowOptions = {}): ApiFlow {
  const notes: string[] = [];
  const all = cap.calls.map((c) => ({ ...c, request: parseLoose(c.request), response: parseLoose(c.response) }));
  const kindOf = (c: CapturedCall): "write" | "read" => (c.method === "GET" || (c.method === "POST" && QUERY_POST.test(pathOf(c.url))) ? "read" : "write");
  const chatter = (c: CapturedCall) => c.method === "GET" && CHATTER.test(pathOf(c.url));
  const failedNet = all.filter((c) => c.status === 0 && c.method !== "TOOL");
  if (failedNet.length) notes.push(`${failedNet.length} call(s) never got an answer in the browser run (network); left out.`);
  const calls = all.filter((c) => c.status !== 0 || c.method === "TOOL");

  // 1. who gave each value a call sends: the earliest earlier answer that holds it
  type Edge = { value: string | number; where: "url" | "body"; producer: number; path: string };
  const edges = new Map<number, Edge[]>();
  const orphans = new Map<number, Array<{ value: string | number; where: "url" | "body" }>>();
  calls.forEach((c, i) => {
    const es: Edge[] = [];
    const lost: Array<{ value: string | number; where: "url" | "body" }> = [];
    for (const s of sentValues(c)) {
      let hit: Edge | null = null;
      for (let j = 0; j < i && !hit; j++) {
        const p = findIn(calls[j].response, s.value);
        if (p !== null) hit = { value: s.value, where: s.where, producer: j, path: p };
      }
      if (hit) es.push(hit);
      else lost.push(s);
    }
    edges.set(i, es);
    orphans.set(i, lost);
  });

  // 2. what to keep: every write, the reads that feed a kept call, the reads of records a kept write touched
  const keep = new Set<number>();
  calls.forEach((c, i) => { if (kindOf(c) === "write" && !chatter(c)) keep.add(i); });
  if (o.keepReads === "all") calls.forEach((c, i) => { if (!chatter(c)) keep.add(i); });
  const writes = new Set(keep);
  const closure = () => {
    let grew = true;
    while (grew) {
      grew = false;
      for (const i of [...keep]) for (const e of edges.get(i) ?? []) if (!keep.has(e.producer) && !chatter(calls[e.producer])) { keep.add(e.producer); grew = true; }
    }
  };
  closure();
  const recordRead = new Set<number>();
  calls.forEach((c, i) => {
    if (keep.has(i) || chatter(c) || kindOf(c) !== "read") return;
    if ((edges.get(i) ?? []).some((e) => writes.has(e.producer) || calls[e.producer].method === "TOOL")) { keep.add(i); recordRead.add(i); }
  });
  closure();
  // identical reads (polling): keep the ones that feed something, and the last one
  const feeders = new Set<number>();
  for (const i of keep) for (const e of edges.get(i) ?? []) feeders.add(e.producer);
  const lastOf = new Map<string, number>();
  for (const i of [...keep].sort((a, b) => a - b)) if (kindOf(calls[i]) === "read") lastOf.set(`${calls[i].method} ${calls[i].url} ${JSON.stringify(calls[i].request)}`, i);
  for (const i of [...keep]) if (kindOf(calls[i]) === "read" && !feeders.has(i) && lastOf.get(`${calls[i].method} ${calls[i].url} ${JSON.stringify(calls[i].request)}`) !== i) keep.delete(i);

  const order = [...keep].sort((a, b) => a - b);
  const { names, hosts } = hostVars(order.map((i) => calls[i]));
  const taken = new Set<string>(Object.keys(hosts));
  const varOf = new Map<string, string>(); // `${producer}:${path}` → var
  const vars: Record<string, unknown> = {};
  const stepByCall = new Map<number, FlowStep>();
  const steps: FlowStep[] = [];
  let constants = 0, listPicks = 0, stamps = 0, defaults = 0;
  const verdictPass = !o.verdict || /^pass/i.test(o.verdict);

  for (const i of order) {
    const c = calls[i];
    const kind = kindOf(c);
    let url = templUrl(c.url, names);
    let body: unknown = c.request ?? undefined;
    if (c.method === "TOOL") {
      const st: FlowStep = {
        id: `s${String(steps.length + 1).padStart(2, "0")}`, name: stepName("TOOL", c.url, "write", false), actor: c.actor, kind: "write", method: "TOOL", url: c.url, body,
        expect: { status: [200] }, recorded: { status: c.status, via: "tool", tool: c.tool },
        placeholder: `The agent made this with its ${c.tool} tool, which does several calls the capture could not see. The API run cannot repeat it: give the record it made as a variable (FLOW_VAR_…), or record again once the tools log their calls (SPINE_API_CAPTURE).`,
      };
      steps.push(st);
      stepByCall.set(i, st);
      continue;
    }
    // chain the ids
    for (const e of edges.get(i) ?? []) {
      const prod = calls[e.producer];
      if (!keep.has(e.producer) || chatter(prod)) { constants++; continue; }
      const key = `${e.producer}:${e.path}`;
      let name = varOf.get(key);
      if (!name) {
        name = varName(prod, e.path, taken);
        varOf.set(key, name);
        const ps = stepByCall.get(e.producer);
        if (ps) {
          if (ps.placeholder) { vars[name] = e.value; defaults++; }
          else {
            (ps.capture ??= {})[name] = e.path;
            if (/\.\d+\./.test(`.${e.path}.`) && kindOf(prod) === "read") listPicks++;
          }
        }
      }
      const by = `{{${name}}}`;
      if (e.where === "url" && typeof e.value === "string") url = replaceInUrl(url, e.value, by);
      else if (e.where === "url") url = replaceInUrl(url, String(e.value), by);
      else body = replaceInBody(body, e.value, by);
    }
    // an id in the URL nothing gave: a variable with the recorded value as default
    for (const s of orphans.get(i) ?? []) {
      if (s.where !== "url" || typeof s.value !== "string") continue;
      const existing = Object.entries(vars).find(([, v]) => v === s.value)?.[0];
      const name = existing ?? (() => {
        const segs = pathOf(url).split("/");
        const at = segs.findIndex((x) => x === s.value || x === encodeURIComponent(s.value as string));
        const before = at > 0 ? segs[at - 1].replace(/[^A-Za-z0-9]+/g, "_").toLowerCase() : "record";
        let n = `${singular(before.replace(/_/g, " ")).replace(/ /g, "_")}_id`, k = 2;
        while (taken.has(n)) n = `${singular(before.replace(/_/g, " ")).replace(/ /g, "_")}_id_${k++}`;
        taken.add(n);
        vars[n] = s.value;
        defaults++;
        return n;
      })();
      url = replaceInUrl(url, s.value, `{{${name}}}`);
    }
    // a record id that became a variable (opened by link) is the same record wherever it is sent
    for (const [name, v] of Object.entries(vars)) if ((typeof v === "string" || typeof v === "number") && body !== undefined) body = replaceInBody(body, v, `{{${name}}}`);
    if (kind === "write" && body !== undefined) { const f = freshTitles(body); body = f.body; stamps += f.stamps.length; }

    // data checks
    const fields: FieldCheck[] = [];
    const resp = c.response;
    const ok2xx = c.status >= 200 && c.status < 300;
    if (ok2xx && resp && typeof resp === "object") {
      if (kind === "write" && body && typeof body === "object") {
        for (const l of leaves(body, 400).sort((a, b) => a.path.split(".").length - b.path.split(".").length)) {
          if (fields.length >= 15) break;
          if (SENSITIVE_KEY.test(l.path) || l.value === "") continue;
          const orig = getPath(c.request, l.path);
          const p = echoPath(resp, l.path, orig);
          if (p) fields.push({ path: p, op: "equals", value: l.value, why: `the app saved ${lastKey(l.path)} as sent`, from: "sent" });
        }
      }
      if (kind === "read" && recordRead.has(i)) {
        // read-back: what earlier writes to the same record sent shows here too
        const mine = (edges.get(i) ?? []).map((e) => e.producer).filter((p) => writes.has(p));
        for (const w of order.filter((x) => x < i && writes.has(x) && (mine.includes(x) || (edges.get(x) ?? []).some((e) => mine.includes(e.producer))))) {
          const wb = calls[w].request;
          if (!wb || typeof wb !== "object") continue;
          for (const l of leaves(wb, 400)) {
            if (fields.length >= 15) break;
            if (SENSITIVE_KEY.test(l.path) || l.value === "" || !isNaN(Number(lastKey(l.path)))) continue;
            const p = echoPath(resp, l.path, l.value);
            const templated = getPath(stepByCall.get(w)?.body, l.path);
            if (p && !fields.some((f) => f.path === p)) fields.push({ path: p, op: "equals", value: templated ?? l.value, why: `reading it back shows the ${lastKey(l.path)} that was saved`, from: "readback" });
          }
        }
      }
      if (kind === "write" || recordRead.has(i)) {
        let n = 0;
        const stateLeaves = leaves(resp, 3000, 3)
          .filter((l) => !/\.\d+(\.|$)|^\d+(\.|$)/.test(l.path) && STATE_KEY.test(lastKey(l.path)) && !(typeof l.value === "string" && l.value.length > 40))
          // the record's own state: top level, or one level under data/result/record — not an embedded company/user/config
          .filter((l) => { const p = l.path.split("."); return p.length === 1 || (p.length === 2 && /^(data|result|record|response|item)$/.test(p[0])); })
          .filter((l) => !/^is_/.test(lastKey(l.path)) || l.path.split(".").length === 1);
        for (const l of stateLeaves) {
          if (n >= 6) break;
          if (fields.some((f) => f.path === l.path)) continue;
          fields.push({ path: l.path, op: "equals", value: l.value, why: verdictPass ? `${lastKey(l.path)} is ${JSON.stringify(l.value)}, as in the passing browser run` : `${lastKey(l.path)} was ${JSON.stringify(l.value)} in the browser run (which did not pass — check this is what the case expects)`, from: "recorded" });
          n++;
        }
      }
    }
    const st: FlowStep = {
      id: `s${String(steps.length + 1).padStart(2, "0")}`,
      name: stepName(c.method, url, kind, recordRead.has(i)),
      actor: c.actor, kind, method: c.method, url,
      ...(c.headers && Object.keys(c.headers).length ? { headers: Object.fromEntries(Object.entries(c.headers).filter(([k]) => !/^content-length$/i.test(k))) } : {}),
      ...(body !== undefined && body !== null && c.method !== "GET" ? { body } : {}),
      expect: {
        status: [c.status],
        ...(ok2xx && resp && typeof resp === "object" && !c.truncated ? { schema: inferSchema(resp) } : {}),
        ...(fields.length ? { fields } : {}),
        ...(c.ms ? { maxMs: Math.max(3000, Math.round(c.ms * 3 / 100) * 100) } : {}),
      },
      ...(kind === "read" && !feeders.has(i) ? { optional: true } : {}),
      recorded: { status: c.status, ...(c.ms ? { ms: c.ms } : {}), via: c.via, ...(c.tool ? { tool: c.tool } : {}) },
    };
    steps.push(st);
    stepByCall.set(i, st);
  }

  const n = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;
  if (!verdictPass) notes.push(`The browser run of this case was "${o.verdict}", so the expected states are what the app did then. Check them against the Expected Result before trusting a pass or fail.`);
  if (constants) notes.push(`${n(constants, "value comes", "values come")} from the company's set-up (templates, catalogue, users) and ${constants === 1 ? "is" : "are"} sent as recorded.`);
  if (defaults) notes.push(`${n(defaults, "record was", "records were")} opened by link or made by an agent tool, so the test uses the same ${defaults === 1 ? "record" : "records"} again. To use a fresh one, set FLOW_VAR_<name>.`);
  if (listPicks) notes.push(`${n(listPicks, "value is", "values are")} taken from a list by position. If the list's order changes, a different record is used.`);
  if (stamps) notes.push(`${n(stamps, "title gets", "titles get")} a fresh number each run, so names never clash.`);
  if (all.some((c) => c.truncated)) notes.push("Some answers were too big to keep whole, so their shape is not checked.");
  if (steps.some((s) => s.placeholder)) notes.push("Some steps were done by an agent tool and cannot be repeated by the API test yet (see the step).");

  return {
    kind: "api-flow", v: 1,
    id: `${cap.sheet ?? "recorded"}/${cap.caseId ?? "flow"}`,
    sheet: cap.sheet, caseId: cap.caseId, title: cap.title ?? cap.caseId ?? "Recorded flow", module: o.module, companyId: cap.companyId,
    ...(o.expected ? { expected: o.expected } : {}),
    source: { run: cap.run, recordedAt: cap.startedAt, verdict: o.verdict, calls: cap.calls.length, kept: steps.length },
    hosts, vars, steps, notes, review: "generated",
  };
}
