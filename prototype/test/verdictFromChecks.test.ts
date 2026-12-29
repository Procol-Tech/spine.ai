// The Pass / Fail tag follows the Expected Result's points (23 Dec 2026). Run: node --import tsx --test test/verdictFromChecks.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { verdictFromChecks, type ExpectedCheck } from "../src/claude/claudeCase.ts";

const met = (e: string): ExpectedCheck => ({ expected: e, saw: "as stated", result: "met" });
const notMet = (e: string): ExpectedCheck => ({ expected: e, saw: "something else", result: "not met" });
const notChecked = (e: string): ExpectedCheck => ({ expected: e, saw: "", result: "not checked" });

test("every point met is a Pass, whatever the agent called it", () => {
  assert.equal(verdictFromChecks("Partly checked", [met("IR-A Closed"), met("IR-B Closed")]), "Pass");
  assert.equal(verdictFromChecks("Couldn't tell", [met("IR-A Closed")]), "Pass");
});
test("any point not met is a Fail", () => {
  assert.equal(verdictFromChecks("Pass", [met("IR-B Closed"), notMet("IR-A Closed")]), "Fail");
  assert.equal(verdictFromChecks("Partly checked", [notMet("IR-A Closed"), notChecked("PO Closed")]), "Fail");
});
test("a point left unchecked never passes", () => {
  assert.equal(verdictFromChecks("Pass", [met("IR-A Closed"), notChecked("PO Closed")]), "Partly checked");
  assert.equal(verdictFromChecks("Couldn't tell", [met("IR-A Closed"), notChecked("PO Closed")]), "Partly checked");
});
test("some points met and none failed is Partly checked, even when the agent said Couldn't tell (AM_001, 23 Dec)", () => {
  const am001 = [met("at Approved"), met("at Released"), met("at Acknowledged"), notChecked("at Rejected"), met("hidden at Draft"),
    notChecked("hidden at In Approval"), notChecked("hidden at On Hold"), notChecked("hidden at Closed"), notChecked("hidden at Short Closed"),
    met("hidden at Superseded"), notChecked("hidden at Cancelled")];
  assert.equal(verdictFromChecks("Couldn't tell", am001), "Partly checked");
});
test("nothing checked keeps the agent's own word", () => {
  assert.equal(verdictFromChecks("Couldn't tell", [notChecked("PO Closed"), notChecked("IR Closed")]), "Couldn't tell");
});
test("no rows, or a case that did not run, keeps the agent's status", () => {
  assert.equal(verdictFromChecks("Couldn't tell", []), "Couldn't tell");
  assert.equal(verdictFromChecks("Pass", undefined), "Pass");
  assert.equal(verdictFromChecks("Not run", [notMet("x")]), "Not run");
});
