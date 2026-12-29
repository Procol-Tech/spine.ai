import type { CheckOp, FieldCheck, JsonSchema } from "./types.js";
import { getPath, same } from "./json.js";

/**
 * The response contract, learned from what the browser run got back:
 * - every key's type (string / number / boolean / object / array), to a few levels deep;
 * - "required" = keys that had a value near the top of the answer (depth ≤ REQUIRED_DEPTH) — the ones a screen reads.
 * A key that was null is left open (any type): one recording cannot say what it holds when it is set.
 * Draft-07 subset, so Postman's pm.response.to.have.jsonSchema reads the same object.
 */
const MAX_DEPTH = 4;
const REQUIRED_DEPTH = 2;
const MAX_PROPS = 60;

const typeOf = (v: unknown): string =>
  v === null ? "null" : Array.isArray(v) ? "array" : typeof v === "number" ? (Number.isInteger(v) ? "integer" : "number") : typeof v;

export function inferSchema(v: unknown, depth = 0): JsonSchema {
  const t = typeOf(v);
  if (t === "null" || t === "undefined") return {};
  if (t === "integer" || t === "number") return { type: "number" };
  if (t === "array") {
    const arr = v as unknown[];
    if (depth >= MAX_DEPTH || !arr.length) return { type: "array" };
    const first = arr.find((x) => x !== null);
    return first === undefined ? { type: "array" } : { type: "array", items: inferSchema(first, depth + 1) };
  }
  if (t === "object") {
    if (depth >= MAX_DEPTH) return { type: "object" };
    const entries = Object.entries(v as Record<string, unknown>).slice(0, MAX_PROPS);
    const properties: Record<string, JsonSchema> = {};
    const required: string[] = [];
    for (const [k, x] of entries) {
      properties[k] = inferSchema(x, depth + 1);
      if (x !== null && x !== undefined && depth < REQUIRED_DEPTH) required.push(k);
    }
    return { type: "object", properties, ...(required.length ? { required } : {}) };
  }
  return { type: t };
}

/** Problems with `v` against `s`, as "path: what" lines (empty = it fits). */
export function validateSchema(v: unknown, s: JsonSchema, path = "", out: string[] = [], cap = 25): string[] {
  if (out.length >= cap) return out;
  const here = path || "(the answer)";
  if (s.type) {
    const want = Array.isArray(s.type) ? s.type : [s.type];
    const got = typeOf(v);
    const ok = want.some((w) => w === got || (w === "number" && got === "integer"));
    if (!ok) {
      out.push(`${here}: expected ${want.join(" or ")}, got ${got}`);
      return out;
    }
  }
  if (s.enum && !s.enum.some((e) => same(e, v))) out.push(`${here}: ${JSON.stringify(v)} is not one of ${JSON.stringify(s.enum)}`);
  if (s.properties && v && typeof v === "object" && !Array.isArray(v)) {
    const o = v as Record<string, unknown>;
    for (const k of s.required ?? []) if (!(k in o) || o[k] === undefined) out.push(`${path ? path + "." : ""}${k}: missing`);
    for (const [k, sub] of Object.entries(s.properties)) if (k in o && o[k] !== null) validateSchema(o[k], sub, path ? `${path}.${k}` : k, out, cap);
  }
  if (s.items && Array.isArray(v)) v.slice(0, 20).forEach((x, i) => { if (x !== null) validateSchema(x, s.items!, `${path}[${i}]`, out, cap); });
  return out;
}

/** Run one field check; returns null when it holds, else what was wrong. */
export function checkField(root: unknown, c: FieldCheck): string | null {
  const v = getPath(root, c.path);
  const show = (x: unknown) => (x === undefined ? "nothing" : JSON.stringify(x)?.slice(0, 120));
  const op: CheckOp = c.op;
  switch (op) {
    case "exists": return v === undefined || v === null ? `${c.path} is missing` : null;
    case "notEmpty": return v === undefined || v === null || v === "" || (Array.isArray(v) && !v.length) ? `${c.path} is empty (${show(v)})` : null;
    case "equals": return same(v, c.value) || (typeof v !== "object" && String(v) === String(c.value)) ? null : `${c.path} is ${show(v)}, expected ${show(c.value)}`;
    case "oneOf": return Array.isArray(c.value) && c.value.some((x) => same(x, v)) ? null : `${c.path} is ${show(v)}, expected one of ${show(c.value)}`;
    case "type": return typeOf(v) === c.value || (c.value === "number" && typeOf(v) === "integer") ? null : `${c.path} is ${typeOf(v)}, expected ${c.value}`;
    case "matches": return typeof v === "string" && new RegExp(String(c.value)).test(v) ? null : `${c.path} is ${show(v)}, expected to match /${c.value}/`;
    case "gte": return typeof v === "number" && v >= Number(c.value) ? null : `${c.path} is ${show(v)}, expected ≥ ${c.value}`;
    case "lte": return typeof v === "number" && v <= Number(c.value) ? null : `${c.path} is ${show(v)}, expected ≤ ${c.value}`;
  }
  return `unknown check ${op}`;
}
