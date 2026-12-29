// The values a hand-made replay runs with (23 Dec 2026). Run: node --import tsx --test test/replayValues.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { replayValues } from "../src/claude/recordings.ts";

const rec = { params: { po: { say: "the PO number" }, qty: { say: "Qty for Inspection" }, lot: { say: "Lot", default: "LOT-QA" }, result: { say: "Result", default: "" } } };

test("the case's values win, defaults fill the rest", () => {
  const { V, missing } = replayValues(rec, { po: "6600000755", qty: 5, lot: "LOT-A" });
  assert.deepEqual(missing, []);
  assert.deepEqual(V, { po: "6600000755", qty: "5", lot: "LOT-A", result: "" });
});
test("a value with no default must be given, and is named", () => {
  const { missing } = replayValues(rec, { po: "6600000755", qty: " " });
  assert.equal(missing.length, 1);
  assert.match(missing[0], /^qty \(Qty for Inspection\)$/);
});
test("a recording with no values needs none", () => {
  assert.deepEqual(replayValues({}, {}), { V: {}, missing: [] });
});
