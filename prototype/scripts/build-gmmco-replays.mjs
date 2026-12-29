// Builds GMMCO's (47053) hand-made replays: S-ACK (vendor acknowledges a PO), S-IR (vendor raises an IR), S-QAN (buyer
// inspects an IR: Inspection Required, Assigned To, Mark Reviewed, Create QAN, the QAN line, Release QAN).
// 23 Dec 2026, Aanya: "yes build the replays" — CT-11 spent 1–3.5 min per block while the agent worked each screen out.
// The moves are the ones that worked in CT-11 (spine-2312), made reusable: records are opened by their number (lookups),
// columns are found by their header, values come from the case (fast_replay values). Run: node scripts/build-gmmco-replays.mjs
import { writeFileSync, readFileSync, existsSync, copyFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "data", "workflows", "common-steps", "recordings");
const VENDOR = "https://quotes.ag-ri.in/business-partners/cGNOWkRj"; // GMMCO as the vendor's business partner
const BUYER = "https://cpanel.ag-ri.in";

// helpers every step can use (runs before each step's own code; page and V are given)
const prelude = String.raw`
const sleep = (ms) => page.waitForTimeout(ms);
const statusOf = async () => ((await page.getByText('Status', { exact: true }).first().locator('xpath=..').innerText().catch(() => '')) || '').replace(/^Status\s*/, '').trim();
// waits for the record's Status to match; half-way it reloads the page once (Procol's screen can lag its own save)
const untilStatus = async (re, ms = 30000, reload = true) => {
  const end = Date.now() + ms; let st = '', reloaded = !reload;
  while (Date.now() < end) {
    st = await statusOf(); if (re.test(st)) return st;
    await sleep(1500);
    if (!reloaded && Date.now() > end - ms / 2) { reloaded = true; await page.reload(); await page.getByText('Status', { exact: true }).first().waitFor({ timeout: 30000 }).catch(() => {}); }
  }
  throw new Error('the status is ' + (st || 'not shown') + ', not ' + re.source);
};
// closes what Procol lays over a page: notifications, the cookie banner, and the profile menu (My Profile / Log Out), which
// opens on hover and drops over the header buttons — so the mouse is moved to the empty left edge first
const unblock = async () => {
  await page.mouse.move(8, 420).catch(() => {});
  for (const x of await page.locator('.ant-notification-notice-close').all()) await x.click({ timeout: 1000 }).catch(() => {});
  await page.getByRole('button', { name: 'Got it' }).click({ timeout: 800 }).catch(() => {});
};
// presses a button once nothing covers it: Procol's "Don't miss out on updates" notification pops up a moment after the page
// loads, right over the header buttons (Acknowledge PO), and a click then lands on the notification
const press = async (name) => {
  const b = page.getByRole('button', { name, exact: true }).first();
  await b.waitFor({ state: 'visible', timeout: 30000 });
  await b.scrollIntoViewIfNeeded().catch(() => {});
  for (let t = 0; t < 10; t++) {
    await unblock();
    const free = await b.evaluate((el) => { const r = el.getBoundingClientRect(); const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return !!top && (el === top || el.contains(top)); }).catch(() => false);
    if (free) { await b.click({ timeout: 8000 }); return; }
    await page.keyboard.press('Escape').catch(() => {});
    await sleep(700);
  }
  throw new Error('something on the page keeps covering the ' + name + ' button');
};
const away = async () => { await page.keyboard.press('Escape').catch(() => {}); await page.getByText('Status', { exact: true }).first().click({ timeout: 2000 }).catch(() => {}); await sleep(500); };
const grid = () => page.locator('[role=grid]').first();
const row = (n = 1) => grid().locator('[role=row][aria-rowindex="' + (n + 1) + '"]').first();
const scrollGrid = (x) => grid().evaluate((g, x) => { const walk = (el) => { if (el.scrollWidth > el.clientWidth + 5) el.scrollLeft = x < 0 ? 0 : el.scrollLeft + x; for (const c of el.children) walk(c); }; walk(g); }, x);
const colOf = async (name) => {
  const want = name.toLowerCase();
  for (let t = 0; t < 14; t++) {
    const hs = await grid().locator('[role=columnheader]').evaluateAll((els) => els.map((e) => [e.getAttribute('aria-colindex'), (e.innerText || '').replace(/\*/g, '').replace(/\s+/g, ' ').trim().toLowerCase()]));
    const h = hs.find(([, x]) => x === want) || hs.find(([, x]) => x.startsWith(want));
    if (h) return h[0];
    await scrollGrid(t === 0 ? -1 : 400); await sleep(500);
  }
  throw new Error('no column "' + name + '" in the table');
};
const cell = async (name, n = 1) => { const i = await colOf(name); const c = row(n).locator('[role=gridcell][aria-colindex="' + i + '"]').first(); await c.scrollIntoViewIfNeeded().catch(() => {}); return c; };
const textOf = async (c) => ((await c.innerText().catch(() => '')) || '').replace(/\s+/g, ' ').trim();
const typeCell = async (name, value, n = 1) => {
  value = String(value);
  for (let t = 0; t < 3; t++) {
    const c = await cell(name, n);
    if ((await textOf(c)) === value) return;
    await c.dblclick(); await sleep(500);
    await page.keyboard.press('ControlOrMeta+a'); await page.keyboard.type(value); await page.keyboard.press('Enter'); await sleep(1300);
    if ((await textOf(await cell(name, n))) === value) return;
  }
  throw new Error(name + ' did not take ' + value + ' (it shows ' + (await textOf(await cell(name, n))) + ')');
};
const pickCell = async (name, option, n = 1) => {
  const exact = new RegExp('^' + option.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&') + '$');
  for (let t = 0; t < 3; t++) {
    const c = await cell(name, n);
    if ((await textOf(c)) === option) return;
    await c.dblclick(); await sleep(1000);
    const o = page.locator('[role=option]').filter({ hasText: exact }).first();
    if (!(await o.isVisible().catch(() => false))) { await page.keyboard.type(option.slice(0, 6)).catch(() => {}); await sleep(800); }
    if (await o.isVisible().catch(() => false)) { await o.click({ force: true }); await sleep(1300); }
    await away();
    if ((await textOf(await cell(name, n))) === option) return;
  }
  throw new Error(name + ' could not be set to ' + option + ' (it shows ' + (await textOf(await cell(name, n))) + ')');
};
const field = async (label) => {
  let ok = false;
  for (let t = 0; t < 30 && !ok; t++) { if (t) await sleep(500); ok = await page.evaluate((l) => {
    document.querySelectorAll('[data-spine-f]').forEach((e) => e.removeAttribute('data-spine-f'));
    const norm = (s) => (s || '').replace(/\s+/g, ' ').replace(/\s*\*$/, '').trim();
    const lab = [...document.querySelectorAll('[class*="labelWrapper"]')].find((e) => norm(e.textContent) === l && e.getClientRects().length);
    const box = lab && (lab.nextElementSibling || lab.parentElement);
    if (!box) return false; box.setAttribute('data-spine-f', '1'); return true;
  }, label); }
  if (!ok) throw new Error('no field labelled ' + label + ' on this page');
  return page.locator('[data-spine-f="1"]').first();
};
const docNo = async (re) => { const t = await page.getByText(re).first().innerText({ timeout: 20000 }); return (t.match(re) || [t])[0]; };
`;

const openVendorPo = {
  kind: "browser", tool: "browser_run_code_unsafe", host: "quotes.ag-ri.in", url: `${VENDOR}/WkRraw==/{{vpo}}`, what: "open PO {{po}} on the vendor portal",
  code: String.raw`await page.goto('${VENDOR}/WkRraw==/' + V.vpo);
await page.getByText(V.po).first().waitFor({ timeout: 45000 });
await page.getByText('Status', { exact: true }).first().waitFor({ timeout: 30000 });
await sleep(800);`,
};
const step = (what, host, code) => ({ kind: "browser", tool: "browser_run_code_unsafe", host, url: "", what, code });
const base = (block, extra) => ({
  company: 47053, block, recordedAt: new Date().toISOString(), locked: true, markId: 999999999, prelude,
  source: "hand-made 23 Dec 2026 from CT-11's working moves: records opened by number, columns found by header, values from the case",
  ...extra,
});

const recs = [
  base("S-ACK", {
    note: "Vendor portal: opens the PO by its number and clicks Acknowledge PO (skips the click when it is already Acknowledged); then checks Create IR is there. Use it for the vendor step of S-PO after make_po.",
    params: { po: { say: "the PO number, e.g. 6600000753" } },
    lookups: [{ name: "vpo", ds: 1103, title: "{{po}}" }],
    steps: [
      openVendorPo,
      step("click Acknowledge PO and wait for Acknowledged", "quotes.ag-ri.in", String.raw`V.status_before = await statusOf();
if (!/acknowledged/i.test(V.status_before)) { await press('Acknowledge PO'); await sleep(1500); }
V.status = await untilStatus(/acknowledged/i, 30000);`),
      step("check the vendor can raise an IR (Create IR shows)", "quotes.ag-ri.in", String.raw`try { await page.getByRole('button', { name: 'Create IR', exact: true }).first().waitFor({ state: 'visible', timeout: 15000 }); V.create_ir = 'shown'; }
catch { V.create_ir = 'missing'; throw new Error('PO ' + V.po + ' is Acknowledged but the vendor has no Create IR — its Offer / Inspection / Shipment Status did not reach the vendor copy: call procol po_resync, then reload'); }`),
    ],
    outputs: ["status", "create_ir"],
  }),
  base("S-IR", {
    note: "Vendor portal: on the PO clicks Create IR, fills the first line (Qty for Inspection, Lot/Batch Number, Inspection Location, the test PDF as Supporting Documents) and clicks Release IR; answers the new IR number (out.ir). The PO must be Acknowledged (S-ACK).",
    params: {
      po: { say: "the PO number" }, qty: { say: "Qty for Inspection" },
      lot: { say: "Lot/Batch Number", default: "LOT-QA" }, location: { say: "Inspection Location", default: "Chennai Warehouse" },
    },
    lookups: [{ name: "vpo", ds: 1103, title: "{{po}}" }],
    steps: [
      openVendorPo,
      step("Create IR → the Draft IR opens", "quotes.ag-ri.in", String.raw`await press('Create IR');
await page.waitForURL(/ZHBEZw==/, { timeout: 30000 });
await row(1).waitFor({ timeout: 30000 });
await sleep(1200);
V.ir = await docNo(/IR\/\d{4}\/\d+/);`),
      step("fill the line: Qty for Inspection, Lot/Batch Number, Inspection Location", "quotes.ag-ri.in", String.raw`await typeCell('Qty for Inspection', V.qty);
await typeCell('Lot/Batch Number', V.lot);
await typeCell('Inspection Location', V.location);`),
      step("attach the test PDF as Supporting Documents", "quotes.ag-ri.in", String.raw`let done = false, why = '';
for (let t = 0; t < 3 && !done; t++) {
  const c = await cell('Supporting Documents');
  if (!/^(–|-|)$/.test(await textOf(c))) { done = true; break; }
  const drop = page.getByText('Click or drag file').first();
  if (!(await drop.isVisible().catch(() => false))) { await c.click(); await sleep(300); await c.dblclick(); await drop.waitFor({ timeout: 8000 }).catch(() => {}); }
  try {
    const [fc] = await Promise.all([page.waitForEvent('filechooser', { timeout: 10000 }), drop.click()]);
    await fc.setFiles(V.test_doc); await sleep(2500);
    await page.getByRole('button', { name: 'Save' }).last().click(); await sleep(2500);
  } catch (e) { why = String(e && e.message || e).split('\n')[0]; await page.keyboard.press('Escape'); await sleep(800); }
  done = !/^(–|-|)$/.test(await textOf(await cell('Supporting Documents')));
}
if (!done) throw new Error('the Supporting Documents file did not attach ' + why);`),
      step("Release IR and wait for Released", "quotes.ag-ri.in", String.raw`await away();
await press('Release IR');
await sleep(2500);
const said = (await page.locator('.ant-message, .ant-notification, .ant-modal').allInnerTexts()).join(' ').replace(/\s+/g, ' ').trim();
if (/required|cannot|error|fail/i.test(said)) throw new Error('Release IR was refused: ' + said.slice(0, 200));
V.status = await untilStatus(/released/i, 30000);`),
    ],
    outputs: ["ir", "status"],
  }),
  base("S-QAN", {
    note: "Buyer portal: opens the IR by its number, sets every line's Inspection Required = Yes and Assigned To, Mark Reviewed, Create QAN, fills the QAN line (PO Line Item Number, Accepted, Rejected, Result, Inspected By, Remarks) and the Inspection Date (today) / Inspection Time (days), then Release QAN; answers the QAN number (out.qan). The vendor's Acknowledge QAN is NOT in it — do it on screen when the case needs it.",
    params: {
      ir: { say: "the IR number, e.g. IR/2026/136" }, accepted: { say: "Accepted Qty" },
      rejected: { say: "Rejected Qty", default: "0" }, result: { say: "Result (Accepted / Rejected / Rework); empty = Accepted when nothing is rejected, else Rejected", default: "" },
      assigned_to: { say: "Assigned To", default: "Anand P" }, inspected_by: { say: "Inspected By; empty = the Assigned To person", default: "" },
      remarks: { say: "Remarks", default: "QA inspection" }, po_line: { say: "PO Line Item Number", default: "10" }, days: { say: "Inspection Time (days)", default: "1" },
    },
    lookups: [{ name: "bir", ds: 37344, title: "{{ir}}" }],
    steps: [
      step("open {{ir}} on the buyer portal", "cpanel.ag-ri.in", String.raw`await page.goto('${BUYER}/flexi_record/Z3BEWlpr/' + V.bir);
await page.getByText(V.ir).first().waitFor({ timeout: 45000 });
await page.getByText('Status', { exact: true }).first().waitFor({ timeout: 30000 });
await row(1).waitFor({ timeout: 30000 });
await unblock(); await sleep(800);
V.status_before = await statusOf();`),
      step("every line: Inspection Required = Yes, Assigned To; Mark Reviewed", "cpanel.ag-ri.in", String.raw`if (/received/i.test(V.status_before)) {
  const n = Math.max(1, (await grid().locator('[role=row]').count()) - 1);
  for (let i = 1; i <= n; i++) { await pickCell('Inspection Required', 'Yes', i); await pickCell('Assigned To', V.assigned_to, i); }
  await away();
  await press('Mark Reviewed');
  await untilStatus(/reviewed/i, 30000, false);
}`),
      step("Create QAN → the Draft QAN opens", "cpanel.ag-ri.in", String.raw`await press('Create QAN');
await page.waitForURL(/Z3BYWlpr/, { timeout: 40000 });
await row(1).waitFor({ timeout: 30000 });
await sleep(1500);
V.qan = await docNo(/QAN\/\d{4}\/\d+/);`),
      step("fill the QAN line: PO Line Item Number, Accepted, Rejected, Result, Inspected By, Remarks", "cpanel.ag-ri.in", String.raw`await typeCell('PO Line Item Number', V.po_line);
await typeCell('Accepted Qty', V.accepted);
await typeCell('Rejected Qty', V.rejected);
const result = V.result || (Number(V.rejected) > 0 ? 'Rejected' : 'Accepted');
await pickCell('Result', result);
const by = V.inspected_by || V.assigned_to;
if ((await textOf(await cell('Inspected By'))) !== by) await pickCell('Inspected By', by);
await typeCell('Remarks', V.remarks);
V.result = result;
await scrollGrid(-1);`),
      step("Inspection Date = today, Inspection Time (days)", "cpanel.ag-ri.in", String.raw`await away();
await page.getByRole('button', { name: /Show More/ }).first().click({ timeout: 3000 }).catch(() => {});
await sleep(800);
const d = await field('Inspection Date');
if (!/\d{4}/.test(((await d.innerText().catch(() => '')) || '').trim())) {
  const box = page.getByRole('textbox', { name: 'Choose' }).first();
  if (!(await box.isVisible().catch(() => false))) { await d.click(); await sleep(800); }
  await box.click({ timeout: 8000 }); await sleep(800);
  await page.getByText('Today', { exact: true }).last().click({ timeout: 8000 }); await sleep(1200);
}
await away();
if (!/\d{4}/.test(((await (await field('Inspection Date')).innerText().catch(() => '')) || ''))) throw new Error('Inspection Date did not take today');
const tm = await field('Inspection Time (days)');
if ((await tm.innerText()).trim() !== String(V.days)) {
  await tm.click(); await sleep(600);
  const inp = tm.locator('input, textarea').first();
  if (await inp.isVisible().catch(() => false)) { await inp.fill(String(V.days)); await inp.press('Tab'); } else { await page.keyboard.type(String(V.days)); await page.keyboard.press('Tab'); }
  await sleep(1200);
}
await away();
if (!(await (await field('Inspection Time (days)')).innerText()).includes(String(V.days))) throw new Error('Inspection Time (days) did not take ' + V.days);`),
      step("Release QAN and wait for it", "cpanel.ag-ri.in", String.raw`await press('Release QAN');
let said = '';
for (let t = 0; t < 10 && !/released/i.test(said); t++) { await sleep(800); said = (await page.locator('.ant-popover, .ant-message, .ant-notification, .ant-modal').allInnerTexts()).join(' ').replace(/\s+/g, ' ').trim(); if (/required|cannot|error|fail/i.test(said)) break; }
if (!/released/i.test(said)) { const st = await statusOf(); if (!/released/i.test(st)) throw new Error('Release QAN did not go through: ' + (said || st).slice(0, 200)); }
V.status = 'Released';`),
    ],
    outputs: ["qan", "result", "status"],
  }),
];

for (const r of recs) {
  const f = join(DIR, `47053-${r.block}.json`);
  if (existsSync(f) && !JSON.parse(readFileSync(f, "utf8")).locked) copyFileSync(f, `${f}.bak-2312-auto`); // the agent's own recording, kept
  writeFileSync(f, JSON.stringify(r, null, 1));
  console.log("wrote", f.split("/").slice(-1)[0], r.steps.length, "steps");
}
