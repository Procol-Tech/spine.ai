/**
 * Offline tests of recorded API flows: capture → flow → run (against a local server) → Postman.
 *   prototype/node_modules/.bin/tsx --test "procol test/src/recorded/recorded.test.ts"
 * Also run by CI (prototype/scripts/ci-unit-tests.ts imports this file). Synthetic data only: the repo is public.
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { request as pwRequest } from "playwright-core";
import { fill, getPath, parseLoose } from "./json.js";
import { checkField, inferSchema, validateSchema } from "./schema.js";
import { callsFromAgentStream } from "./capture.js";
import { flowFromCapture, replaceInUrl, stepName } from "./toFlow.js";
import { runFlow, curlOf } from "./runFlow.js";
import { toPostman } from "./toPostman.js";
import type { ApiCapture, CapturedCall } from "./types.js";

const H = "https://api.example.test";
const call = (seq: number, method: string, url: string, request: unknown, status: number, response: unknown, extra: Partial<CapturedCall> = {}): CapturedCall =>
  ({ seq, t: seq * 100, actor: "buyer", via: "browser", method, url: `${H}${url}`, request, status, response, ms: 120, ...extra });

/** A buyer makes an event from a template, publishes it, reads it back; the screen chatters in between. */
const capture: ApiCapture = {
  kind: "api-capture", v: 1, sheet: "demo-sheet", caseId: "EV-01", title: "Publish an event", companyId: 1, startedAt: "2026-12-28T00:00:00.000Z",
  calls: [
    call(1, "GET", "/api/v1/dashboard_configuration", null, 200, { theme: "x", company_uuid: "Q29tcDAx" }),
    call(2, "GET", "/api/templates?type_identifier=trade", null, 200, { saved: [{ uuid: "VGVtcDAx", name: "RFQ" }] }),
    call(3, "POST", "/api/event_groups", { status: "draft", template_uuid: "VGVtcDAx", company_uuid: "Q29tcDAx" }, 200, { uuid: "RXZ0MDAx", status: "draft", template_uuid: "VGVtcDAx" }),
    call(4, "GET", "/api/v1/notifications/unread", null, 200, { n: 3 }),
    call(5, "PATCH", "/api/event_groups/RXZ0MDAx", { title: "QA publish 12345678", status: "active", quantity: 25 }, 200, { uuid: "RXZ0MDAx", title: "QA publish 12345678", status: "active", quantity: 25 }),
    call(6, "GET", "/api/event_groups/RXZ0MDAx", null, 200, { uuid: "RXZ0MDAx", title: "QA publish 12345678", status: "active", quantity: 25, lines: [{ id: 1 }] }),
    call(7, "GET", "/api/event_groups/RXZ0MDAx", null, 200, { uuid: "RXZ0MDAx", title: "QA publish 12345678", status: "active", quantity: 25, lines: [{ id: 1 }] }),
  ],
};

describe("recorded flows: json helpers", () => {
  test("a body cut mid-way is closed at its last complete value", () => {
    const v = parseLoose('{"uuid":"RXZ0MDAx","company":{"name":"Acme","tags":["a","b"],"addr":"Tow') as any;
    assert.equal(v.uuid, "RXZ0MDAx");
    assert.equal(v.company.name, "Acme");
    assert.deepEqual(v.company.tags, ["a", "b"]);
  });
  test("fill keeps the type of a whole-string variable and reports missing ones", () => {
    const missing: string[] = [];
    assert.deepEqual(fill({ a: "{{n}}", b: "x-{{n}}", c: "{{nope}}" }, { n: 5 }, (m) => missing.push(m)), { a: 5, b: "x-5", c: "{{nope}}" });
    assert.deepEqual(missing, ["nope"]);
    assert.equal(getPath({ a: [{ b: 1 }] }, "a.0.b"), 1);
  });
  test("an id is replaced only as a whole token, raw or percent-encoded", () => {
    assert.equal(replaceInUrl('/x?f={%22t%22:%22VGVtcDAx%22}&y=VGVtcDAxZ', "VGVtcDAx", "{{t}}"), '/x?f={%22t%22:%22{{t}}%22}&y=VGVtcDAxZ');
    assert.equal(replaceInUrl("/api/templates/ZGtaUXA%3D", "ZGtaUXA=", "{{t}}"), "/api/templates/{{t}}");
    assert.equal(replaceInUrl("/api/templates/ZGtaUXA%3D", "ZGtaUXA", "{{t}}"), "/api/templates/ZGtaUXA%3D");
  });
});

describe("recorded flows: schema and checks", () => {
  test("the contract is learned from the answer and catches a changed type or a missing key", () => {
    const s = inferSchema({ uuid: "a", n: 1, tags: ["x"], deep: { k: null } });
    assert.deepEqual(validateSchema({ uuid: "b", n: 2, tags: ["y"], deep: { k: 5 } }, s), []);
    assert.match(validateSchema({ uuid: 3, n: 2, tags: ["y"], deep: {} }, s).join(), /uuid: expected string, got integer/);
    assert.match(validateSchema({ n: 2, tags: [], deep: {} }, s).join(), /uuid: missing/);
  });
  test("field checks", () => {
    assert.equal(checkField({ a: { s: "active" } }, { path: "a.s", op: "equals", value: "active", why: "", from: "recorded" }), null);
    assert.match(String(checkField({ a: { s: "draft" } }, { path: "a.s", op: "equals", value: "active", why: "", from: "recorded" })), /is "draft", expected "active"/);
    assert.equal(checkField({ q: 25 }, { path: "q", op: "gte", value: 10, why: "", from: "manual" }), null);
  });
});

describe("recorded flows: capture → flow", () => {
  const flow = flowFromCapture(capture, { verdict: "Pass", module: "Events" });
  test("screen chatter is dropped, writes kept, the read that gives an id kept, polling collapsed", () => {
    assert.deepEqual(flow.steps.map((s) => `${s.method} ${s.name}`), ["GET List templates", "POST Create event group", "PATCH Update event group", "GET Read event group back"]);
  });
  test("ids are chained through variables and captures", () => {
    const [list, create, patch, read] = flow.steps;
    assert.deepEqual(list.capture, { template_uuid: "saved.0.uuid" });
    assert.equal((create.body as any).template_uuid, "{{template_uuid}}");
    assert.equal((create.body as any).company_uuid, "Q29tcDAx", "a set-up value from screen chatter is sent as recorded");
    assert.deepEqual(create.capture, { event_group_uuid: "uuid" });
    assert.equal(patch.url, "{{api}}/api/event_groups/{{event_group_uuid}}");
    assert.equal(read.url, "{{api}}/api/event_groups/{{event_group_uuid}}");
    assert.equal(flow.hosts.api, H);
  });
  test("titles get a fresh number; data checks: saved as sent, read back, states", () => {
    const patch = flow.steps[2];
    assert.equal((patch.body as any).title, "QA publish {{$timestamp}}");
    const f = patch.expect.fields!.map((x) => `${x.from}:${x.path}=${JSON.stringify(x.value)}`);
    assert.ok(f.includes('sent:title="QA publish {{$timestamp}}"'), f.join());
    assert.ok(f.includes("sent:quantity=25"));
    const r = flow.steps[3].expect.fields!.map((x) => `${x.from}:${x.path}`);
    assert.ok(r.includes("readback:quantity") && r.includes("readback:title"), r.join());
    assert.ok(flow.steps[3].expect.schema?.required?.includes("lines"));
  });
  test("a failing browser run's states are flagged for review", () => {
    const f2 = flowFromCapture(capture, { verdict: "Fail" });
    assert.ok(f2.notes.some((n) => /browser run of this case was "Fail"/.test(n)));
  });
  test("step names read as buyer actions", () => {
    assert.equal(stepName("POST", "{{api}}/api/fx_automations/trigger_automation", "write", false), "Trigger automation");
    assert.equal(stepName("GET", "{{api}}/api/templates/{{t}}", "read", false), "Read template");
  });
  test("agent tools in the stream become calls (make_po a placeholder)", () => {
    const lines = [
      JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name: "mcp__procol__procol_request", input: { company_id: 1, method: "GET", path: "/flexi_record/X/responses/Y" } }] } }),
      JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: [{ type: "text", text: JSON.stringify({ status: 200, ok: true, data: { id: 7 } }) }] }] } }),
      JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id: "t2", name: "mcp__procol__make_po", input: { company: 1, quantity: 10 } }] } }),
      JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t2", content: [{ type: "text", text: JSON.stringify({ ok: true, uuid: "UE8wMDAx" }) }] }] } }),
    ];
    const calls = callsFromAgentStream(lines);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].url, "{{api}}/flexi_record/X/responses/Y");
    assert.deepEqual(calls[0].response, { id: 7 });
    assert.equal(calls[1].tool, "make_po");
  });
});

describe("recorded flows: run against a server", () => {
  let server: Server;
  let base = "";
  const seen: Array<{ method: string; url: string; body: string; token: string }> = [];
  let publishStatus = "active";
  before(async () => {
    server = createServer((req, res) => {
      let body = "";
      req.on("data", (d) => (body += d));
      req.on("end", () => {
        seen.push({ method: req.method!, url: req.url!, body, token: String(req.headers["access-token"] ?? "") });
        const j = body ? JSON.parse(body) : {};
        const send = (code: number, v: unknown) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(v)); };
        if (req.url!.startsWith("/api/templates")) return send(200, { saved: [{ uuid: "TmV3VDAy", name: "RFQ" }] });
        if (req.method === "POST" && req.url === "/api/event_groups") return send(200, { uuid: "TmV3RTAy", status: "draft", template_uuid: j.template_uuid });
        if (req.method === "PATCH" && req.url === "/api/event_groups/TmV3RTAy") return send(200, { ...j, uuid: "TmV3RTAy", status: publishStatus });
        if (req.method === "GET" && req.url === "/api/event_groups/TmV3RTAy") { const lastPatch = [...seen].reverse().find((s) => s.method === "PATCH"); return send(200, { uuid: "TmV3RTAy", title: lastPatch ? JSON.parse(lastPatch.body).title : "", status: publishStatus, quantity: 25, lines: [] }); }
        send(404, { error: { message: "no route" } });
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    const a = server.address();
    base = `http://127.0.0.1:${typeof a === "object" && a ? a.port : 0}`;
  });
  after(() => server.close());

  test("a fresh run chains the NEW ids, signs in per actor and passes every check", async () => {
    const flow = flowFromCapture(capture, { verdict: "Pass" });
    const ctx = await pwRequest.newContext();
    try {
      const res = await runFlow(flow, { request: ctx, hosts: { api: base }, auth: async (a) => ({ "access-token": `tok-${a}` }) });
      assert.equal(res.status, "passed", JSON.stringify(res.steps.map((s) => [s.id, s.why]), null, 1));
      assert.equal(seen.find((s) => s.method === "PATCH")!.url, "/api/event_groups/TmV3RTAy", "the id from THIS run's create, not the recorded one");
      assert.equal(JSON.parse(seen.find((s) => s.method === "POST")!.body).template_uuid, "TmV3VDAy");
      assert.ok(seen.every((s) => s.token === "tok-buyer"));
      assert.match(JSON.parse(seen.find((s) => s.method === "PATCH")!.body).title, /^QA publish \d+$/);
      assert.doesNotMatch(res.steps[1].curl ?? "", /tok-buyer/, "the curl never holds the token");
    } finally { await ctx.dispose(); }
  });

  test("a changed state fails the case with the field and both values", async () => {
    publishStatus = "draft";
    const flow = flowFromCapture(capture, { verdict: "Pass" });
    const ctx = await pwRequest.newContext();
    try {
      const res = await runFlow(flow, { request: ctx, hosts: { api: base }, auth: async () => ({ "access-token": "t" }), readWaitMs: 2_500 });
      assert.equal(res.status, "failed");
      assert.ok(res.steps[3].checks.some((c) => c.what === "read again" && /still not there/.test(c.detail ?? "")));
      const bad = res.steps.flatMap((s) => s.checks.filter((c) => !c.ok)).map((c) => c.detail).join(" | ");
      assert.match(bad, /status is "draft", expected "active"/);
    } finally { publishStatus = "active"; await ctx.dispose(); }
  });

  test("a read that lands a moment later (an automation) passes after reading again", async () => {
    publishStatus = "draft";
    const t = setTimeout(() => (publishStatus = "active"), 1_000);
    const flow = flowFromCapture(capture, { verdict: "Pass" });
    // only the read-back sees the late state: the PATCH answer is built before the switch
    flow.steps[2].expect.fields = flow.steps[2].expect.fields!.filter((f) => f.path !== "status");
    const ctx = await pwRequest.newContext();
    try {
      const res = await runFlow(flow, { request: ctx, hosts: { api: base }, auth: async () => ({ "access-token": "t" }), readWaitMs: 6_000 });
      assert.equal(res.status, "passed", JSON.stringify(res.steps.map((x) => [x.id, x.why])));
      assert.ok(res.steps[3].checks.some((c) => c.what === "read again" && /landed/.test(c.detail ?? "")));
    } finally { clearTimeout(t); publishStatus = "active"; await ctx.dispose(); }
  });

  test("a missing host is 'not run', never a failure", async () => {
    const flow = flowFromCapture(capture, {});
    flow.hosts.api = "";
    const ctx = await pwRequest.newContext();
    try { assert.equal((await runFlow(flow, { request: ctx, auth: async () => ({}) })).status, "not run"); } finally { await ctx.dispose(); }
  });
});

describe("recorded flows: Postman", () => {
  test("one folder per module and case, auth at the collection, checks as pm.test, no secret by default", () => {
    const flow = flowFromCapture(capture, { verdict: "Pass", module: "Events" });
    const { collection, environment } = toPostman([flow]);
    assert.equal(collection.info.schema, "https://schema.getpostman.com/json/collection/v2.1.0/collection.json");
    const caseFolder = collection.item[0].item[0];
    assert.equal(collection.item[0].name, "Events");
    assert.equal(caseFolder.item.length, 4);
    const patch = caseFolder.item[2];
    assert.equal(patch.request.url, "{{api}}/api/event_groups/{{event_group_uuid}}");
    assert.match(patch.request.body.raw, /QA publish \{\{run_stamp\}\}/);
    const tests = patch.event.find((e: any) => e.listen === "test").script.exec.join("\n");
    assert.match(tests, /jsonSchema/);
    assert.match(tests, /sent: the app saved title as sent/);
    assert.match(caseFolder.item[1].event.find((e: any) => e.listen === "test").script.exec.join("\n"), /collectionVariables\.set\("event_group_uuid"/);
    assert.match(collection.event[0].script.exec.join("\n"), /x-flow-actor/);
    assert.ok(environment.values.filter((v: any) => v.type === "secret").every((v: any) => v.value === ""));
    assert.doesNotMatch(curlOf("GET", "u", { "access-token": "SECRET" }, null, "buyer"), /SECRET/);
  });
});
