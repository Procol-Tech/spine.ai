/**
 * THE BRAIN (23 Dec 2026, Aanya: "a module named brain in the sidebar where all the things that i correct or u learn
 * get fed, in a representable way, like a claude skill … a healer / feedback loop so my product becomes smarter day by day").
 *
 * Everything spine knows about running a client's cases, in ONE place, read from where each piece already lives:
 *   taught      what the tester typed into the Brain ("Teach it")              data/brain/taught.json        ← new
 *   common      a client's common steps (S-PO …), their fast way, the recorded clicks
 *                                                                              data/workflows/common-steps/
 *   correction  "Correct the steps" on a running case                          data/step-corrections.jsonl
 *   answer      answers to product questions (sessions, Product questions)     data/learned/product-*.json
 *   howto       how a stuck step was done, told by the tester                  data/learned/how-to.json
 *   watch       side effects to check after an action                          data/learned/side-effects.json
 *   lesson      rules the platform learned from its own mistakes               docs/LESSONS.md
 *   note        run rules every case agent reads                               CLAUDE.md
 *
 * The loop: every agent case is told the taught rules, the corrections and the common steps before it plans
 * (claudeCase.ts caseText → brainPrompt / correctionWords / commonStepsPrompt), and every run adds to them
 * (fast ways, recordings, lessons). Forget = it stops being used. "Download as a skill" = the same, as a SKILL.md.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { corrections } from "../claude/stepCorrections.js";
import { forget, forgotten } from "./forgotten.js";

const PROTO = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const ROOT = resolve(PROTO, "..");
const DATA = join(PROTO, "data");
const TAUGHT = join(DATA, "brain", "taught.json");
const COMMON = join(DATA, "workflows", "common-steps");
const RECS = join(COMMON, "recordings");

export type BrainKind = "taught" | "common" | "correction" | "answer" | "howto" | "watch" | "lesson" | "note";
export interface BrainItem {
  id: string;
  kind: BrainKind;
  title: string;
  body: string[];
  /** who it came from: the tester, or the platform on a run */
  from: "you" | "platform";
  /** where it came from, in words ("you, 22 Dec", "run spine-2212 CT-6") */
  source: string;
  at: string;
  /** "GMMCO (47053)" or "every client" */
  scope: string;
  /** what uses it */
  used: string;
  edit?: boolean;
  forget?: boolean;
  /** a recording: how often it replayed, did the last one work */
  stats?: { replays: number; lastOk: boolean | null; steps: number; lastAt?: string };
}
export interface Taught { id: string; company: number; text: string; at: string }

const read = <T>(f: string, d: T): T => { try { return JSON.parse(readFileSync(f, "utf8")) as T; } catch { return d; } };
const lines = (s: string) => s.split("\n").map((x) => x.trim()).filter(Boolean);

// ── what the tester teaches ───────────────────────────────────────────────────
export function taught(company?: number): Taught[] {
  return read<Taught[]>(TAUGHT, []).filter((t) => company === undefined || t.company === 0 || t.company === company);
}
export function teach(company: number, text: string): Taught {
  const all = read<Taught[]>(TAUGHT, []);
  const t = { id: `t${Date.now().toString(36)}`, company, text: text.trim(), at: new Date().toISOString() };
  all.push(t);
  mkdirSync(dirname(TAUGHT), { recursive: true });
  writeFileSync(TAUGHT, JSON.stringify(all, null, 1));
  return t;
}

/** what every agent case on this client is told first (claudeCase.ts caseText) */
export function brainPrompt(company: number): string {
  const mine = taught(company);
  if (!mine.length) return "";
  return `\nWHAT THE TESTER TAUGHT YOU (the Brain) — these come first; where a step or a common step says otherwise, do it THIS way:\n${mine.map((t) => `- ${t.text}${t.company ? "" : " (every client)"}`).join("\n")}\n`;
}

// ── reading everything ────────────────────────────────────────────────────────
const day = (iso: string) => { const d = new Date(iso); return isNaN(+d) ? "" : d.toLocaleDateString("en-GB", { day: "numeric", month: "short" }); };
const sourceWords = (s: string) => (s === "tester" ? "you" : /^run /.test(s) ? s.replace(/^run /, "run ") : s);

function commonItems(company: number, name: string): BrainItem[] {
  const out: BrainItem[] = [];
  const cs = read<any>(join(COMMON, `${company}.json`), null);
  if (!cs) return out;
  for (const b of cs.blocks ?? []) {
    const code = String(b.code).toUpperCase();
    out.push({ id: `blk-${company}-${code}`, kind: "common", title: `${code} — ${b.title}`, body: b.body ?? [], from: "you", source: "you", at: cs.updatedAt, scope: name, used: `every ${name} case that does ${code}` });
    const fw = cs.fast?.[code];
    if (fw) out.push({ id: `fast-${company}-${code}`, kind: "common", title: `${code} — the fast way`, body: fw.lines, from: fw.source === "tester" ? "you" : "platform", source: sourceWords(fw.source), at: fw.at, scope: name, used: `how ${code} is done by hand`, edit: true, forget: true });
    const rec = read<any>(join(RECS, `${company}-${code}.json`), null);
    if (rec) {
      const steps = (rec.steps ?? []).map((s: any) => s.what || (s.kind === "tool" ? `procol ${s.tool}` : String(s.code ?? "").split("\n")[0].slice(0, 90))).filter((w: string) => w && !/^await new Promise/.test(w));
      out.push({ id: `rec-${company}-${code}`, kind: "common", title: `${code} — recorded clicks`, body: steps.slice(0, 40), from: "platform", source: sourceWords(rec.source ?? ""), at: rec.recordedAt, scope: name, used: `replayed without the AI before ${code} is done by hand`, forget: true,
        stats: { replays: rec.replays ?? 0, lastOk: rec.lastReplay ? !!rec.lastReplay.ok : null, steps: rec.steps?.length ?? 0, lastAt: rec.lastReplay?.at } });
    }
  }
  return out;
}

function lessonItems(): BrainItem[] {
  const f = join(ROOT, "docs", "LESSONS.md");
  if (!existsSync(f)) return [];
  const out: BrainItem[] = [];
  let head = "", cur: string[] | null = null, n = 0;
  const flush = () => {
    if (!cur?.length) return;
    const first = cur[0].replace(/^(\d+\.|-)\s*/, "").replace(/\*\*/g, "");
    const date = (head + " " + cur.join(" ")).match(/\b(\d{1,2}) (Oct|Nov|Dec)\b/);
    out.push({ id: `les-${++n}`, kind: "lesson", title: first.slice(0, 220), body: cur.slice(1).map((l) => l.replace(/^[-*]\s*/, "").replace(/\*\*/g, "")), from: "platform", source: head || "lessons", at: date ? new Date(`${date[1]} ${date[2]} 2026`).toISOString() : "", scope: "every client", used: "how spine is built — read before changing it" });
    cur = null;
  };
  for (const raw of readFileSync(f, "utf8").split("\n")) {
    if (/^#{2,3} /.test(raw)) { flush(); head = raw.replace(/^#+\s*/, ""); continue; }
    if (/^(\d+\.|-) /.test(raw)) { flush(); cur = [raw.trim()]; continue; }
    if (cur && /^\s+\S/.test(raw)) cur.push(raw.trim());
    else if (!raw.trim()) continue;
    else flush();
  }
  flush();
  return out.filter((x) => x.title.length > 12);
}

function noteItems(): BrainItem[] {
  const f = join(ROOT, "CLAUDE.md");
  if (!existsSync(f)) return [];
  return readFileSync(f, "utf8").split(/\n(?=## )/).filter((s) => s.startsWith("## ")).map((s, i) => {
    const [h, ...rest] = s.split("\n");
    return { id: `note-${i + 1}`, kind: "note" as const, title: h.replace(/^##\s*/, ""), body: lines(rest.join("\n")).map((l) => l.replace(/^[-*]\s*/, "").replace(/\*\*/g, "")), from: "platform" as const, source: "run rules (CLAUDE.md)", at: "", scope: "every client", used: "read by every case agent" };
  });
}

/** everything the Brain holds for this client (and what holds for every client), newest first within a kind */
export function brain(company: number, name = `client ${company}`): BrainItem[] {
  const off = forgotten();
  const scope = (c: number) => (c ? (c === company ? name : `client ${c}`) : "every client");
  const items: BrainItem[] = [
    ...taught(company).map((t) => ({ id: `taught-${t.id}`, kind: "taught" as const, title: t.text, body: [], from: "you" as const, source: "you", at: t.at, scope: scope(t.company), used: "told to every case agent before it plans", edit: true, forget: true })),
    ...commonItems(company, name),
    ...corrections().filter((c) => c.companyId === company).map((c) => ({ id: `corr-${c.at}`, kind: "correction" as const, title: c.note || `${c.caseId}: steps corrected`, body: [`${c.caseId} — the steps you gave:`, ...c.after.map((s, i) => `${i + 1}. ${s}`)], from: "you" as const, source: `you, on ${c.caseId}`, at: c.at, scope: name, used: `${c.caseId} runs these steps; the note goes to every ${name} case`, forget: true })),
    ...read<any[]>(join(DATA, "learned", "product-answers.json"), []).map((a, i) => ({ id: `ans-${i}`, kind: "answer" as const, title: a.question, body: [a.answer], from: "you" as const, source: a.topic ? `you, on "${a.topic}"` : "you", at: a.at, scope: "every client", used: "answers the same question next time" })),
    ...Object.values(read<Record<string, any>>(join(DATA, "learned", "product-facts.json"), {})).map((a: any) => ({ id: `fact-${a.key}`, kind: "answer" as const, title: a.question, body: [[].concat(a.answer ?? []).join(", ")], from: "you" as const, source: `you (${a.module})`, at: a.at, scope: "every client", used: "what spine believes about the product" })),
    ...read<any[]>(join(DATA, "learned", "how-to.json"), []).map((h, i) => ({ id: `how-${i}`, kind: "howto" as const, title: String(h.need).replace(/\s*\(it did not work:.*$/s, "").slice(0, 200), body: [h.how], from: "you" as const, source: "you, on a stuck step", at: h.at, scope: "every client", used: "the next time that step is stuck" })),
    ...read<any[]>(join(DATA, "learned", "side-effects.json"), []).map((s, i) => ({ id: `side-${i}`, kind: "watch" as const, title: s.when, body: [`Check: ${s.check}`, `Should: ${s.should}`], from: "platform" as const, source: s.from ? `case ${s.from}` : "a run", at: s.at, scope: "every client", used: "checked after that action" })),
    ...lessonItems(),
    ...noteItems(),
  ];
  return items.filter((x) => !off.has(x.id));
}

// ── changing it ───────────────────────────────────────────────────────────────
/** Forget: it stops being used. Taught rules and fast ways are removed; a recording is deleted; the rest is hidden. */
export function forgetItem(id: string): boolean {
  if (id.startsWith("taught-")) {
    const all = read<Taught[]>(TAUGHT, []);
    const next = all.filter((t) => `taught-${t.id}` !== id);
    writeFileSync(TAUGHT, JSON.stringify(next, null, 1));
    return next.length < all.length;
  }
  let m = id.match(/^fast-(\d+)-(.+)$/);
  if (m) {
    const f = join(COMMON, `${m[1]}.json`);
    const cs = read<any>(f, null);
    if (!cs?.fast?.[m[2]]) return false;
    delete cs.fast[m[2]];
    writeFileSync(f, JSON.stringify(cs, null, 1));
    return true;
  }
  m = id.match(/^rec-(\d+)-(.+)$/);
  if (m) {
    const f = join(RECS, `${m[1]}-${m[2]}.json`);
    if (!existsSync(f)) return false;
    rmSync(f);
    return true;
  }
  if (/^corr-/.test(id)) { forget(id); return true; }
  return false;
}

/** Edit a taught rule or a fast way (one line each); an edited fast way becomes the tester's, never overwritten by runs */
export function editItem(id: string, text: string): boolean {
  if (id.startsWith("taught-")) {
    const all = read<Taught[]>(TAUGHT, []);
    const t = all.find((x) => `taught-${x.id}` === id);
    if (!t || !text.trim()) return false;
    t.text = text.trim();
    writeFileSync(TAUGHT, JSON.stringify(all, null, 1));
    return true;
  }
  const m = id.match(/^fast-(\d+)-(.+)$/);
  if (m) {
    const f = join(COMMON, `${m[1]}.json`);
    const cs = read<any>(f, null);
    if (!cs?.fast?.[m[2]]) return false;
    cs.fast[m[2]] = { lines: lines(text), at: new Date().toISOString(), source: "tester" };
    writeFileSync(f, JSON.stringify(cs, null, 1));
    return true;
  }
  return false;
}

// ── the same thing, as a Claude skill ─────────────────────────────────────────
const KIND_HEAD: Record<BrainKind, string> = {
  taught: "What the tester taught", common: "How this client does things", correction: "The tester's step corrections",
  answer: "Product answers", howto: "How stuck steps were done", watch: "Side effects to check", lesson: "Lessons from earlier runs", note: "Run rules",
};
export function asSkill(company: number, name: string): string {
  const items = brain(company, name);
  const slug = name.toLowerCase().replace(/\(.*?\)/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || `client-${company}`;
  const parts = [
    "---",
    `name: procol-${slug}-brain`,
    `description: How to test Procol for ${name} — the tester's rules and corrections, the client's common steps and their fastest way, product answers, and the lessons spine learned on earlier runs. Read before planning or running any ${name} test case.`,
    "---",
    "",
    `# ${name} — what spine has learned`,
    "",
    `Made by spine.ai's Brain on ${day(new Date().toISOString())}. Where two rules disagree, the tester's own words win.`,
  ];
  for (const k of Object.keys(KIND_HEAD) as BrainKind[]) {
    const its = items.filter((i) => i.kind === k);
    if (!its.length) continue;
    parts.push("", `## ${KIND_HEAD[k]}`, "");
    for (const i of its) {
      if (i.stats) { parts.push(`- **${i.title}** — ${i.stats.steps} steps, replayed ${i.stats.replays}×${i.stats.lastOk === null ? "" : i.stats.lastOk ? ", last replay worked" : ", last replay stopped part-way"}`); continue; }
      parts.push(`- **${i.title}**${i.source ? ` _(${i.source}${i.at ? `, ${day(i.at)}` : ""})_` : ""}`);
      for (const b of i.body) parts.push(`  - ${b}`);
    }
  }
  return parts.join("\n") + "\n";
}

/** for tests / the page: which recordings exist (company → codes) */
export function recordedBlocks(company: number): string[] {
  try { return readdirSync(RECS).filter((f) => f.startsWith(`${company}-`)).map((f) => f.slice(String(company).length + 1).replace(/\.json$/, "")); } catch { return []; }
}
