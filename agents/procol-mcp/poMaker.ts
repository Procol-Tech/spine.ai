/**
 * API PO MAKER (23 Dec 2026 — Aanya: "making a po … is the repeated task for every case … yes build the api po maker").
 *
 * Makes a test PO the way the buyer screen does, by the same requests, with no browser:
 *   1. POST /fx_responses/create_row                     a draft PO (title 65…; the PO number 66… comes with the header)
 *   2. PATCH /fx_responses/<po>                          header fields, one per call, in the screen's order
 *   3. POST /fx_responses/create_row (line datasource)   each line, pointing at the PO
 *   4. POST /fx_automations/trigger_automation           the company's Submit and Release buttons ("… (Test)")
 *   5. the vendor's copy: once Release has linked it, the buyer's resync fields (Offer / Inspection / Shipment Status)
 *      are cleared and set again, so Procol's "Sync PO … Status to Vendor" copies them. Without this the copy keeps blank
 *      statuses and the vendor gets no Create IR (6600000739, 6600000745: the sync runs ~2 s before the copy is filled).
 * Every step is read back from the database before the next; a step that does not land stops with what happened.
 * Values come from agents/po-maker.json, per company. Only the PO it makes is ever changed.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const CONFIG = join(dirname(fileURLToPath(import.meta.url)), "..", "po-maker.json");

type Spec = { option?: string; uuid?: string; text?: string; label?: string };
export interface PoCompany {
  name: string; datasource: number; lineDatasource: number; lineParent: string;
  header: Record<string, Spec>; line: Record<string, Spec>;
  submit: { automation: number; label: string; expect: { status: string } };
  release: { automation: number; label: string; expect: { status: string } };
  vendorCopy?: { datasource: number; link: string };
  resync?: string[];
}
export interface PoMakerDeps {
  api: { raw: (method: string, path: string, opts?: { body?: unknown }) => Promise<{ status: number; ok: boolean; data?: any; code?: string; message?: string }> };
  /** read-only SQL */
  q: (sql: string, params?: unknown[]) => Promise<any[]>;
  enc: (n: number) => string;
  dec: (u: string) => number | null;
  log?: (line: string) => void;
}
export interface MakePoOptions {
  company: number;
  /** override header values by key_attribute, e.g. { qa_required: "No" } (an option label or a text) */
  header?: Record<string, string>;
  quantity?: number;
  unit_price?: number;
  /** how many identical lines (default 1) */
  lines?: number;
  /** stop after the draft ("draft"), after Submit ("submitted") or release it (default "released") */
  upTo?: "draft" | "submitted" | "released";
}
export interface MadePo {
  ok: boolean; company: number; po_number?: string; uuid?: string; id?: number; status?: string;
  vendor_copy?: { id: number; statuses: Record<string, string | null> };
  seconds: number; steps: string[]; error?: string;
}

export function poCompanies(): Record<string, PoCompany> {
  try { return JSON.parse(readFileSync(CONFIG, "utf8")).companies ?? {}; } catch { return {}; }
}
export function poCompany(company: number): PoCompany | null { return poCompanies()[String(company)] ?? null; }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** one line, no headers: Procol's client errors list the request headers (sign-in tokens) after the first line */
const firstLine = (m: unknown) => String(m ?? "").split("\n")[0].replace(/(access-token|lightspeed-token|authorization)[:=]\s*\S+/gi, "$1: …").slice(0, 240);
/** Procol sometimes leaves a request hanging for minutes (23 Dec: + New for 3 min, 504s): say so instead of waiting */
async function within<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let t: NodeJS.Timeout | undefined;
  p.catch(() => { /* an answer that fails after the time limit is no one's to handle (28 Dec: it stopped the tools) */ });
  try {
    return await Promise.race([p, new Promise<T>((_, no) => { t = setTimeout(() => no(new Error(`Procol did not answer ${what} within ${Math.round(ms / 1000)} s (its server is slow or hanging — a Procol problem, not the case)`)), ms); })]);
  } finally { if (t) clearTimeout(t); }
}

export async function makePo(d: PoMakerDeps, o: MakePoOptions): Promise<MadePo> {
  const t0 = Date.now();
  const steps: string[] = [];
  const say = (l: string) => { steps.push(l); d.log?.(l); };
  const out = (r: Partial<MadePo>): MadePo => ({ ok: false, company: o.company, seconds: Math.round((Date.now() - t0) / 100) / 10, steps, ...r });
  const cfg = poCompany(o.company);
  if (!cfg) return out({ error: `no PO maker set-up for company ${o.company} (agents/po-maker.json)` });

  try {
    // the fields, by key_attribute, of the PO, its lines and the vendor's copy
    const dsIds = [cfg.datasource, cfg.lineDatasource, cfg.vendorCopy?.datasource].filter(Boolean);
    const rows = await d.q(`select id, fx_datasource_id ds, key_attribute k, field_type ft from fx_datasource_fields where fx_datasource_id = any($1) and status = 1`, [dsIds]);
    const field = (ds: number, k: string) => {
      const f = rows.find((r) => Number(r.ds) === ds && r.k === k);
      if (!f) throw new Error(`company ${o.company} has no field "${k}" on datasource ${ds}`);
      return f;
    };
    const value = (ds: number, k: string, spec: Spec, override?: string): string => {
      const f = field(ds, k);
      const opts: string[] | undefined = f.ft?.options;
      if (override !== undefined) {
        if (opts) { const i = opts.indexOf(override); if (i < 0) throw new Error(`"${override}" is not an option of ${k} (${opts.join(", ")})`); return String(i); }
        return override;
      }
      if (spec.option !== undefined) {
        const i = (opts ?? []).indexOf(spec.option);
        if (i < 0) throw new Error(`"${spec.option}" is not an option of ${k} (${(opts ?? []).join(", ")})`);
        return String(i);
      }
      return String(spec.uuid ?? spec.text ?? "");
    };
    const DS = d.enc(cfg.datasource), LDS = d.enc(cfg.lineDatasource);
    const read = async (id: number, keys: string[]) => {
      const r = await d.q(`select f.key_attribute k, fr.value v from fx_field_responses fr join fx_datasource_fields f on f.id = fr.fx_datasource_field_id where fr.fx_response_id = $1 and f.key_attribute = any($2)`, [id, keys]);
      return Object.fromEntries(r.map((x) => [x.k, x.v])) as Record<string, string | null>;
    };
    const waitFor = async (what: string, ms: number, test: () => Promise<boolean>) => {
      const end = Date.now() + ms;
      while (Date.now() < end) { if (await test()) return; await sleep(1000); }
      throw new Error(`${what} did not happen within ${Math.round(ms / 1000)} s`);
    };
    const patch = async (uuid: string, ds: string, responses: Array<{ field_uuid: string; value: unknown }>, what: string) => {
      const r = await within(d.api.raw("PATCH", `/fx_responses/${uuid}`, { body: { datasource_uuid: ds, responses } }), 60_000, what);
      if (!r.ok) throw new Error(`${what}: Procol answered ${r.status} ${r.code ?? ""} ${firstLine(r.message)}`.trim());
    };
    // a button: Procol often answers late (6600000749: no answer in 30 s, yet the PO was Submitted) — a late or lost
    // answer is not a failure; the PO's status, read back next, decides
    const press = async (uuid: string, b: PoCompany["submit"]) => {
      try {
        const r = await within(d.api.raw("POST", `/fx_automations/trigger_automation?automation_uuid=${encodeURIComponent(d.enc(b.automation))}`, { body: { fx_response_uuid: uuid, datasource_uuid: DS } }), 90_000, b.label);
        if (!r.ok && r.status >= 400 && r.status < 500) throw new Error(`${b.label}: Procol refused it (${r.status} ${firstLine(r.message)})`);
        if (!r.ok) say(`${b.label}: no clear answer from Procol (${r.status} ${firstLine(r.message)}) — checking the PO's status instead`);
      } catch (e) {
        if (/refused it/.test((e as Error).message)) throw e;
        say(`${b.label}: ${firstLine((e as Error).message)} — checking the PO's status instead`);
      }
    };

    // 1. the draft
    const made = await within(d.api.raw("POST", "/fx_responses/create_row", { body: { datasource_uuid: DS, responses: [] } }), 90_000, "creating the draft PO");
    const uuid: string | undefined = made.data?.response?.uuid ?? made.data?.fx_response_uuid;
    const id = uuid ? d.dec(uuid) : null;
    if (!made.ok || !uuid || !id) return out({ error: `creating the draft PO: Procol answered ${made.status} ${firstLine(made.message)}`.trim() });
    say(`draft ${made.data?.response?.title ?? ""} made (${uuid})`);

    // 2. the header, field by field, in the screen's order (Document Type gives the PO its number)
    for (const [k, spec] of Object.entries(cfg.header)) {
      const v = value(cfg.datasource, k, spec, o.header?.[k]);
      await patch(uuid, DS, [{ field_uuid: d.enc(Number(field(cfg.datasource, k).id)), value: v }], `setting ${k}`);
    }
    const head = await read(id, Object.keys(cfg.header).concat("po_number"));
    const missing = Object.keys(cfg.header).filter((k) => head[k] == null || head[k] === "");
    if (missing.length) return out({ uuid, id, error: `the header did not keep: ${missing.join(", ")}` });
    const po = String(head.po_number ?? "");
    say(`header set: PO ${po} — ${Object.entries(cfg.header).map(([k, s]) => `${k} ${o.header?.[k] ?? s.label ?? s.option ?? s.text ?? s.uuid}`).join(", ")}`);

    // 3. the lines
    const parent = d.enc(Number(field(cfg.lineDatasource, cfg.lineParent).id));
    const lineVals: Record<string, string> = {};
    for (const [k, spec] of Object.entries(cfg.line)) lineVals[k] = value(cfg.lineDatasource, k, spec, k === "quantity" && o.quantity !== undefined ? String(o.quantity) : k === "unit_price" && o.unit_price !== undefined ? String(o.unit_price) : undefined);
    for (let n = 0; n < Math.max(1, Math.min(o.lines ?? 1, 20)); n++) {
      const responses = [{ field_uuid: parent, value: uuid }, ...Object.entries(lineVals).map(([k, v]) => ({ field_uuid: d.enc(Number(field(cfg.lineDatasource, k).id)), value: v }))];
      const lr = await within(d.api.raw("POST", "/fx_responses/create_row", { body: { datasource_uuid: LDS, responses } }), 60_000, "adding a PO line");
      const luuid: string | undefined = lr.data?.response?.uuid ?? lr.data?.fx_response_uuid;
      const lid = luuid ? d.dec(luuid) : null;
      if (!lr.ok || !luuid || !lid) return out({ uuid, id, po_number: po, error: `adding line ${n + 1}: Procol answered ${lr.status} ${firstLine(lr.message)}`.trim() });
      // create_row may keep only the link: set the values again when they did not stick (the screen PATCHes them)
      const got = await read(lid, Object.keys(lineVals));
      const lost = Object.entries(lineVals).filter(([k, v]) => String(got[k] ?? "").replace(/\.0+$/, "") !== v);
      if (lost.length) await patch(luuid, LDS, lost.map(([k, v]) => ({ field_uuid: d.enc(Number(field(cfg.lineDatasource, k).id)), value: v })), `setting line ${n + 1}`);
    }
    say(`${Math.max(1, Math.min(o.lines ?? 1, 20))} line(s): ${Object.entries(cfg.line).map(([k, s]) => `${k} ${lineVals[k] && s.label ? s.label : lineVals[k]}`).join(", ")}`);
    if (o.upTo === "draft") return out({ ok: true, uuid, id, po_number: po, status: (await read(id, ["status"])).status ?? undefined });

    // 4. Submit, then Release — each read back
    const statusIs = (want: string) => async () => String((await read(id, ["status"])).status) === want;
    await press(uuid, cfg.submit);
    try { await waitFor(`${cfg.submit.label} → status ${cfg.submit.expect.status}`, 150_000, statusIs(cfg.submit.expect.status)); } catch (e) {
      const why = (await d.q(`select error_message from fx_automation_logs where fx_automation_id = $1 and event_data->>'response_id' = $2 order by id desc limit 1`, [cfg.submit.automation, String(id)]))[0]?.error_message;
      return out({ uuid, id, po_number: po, status: (await read(id, ["status"])).status ?? undefined, error: `${(e as Error).message}${why ? ` — Procol: ${why}` : ""}` });
    }
    say(`${cfg.submit.label}: status ${cfg.submit.expect.status}`);
    if (o.upTo === "submitted") return out({ ok: true, uuid, id, po_number: po, status: cfg.submit.expect.status });
    await press(uuid, cfg.release);
    await waitFor(`${cfg.release.label} → status ${cfg.release.expect.status}`, 150_000, statusIs(cfg.release.expect.status));
    say(`${cfg.release.label}: status ${cfg.release.expect.status} (Released)`);

    // 5. the vendor's copy, and its statuses
    let vendor_copy: MadePo["vendor_copy"];
    if (cfg.vendorCopy) {
      const link = Number(field(cfg.vendorCopy.datasource, cfg.vendorCopy.link).id);
      let vid = 0;
      await waitFor("the vendor's copy of the PO", 90_000, async () => {
        const r = (await d.q(`select fr.fx_response_id id from fx_field_responses fr join fx_responses r on r.id = fr.fx_response_id where fr.fx_datasource_field_id = $1 and fr.value = $2 and r.status = 1 order by fr.id desc limit 1`, [link, uuid]))[0];
        vid = Number(r?.id ?? 0);
        return vid > 0;
      });
      const keys = cfg.resync ?? [];
      // Procol sets the buyer's own statuses (Open) a few seconds after Release (6600000747: read at once, both sides
      // were still blank and nothing was put right) — wait for them first
      let want: Record<string, string | null> = {};
      await waitFor("the PO's own statuses after release", 45_000, async () => { want = await read(id, keys); return keys.every((k) => want[k] != null); }).catch(() => {});
      await sleep(3000); // let Procol's own sync land before judging the copy
      let vs = await read(vid, keys);
      const off = keys.filter((k) => want[k] != null && vs[k] !== want[k]);
      if (off.length) {
        for (const k of off) {
          const fu = d.enc(Number(field(cfg.datasource, k).id));
          await patch(uuid, DS, [{ field_uuid: fu, value: null }], `clearing ${k}`);
          await sleep(1500);
          await patch(uuid, DS, [{ field_uuid: fu, value: want[k] }], `setting ${k} again`);
        }
        await waitFor("the vendor's copy taking the statuses", 45_000, async () => { vs = await read(vid, keys); return off.every((k) => vs[k] === want[k]); });
        say(`vendor's copy: ${off.join(", ")} were blank (Procol's sync ran before the copy was filled) — set again, now ${off.map((k) => `${k} ${vs[k]}`).join(", ")}`);
      } else say(`vendor's copy: ${keys.map((k) => `${k} ${vs[k]}`).join(", ")}`);
      vendor_copy = { id: vid, statuses: vs };
    }
    return out({ ok: true, uuid, id, po_number: po, status: cfg.release.expect.status, vendor_copy });
  } catch (e) {
    return out({ error: firstLine((e as Error).message) });
  }
}

/**
 * Put right the vendor's copy of an already released PO of ours whose statuses stayed blank (the same race).
 * Used on 6600000739 by hand on 23 Dec; the agent can call it for a PO a case made on screen.
 */
export async function resyncVendorCopy(d: PoMakerDeps, company: number, poUuid: string): Promise<{ ok: boolean; note: string }> {
  const cfg = poCompany(company);
  if (!cfg?.vendorCopy || !cfg.resync?.length) return { ok: false, note: `no vendor-copy set-up for company ${company}` };
  const id = d.dec(poUuid);
  if (!id) return { ok: false, note: "the PO id does not decode" };
  const rows = await d.q(`select id, fx_datasource_id ds, key_attribute k from fx_datasource_fields where fx_datasource_id = any($1) and status = 1`, [[cfg.datasource, cfg.vendorCopy.datasource]]);
  const fid = (ds: number, k: string) => Number(rows.find((r) => Number(r.ds) === ds && r.k === k)?.id ?? 0);
  const read = async (rid: number) => Object.fromEntries((await d.q(`select f.key_attribute k, fr.value v from fx_field_responses fr join fx_datasource_fields f on f.id = fr.fx_datasource_field_id where fr.fx_response_id = $1 and f.key_attribute = any($2)`, [rid, cfg.resync])).map((x) => [x.k, x.v])) as Record<string, string | null>;
  const vid = Number((await d.q(`select fr.fx_response_id id from fx_field_responses fr join fx_responses r on r.id = fr.fx_response_id where fr.fx_datasource_field_id = $1 and fr.value = $2 and r.status = 1 order by fr.id desc limit 1`, [fid(cfg.vendorCopy.datasource, cfg.vendorCopy.link), poUuid]))[0]?.id ?? 0);
  if (!vid) return { ok: false, note: "this PO has no vendor's copy yet (is it released?)" };
  const want = await read(id);
  let vs = await read(vid);
  const off = cfg.resync.filter((k) => want[k] != null && vs[k] !== want[k]);
  if (!off.length) return { ok: true, note: `vendor's copy already right: ${cfg.resync.map((k) => `${k} ${vs[k]}`).join(", ")}` };
  const DS = d.enc(cfg.datasource);
  for (const k of off) {
    const fu = d.enc(fid(cfg.datasource, k));
    for (const value of [null, want[k]]) {
      const r = await d.api.raw("PATCH", `/fx_responses/${poUuid}`, { body: { datasource_uuid: DS, responses: [{ field_uuid: fu, value }] } });
      if (!r.ok) return { ok: false, note: `setting ${k}: Procol answered ${r.status} ${firstLine(r.message)}` };
      await sleep(1500);
    }
  }
  for (let i = 0; i < 30; i++) { vs = await read(vid); if (off.every((k) => vs[k] === want[k])) break; await sleep(1000); }
  const ok = off.every((k) => vs[k] === want[k]);
  return { ok, note: `${off.join(", ")} set again on the buyer's PO → vendor's copy now ${cfg.resync.map((k) => `${k} ${vs[k]}`).join(", ")}` };
}
