import { asSkill, brain, editItem, forgetItem, teach } from "../brain/brain.js";
import type { RouteHandler } from "./index.js";

/**
 * The Brain (src/brain/brain.ts, 23 Dec 2026) — everything spine learned or was taught, per client.
 *   GET  /api/brain?c=47053&name=GMMCO        → { items }
 *   POST /api/brain/teach  { c, text, all }  → a rule every case agent on the client (or every client) is told
 *   POST /api/brain/forget { id }            → stops being used
 *   POST /api/brain/edit   { id, text }      → a taught rule or a fast way, reworded
 *   GET  /api/brain/skill?c=&name=           → the same, as a Claude SKILL.md (download)
 */
export const handle: RouteHandler = async (ctx) => {
  if (!ctx.path.startsWith("/api/brain")) return false;
  const c = Number(ctx.url.searchParams.get("c")) || 0;
  const name = ctx.url.searchParams.get("name")?.trim() || (c ? `client ${c}` : "every client");
  if (ctx.path === "/api/brain") return ctx.json({ company: c, name, items: brain(c, name) }), true;
  if (ctx.path === "/api/brain/skill") {
    const md = asSkill(c, name);
    ctx.res.writeHead(200, { "content-type": "text/markdown; charset=utf-8", "content-disposition": `attachment; filename="SKILL-${c || "all"}.md"` });
    ctx.res.end(md);
    return true;
  }
  if (ctx.req.method !== "POST") return false;
  const b = await ctx.body();
  if (ctx.path === "/api/brain/teach") {
    const text = String(b?.text ?? "").trim();
    if (!text) return ctx.json({ why: "Type what it should learn." }, 400), true;
    return ctx.json({ ok: true, taught: teach(b?.all ? 0 : Number(b?.c) || 0, text) }), true;
  }
  if (ctx.path === "/api/brain/forget") return ctx.json({ ok: forgetItem(String(b?.id ?? "")) }), true;
  if (ctx.path === "/api/brain/edit") return ctx.json({ ok: editItem(String(b?.id ?? ""), String(b?.text ?? "")) }), true;
  return false;
};
