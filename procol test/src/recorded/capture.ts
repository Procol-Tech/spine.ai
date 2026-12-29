import { chromium, type Browser, type BrowserContext, type Request, type Response } from "playwright-core";
import type { Actor, ApiCapture, CapturedCall } from "./types.js";
import { parseLoose } from "./json.js";

/**
 * CAPTURE — every API call a browser test case makes, so the same case can be run again as an API test.
 *
 * Attaches to a Chrome that is already running (the agent's, over its CDP endpoint; or any Chrome started with
 * --remote-debugging-port) as one more CDP client: it only listens, never clicks or navigates. It keeps XHR/fetch
 * calls with their bodies and drops every token, cookie and authorization header, so a capture file holds no
 * sign-in. A link that drops is remade, so a long case is not cut short.
 *
 * Also reads the agent's own API tools out of its stream (procol_request / vendor_request), and old FlowRecorder
 * recordings (procol-ui-tests/recordings/*.flow.json), into the same shape.
 */

const SECRET_HEADER = /token|authori[sz]ation|cookie|secret|password|otp|session|api[-_]?key/i;
const KEEP_HEADER = /^(app-version|content-type|accept$|x-company|company|x-requested-with|device-type|platform|x-app|timezone|x-timezone)/i;
const NOISE_HOST = /google|gstatic|segment|analytics|sentry|clarity|intercom|hotjar|doubleclick|mixpanel|amplitude|hubspot|facebook|fullstory|cloudflareinsights|datadog|newrelic|launchdarkly|bugsnag/i;
const STATIC = /\.(png|jpe?g|svg|gif|webp|woff2?|ttf|css|js|mjs|ico|map|mp4|pdf)(\?|$)/i;
const MAX_BODY = 1_000_000;

export function actorOfPage(url: string): Actor {
  if (/^https?:\/\/quotes\./.test(url) || /business-partners|vendor/i.test(new URL(url, "http://x").hostname)) return "vendor";
  if (/^https?:\/\/console\./.test(url)) return "staff";
  return /^https?:/.test(url) ? "buyer" : "unknown";
}

export function safeHeaders(h: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(h)) if (!SECRET_HEADER.test(k) && KEEP_HEADER.test(k)) out[k.toLowerCase()] = v;
  return out;
}

export interface CaptureMeta { sheet?: string; caseId?: string; title?: string; companyId?: number; run?: string }

export interface LiveCapture {
  /** calls so far */
  count(): number;
  /** stop listening, let go of the Chrome (the CDP link only — the browser keeps running) and hand back the capture */
  stop(): Promise<ApiCapture>;
}

export async function startCapture(endpoint: string, meta: CaptureMeta = {}, log: (l: string) => void = () => {}): Promise<LiveCapture> {
  const t0 = Date.now();
  const startedAt = new Date().toISOString();
  const calls: CapturedCall[] = [];
  const pending: Array<Promise<void>> = [];
  const seen = new WeakSet<BrowserContext>();
  let browser: Browser | null = null;
  let on = true;

  const keep = (req: Request) => {
    const url = req.url();
    if (!/^https?:/.test(url) || NOISE_HOST.test(url) || STATIC.test(url)) return false;
    if (req.method() === "OPTIONS") return false;
    const type = req.resourceType();
    return type === "xhr" || type === "fetch";
  };
  const pageUrl = (req: Request) => { try { return req.frame().page().url(); } catch { return ""; } };

  const onResponse = (res: Response) => {
    const req = res.request();
    if (!keep(req)) return;
    const seq = calls.length + pending.length + 1;
    const at = Date.now() - t0;
    const job = (async () => {
      let text = "";
      try { text = await res.text(); } catch { /* body gone (redirect / page closed) */ }
      const ct = res.headers()["content-type"] ?? "";
      const truncated = text.length > MAX_BODY;
      const body = /json/i.test(ct) || /^[[{]/.test(text.trim()) ? parseLoose(truncated ? text.slice(0, MAX_BODY) : text) : text ? `<${ct || "non-JSON"} ${text.length} bytes>` : null;
      let request: unknown = null;
      try { request = parseLoose(req.postData() ?? null); } catch { request = null; }
      const timing = req.timing();
      calls.push({
        seq, t: at, actor: actorOfPage(pageUrl(req)), via: "browser", method: req.method(), url: req.url(),
        headers: safeHeaders(await req.allHeaders().catch(() => req.headers())), request, status: res.status(), response: body,
        ms: timing.responseEnd > 0 ? Math.round(timing.responseEnd) : undefined, ...(truncated ? { truncated } : {}),
      });
    })().catch(() => { /* one call lost is not worth a crash */ });
    pending.push(job);
    void job.finally(() => { const i = pending.indexOf(job); if (i >= 0) pending.splice(i, 1); });
  };
  const onFailed = (req: Request) => {
    if (!keep(req)) return;
    let request: unknown = null;
    try { request = parseLoose(req.postData() ?? null); } catch { /* none */ }
    calls.push({ seq: calls.length + pending.length + 1, t: Date.now() - t0, actor: actorOfPage(pageUrl(req)), via: "browser", method: req.method(), url: req.url(), headers: safeHeaders(req.headers()), request, status: 0, response: req.failure()?.errorText ?? "failed" });
  };

  const watch = (b: Browser) => {
    for (const ctx of b.contexts()) {
      if (seen.has(ctx)) continue;
      seen.add(ctx);
      ctx.on("response", onResponse);
      ctx.on("requestfailed", onFailed);
    }
  };
  const connect = async (): Promise<boolean> => {
    try {
      const b = await chromium.connectOverCDP(endpoint, { timeout: 15_000 });
      b.on("disconnected", () => { if (browser === b) { browser = null; if (on) log("[api capture] link to the browser dropped — reconnecting"); } });
      browser = b;
      watch(b);
      return true;
    } catch (e) {
      log(`[api capture] could not attach to ${endpoint}: ${(e as Error).message.split("\n")[0]}`);
      return false;
    }
  };
  await connect();
  // new contexts (a second sign-in) and dropped links, every 2 s
  const timer = setInterval(() => {
    if (!on) return;
    if (browser) watch(browser);
    else void connect();
  }, 2_000);

  return {
    count: () => calls.length,
    async stop() {
      on = false;
      clearInterval(timer);
      await Promise.race([Promise.allSettled([...pending]), new Promise((r) => setTimeout(r, 5_000))]);
      const b = browser;
      browser = null;
      try { await b?.close(); } catch { /* the CDP link only */ }
      calls.sort((a, b2) => a.t - b2.t);
      calls.forEach((c, i) => (c.seq = i + 1));
      return { kind: "api-capture", v: 1, ...meta, startedAt, endedAt: new Date().toISOString(), calls };
    },
  };
}

/**
 * The agent's API tools, read from its stream (stream-json lines): procol_request (buyer) and vendor_request (vendor)
 * become calls; make_po becomes a placeholder until its own calls are captured (SPINE_API_CAPTURE, see appendToolCalls).
 */
export function callsFromAgentStream(lines: string[], at: (i: number) => number = (i) => i): CapturedCall[] {
  const uses = new Map<string, { name: string; input: any; at: number }>();
  const out: CapturedCall[] = [];
  for (let n = 0; n < lines.length; n++) {
    let e: any;
    try { e = JSON.parse(lines[n]); } catch { continue; }
    const blocks = e?.message?.content;
    if (!Array.isArray(blocks)) continue;
    for (const b of blocks) {
      if (e.type === "assistant" && b?.type === "tool_use" && /^mcp__procol__(procol_request|vendor_request|make_po)$/.test(b.name)) uses.set(b.id, { name: b.name.replace("mcp__procol__", ""), input: b.input ?? {}, at: at(n) });
      if (e.type === "user" && b?.type === "tool_result" && uses.has(b.tool_use_id)) {
        const u = uses.get(b.tool_use_id)!;
        const text = Array.isArray(b.content) ? b.content.map((x: any) => x?.text ?? "").join("") : String(b.content ?? "");
        const res: any = parseLoose(text);
        if (u.name === "make_po") {
          out.push({ seq: 0, t: u.at, actor: "buyer", via: "tool", tool: "make_po", method: "TOOL", url: "make_po", request: u.input, status: res?.ok ? 200 : 0, response: res });
          continue;
        }
        const path = String(u.input.path ?? "");
        out.push({
          seq: 0, t: u.at, actor: u.name === "vendor_request" ? "vendor" : "buyer", via: "tool", tool: u.name,
          method: String(u.input.method ?? "GET"), url: /^https?:/.test(path) ? path : `{{api}}${path.startsWith("/") ? "" : "/"}${path}`,
          request: u.input.body ?? null, status: Number(res?.status) || 0, response: res && typeof res === "object" && "data" in res ? res.data : res,
        });
      }
    }
  }
  return out;
}

/** Calls the procol tools wrote themselves (SPINE_API_CAPTURE=<file>, one JSON line per call, `at` = epoch ms). */
export function callsFromToolLog(text: string, t0Epoch: number): CapturedCall[] {
  return text.split("\n").filter(Boolean).flatMap((l) => {
    try {
      const c = JSON.parse(l);
      return [{ seq: 0, t: (Number(c.at) || t0Epoch) - t0Epoch, actor: (c.actor ?? "buyer") as Actor, via: "tool" as const, tool: c.tool, method: String(c.method), url: String(c.url), request: c.request ?? null, status: Number(c.status) || 0, response: parseLoose(c.response), ms: c.ms }];
    } catch { return []; }
  });
}

/** An old FlowRecorder recording (procol-ui-tests/recordings/*.flow.json) as a capture. */
export function captureFromRecording(rec: any, host = "{{api}}"): ApiCapture {
  return {
    kind: "api-capture", v: 1, caseId: rec.name, title: rec.name, startedAt: rec.recordedAt ?? new Date(0).toISOString(),
    calls: (rec.calls ?? []).map((c: any, i: number) => ({
      seq: i + 1, t: Number(c.ms) || i, actor: "buyer" as Actor, via: "browser" as const, method: c.method,
      url: /^https?:/.test(c.rawPath) ? c.rawPath : `${host}${c.rawPath}`, request: parseLoose(c.request), status: c.status, response: parseLoose(c.response),
    })),
  };
}

/** Merge browser and tool calls into one capture, in time order. */
export function mergeCalls(cap: ApiCapture, extra: CapturedCall[]): ApiCapture {
  const calls = [...cap.calls, ...extra].sort((a, b) => a.t - b.t).map((c, i) => ({ ...c, seq: i + 1 }));
  return { ...cap, calls };
}
