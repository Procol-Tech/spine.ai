/**
 * RECORDED API FLOWS — the API twin of a browser test case (28 Dec 2026).
 *
 *   browser run of a sheet case ──capture──▶ ApiCapture (every call the page and the agent's tools made)
 *                                 ──toFlow──▶ ApiFlow   (the calls that matter, ids chained, checks added)
 *                                 ──runFlow─▶ Playwright API test (CI)   ──toPostman─▶ Postman collection (people)
 *
 * One flow file per case is the single source: the Playwright spec and the Postman export are both built from it,
 * so the two can never say different things.
 */

export type Actor = "buyer" | "vendor" | "staff" | "unknown";

/** One request as it went over the wire, secrets removed. */
export interface CapturedCall {
  seq: number;
  /** ms since the capture started */
  t: number;
  actor: Actor;
  /** the page in the browser, or one of the agent's tools (procol_request, make_po, …) */
  via: "browser" | "tool";
  tool?: string;
  method: string;
  /** absolute URL; a tool call whose host is not known starts with "{{api}}" */
  url: string;
  /** request headers minus every token, cookie and authorization */
  headers?: Record<string, string>;
  /** which app's keys signed it (read from the token's first segment, never the token itself) */
  authApp?: "console" | "agribid" | "unknown";
  request: unknown;
  status: number;
  response: unknown;
  ms?: number;
  /** the response body was longer than the capture keeps */
  truncated?: boolean;
}

export interface ApiCapture {
  kind: "api-capture";
  v: 1;
  sheet?: string;
  caseId?: string;
  title?: string;
  companyId?: number;
  run?: string;
  startedAt: string;
  endedAt?: string;
  calls: CapturedCall[];
}

export type CheckOp = "equals" | "exists" | "notEmpty" | "type" | "oneOf" | "matches" | "gte" | "lte";

/** A data check on a response (or a DB row): `path` is dotted, arrays by index (data.items.0.uuid). */
export interface FieldCheck {
  path: string;
  op: CheckOp;
  value?: unknown;
  /** plain words for the report: what this proves */
  why: string;
  /** sent = the app saved what we sent · readback = a later read shows it too · recorded = the value the browser run saw
   *  · case = from the case's Expected Result · manual = added by a person */
  from: "sent" | "readback" | "recorded" | "case" | "manual";
}

/** A read-only SQL check, run after the step. `{{vars}}` in params are filled from the flow. */
export interface DbCheck {
  name: string;
  sql: string;
  params?: unknown[];
  expect: { minRows?: number; maxRows?: number; fields?: FieldCheck[] };
}

/** A JSON-Schema (draft-07 subset: type, properties, required, items, enum) — Postman's jsonSchema reads it as is. */
export interface JsonSchema {
  type?: string | string[];
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  enum?: unknown[];
}

export interface FlowStep {
  id: string;
  /** plain words: "Create the event", "Read the PO back" */
  name: string;
  actor: Actor;
  /** write = changes something · read = supplies an id or checks a record */
  kind: "write" | "read";
  method: string;
  /** "{{api}}/api/event_groups/{{event_group_uuid}}" */
  url: string;
  headers?: Record<string, string>;
  body?: unknown;
  /** variable → dotted path in this step's response */
  capture?: Record<string, string>;
  expect: {
    status: number[];
    schema?: JsonSchema;
    fields?: FieldCheck[];
    /** a slow answer is flagged, not failed, unless FLOW_STRICT_TIME=1 */
    maxMs?: number;
  };
  db?: DbCheck[];
  /** a read that only checks: when it fails, the flow carries on and the case is marked failed at the end */
  optional?: boolean;
  /** what the browser run saw, for the report */
  recorded?: { status: number; ms?: number; via?: "browser" | "tool"; tool?: string };
  /** an agent tool that did several calls the capture could not see (make_po before 28 Dec): not replayable */
  placeholder?: string;
}

export interface ApiFlow {
  kind: "api-flow";
  v: 1;
  /** "<sheet>/<caseId>" */
  id: string;
  sheet?: string;
  caseId?: string;
  title: string;
  module?: string;
  companyId?: number;
  /** the case's Expected Result, as written */
  expected?: string;
  source: { run?: string; recordedAt: string; verdict?: string; calls: number; kept: number };
  /** host variables: { api: "https://sec-api.ag-ri.in" } — FLOW_HOST_<NAME> overrides one */
  hosts: Record<string, string>;
  /** starting values ({{name}}); "{{$timestamp}}" is filled at run time */
  vars: Record<string, unknown>;
  steps: FlowStep[];
  /** what a person should know before trusting the flow */
  notes: string[];
  /** generated flows wait for a person's review before their verdicts count (verdicts-need-human-review) */
  review: "generated" | "reviewed";
}

export interface CheckResult {
  what: string;
  ok: boolean;
  detail?: string;
  /** a warning that does not fail the case (slow answer) */
  soft?: boolean;
}
export interface StepResult {
  id: string;
  name: string;
  status: "passed" | "failed" | "skipped";
  httpStatus?: number;
  ms?: number;
  checks: CheckResult[];
  curl?: string;
  why?: string;
}
export interface FlowResult {
  flow: string;
  caseId?: string;
  title: string;
  status: "passed" | "failed" | "not run";
  why?: string;
  startedAt: string;
  ms: number;
  steps: StepResult[];
}
