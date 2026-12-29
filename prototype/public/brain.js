/**
 * #/brain — everything spine has learned or been taught, per client (23 Dec 2026). Server: src/brain/brain.ts, /api/brain.
 * The client is the one picked at the top of the page (#client). Teach it a rule, edit or forget what it learned,
 * download it all as a Claude skill. Every case agent reads the taught rules, corrections and common steps first.
 */
(() => {
  const q = (s) => document.querySelector(s);
  const root = () => q("#brain-root");
  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
  const day = (iso) => { const d = new Date(iso); return !iso || isNaN(d) ? "" : d.toLocaleDateString("en-GB", { day: "numeric", month: "short" }); };
  const B = { items: [], who: "all", find: "", open: new Set(["taught", "common", "correction"]), editing: "", busy: false, msg: "" };

  const SECTIONS = [
    ["taught", "What you taught it", "Every case on this client is told these first. Your words win over everything else."],
    ["common", "How this client does things", "Your common steps, the fastest way to do each, and the clicks it recorded so it can replay them."],
    ["correction", "Your step corrections", "Steps you fixed while a case ran. That case keeps your steps; your note goes to every case here."],
    ["answer", "Product answers", "What you told it Procol does. It uses these instead of asking again."],
    ["howto", "How stuck steps were done", "When a step got stuck and you said how."],
    ["watch", "Side effects it checks", "Things to check after an action, learned from earlier cases."],
    ["lesson", "Lessons from its own mistakes", "Rules it learned on earlier runs, so the same mistake doesn't happen twice."],
    ["note", "Run rules", "Rules every case agent reads before it starts."],
  ];

  const client = () => {
    const sel = q("#client");
    const id = Number(sel?.value) || 0;
    const name = sel?.selectedOptions?.[0]?.textContent?.replace(/\s*\(?\d+\)?\s*$/, "").trim() || (id ? `client ${id}` : "");
    return { id, name: name ? `${name}${id ? ` (${id})` : ""}` : "" };
  };

  async function load() {
    if (!root()) return;
    const c = client();
    const r = await fetch(`/api/brain?c=${c.id}&name=${encodeURIComponent(c.name)}`, { cache: "no-store" }).then((x) => x.json()).catch(() => null);
    B.items = r?.items || [];
    paint();
  }

  function itemHtml(i) {
    const editing = B.editing === i.id;
    const text = i.kind === "taught" ? i.title : i.body.join("\n");
    const stats = i.stats ? `<span class="br-stat ${i.stats.lastOk === false ? "bad" : i.stats.lastOk ? "ok" : ""}">${plural(i.stats.steps, "step")} · replayed ${i.stats.replays}×${i.stats.lastOk === null ? "" : i.stats.lastOk ? " · last one worked" : " · last one stopped part-way"}</span>` : "";
    return `<li class="br-item" data-id="${esc(i.id)}">
      <div class="br-item-top">
        <span class="br-from ${i.from}">${i.from === "you" ? "You" : "Learned"}</span>
        <b class="br-title">${esc(i.title)}</b>
      </div>
      ${editing ? `<textarea class="br-edit" rows="${Math.min(12, text.split("\n").length + 1)}">${esc(text)}</textarea>
        <div class="br-actions"><button class="br-btn primary br-save">Save</button><button class="br-btn br-cancel">Cancel</button></div>`
        : i.body.length ? `<ul class="br-body">${i.body.slice(0, 14).map((b) => `<li>${esc(b)}</li>`).join("")}${i.body.length > 14 ? `<li class="br-more">…and ${i.body.length - 14} more</li>` : ""}</ul>` : ""}
      <div class="br-meta">${stats}<span>${esc(i.source)}${i.at ? ` · ${day(i.at)}` : ""}</span><span>Used: ${esc(i.used)}</span>
        ${!editing && (i.edit || i.forget) ? `<span class="br-tools">${i.edit ? `<button class="br-link br-do-edit">Edit</button>` : ""}${i.forget ? `<button class="br-link bad br-forget">Forget</button>` : ""}</span>` : ""}</div>
    </li>`;
  }

  function paint() {
    const el = root();
    if (!el) return;
    const c = client();
    const f = B.find.trim().toLowerCase();
    const shown = B.items.filter((i) => (B.who === "all" || i.from === B.who) && (!f || `${i.title} ${i.body.join(" ")}`.toLowerCase().includes(f)));
    const mine = B.items.filter((i) => i.from === "you").length;
    const week = B.items.filter((i) => i.at && Date.now() - new Date(i.at) < 7 * 864e5).length;
    const recs = B.items.filter((i) => i.stats);
    const newest = [...B.items].filter((i) => i.at && i.kind !== "lesson" && i.kind !== "note").sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 5);
    el.innerHTML = `<div class="br-wrap">
      <div class="br-tiles">
        <div class="br-tile"><b>${B.items.length}</b><span>things it knows</span></div>
        <div class="br-tile"><b>${mine}</b><span>from you</span></div>
        <div class="br-tile"><b>${B.items.length - mine}</b><span>learned on runs</span></div>
        <div class="br-tile"><b>${week}</b><span>new this week</span></div>
        <div class="br-tile"><b>${recs.length}</b><span>steps it can replay</span></div>
      </div>

      <section class="br-card br-teach">
        <div class="br-head"><h3>Teach it something</h3><span class="br-hint">One rule in your own words. Every case on ${esc(c.name || "this client")} follows it from the next run.</span></div>
        <textarea id="br-new" rows="2" placeholder="e.g. Submit a PO with Submit PO (Test), never Send for Validation"></textarea>
        <div class="br-actions"><label class="br-all"><input type="checkbox" id="br-every"> For every client</label><button class="br-btn primary" id="br-teach" ${B.busy ? "disabled" : ""}>Teach it</button>${B.msg ? `<span class="br-msg">${esc(B.msg)}</span>` : ""}</div>
      </section>

      ${newest.length ? `<section class="br-card"><div class="br-head"><h3>Newest</h3></div><ol class="br-feed">${newest.map((i) => `<li><span class="br-from ${i.from}">${i.from === "you" ? "You" : "Learned"}</span><span class="br-feed-t">${esc(i.title)}</span><span class="br-feed-d">${day(i.at)}</span></li>`).join("")}</ol></section>` : ""}

      <div class="br-bar">
        <div class="br-seg">${[["all", "All"], ["you", "From you"], ["platform", "Learned on runs"]].map(([k, w]) => `<button class="${B.who === k ? "on" : ""}" data-who="${k}">${w}</button>`).join("")}</div>
        <input id="br-find" placeholder="Search what it knows" value="${esc(B.find)}">
        <a class="br-btn" href="/api/brain/skill?c=${c.id}&name=${encodeURIComponent(c.name)}" download>Download as a skill</a>
      </div>

      ${SECTIONS.map(([k, h, why]) => {
        const its = shown.filter((i) => i.kind === k);
        if (!its.length) return "";
        const open = B.open.has(k) || !!f;
        return `<section class="br-card br-sec ${open ? "open" : ""}" data-sec="${k}">
          <button class="br-sec-head"><span class="br-caret" aria-hidden="true">›</span><h3>${h}</h3><span class="br-count">${its.length}</span><span class="br-hint">${why}</span></button>
          ${open ? `<ol class="br-list">${its.map(itemHtml).join("")}</ol>` : ""}
        </section>`;
      }).join("") || `<p class="br-hint">Nothing matches.</p>`}
    </div>`;
  }

  async function post(path, body) {
    return fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then((x) => x.json()).catch(() => ({}));
  }

  document.addEventListener("click", async (e) => {
    if (!root()?.contains(e.target)) return;
    const t = e.target;
    const id = t.closest(".br-item")?.dataset.id;
    if (t.closest("#br-teach")) {
      const text = q("#br-new")?.value.trim();
      if (!text) return;
      B.busy = true; paint();
      const r = await post("/api/brain/teach", { c: client().id, text, all: q("#br-every")?.checked });
      B.busy = false; B.msg = r.ok ? "Saved. The next case follows it." : r.why || "Couldn't save it.";
      B.open.add("taught");
      return load();
    }
    if (t.closest("[data-who]")) { B.who = t.closest("[data-who]").dataset.who; return paint(); }
    if (t.closest(".br-sec-head")) { const k = t.closest(".br-sec").dataset.sec; B.open.has(k) ? B.open.delete(k) : B.open.add(k); return paint(); }
    if (t.closest(".br-do-edit")) { B.editing = id; return paint(); }
    if (t.closest(".br-cancel")) { B.editing = ""; return paint(); }
    if (t.closest(".br-save")) {
      const text = t.closest(".br-item").querySelector(".br-edit")?.value || "";
      await post("/api/brain/edit", { id, text });
      B.editing = "";
      return load();
    }
    if (t.closest(".br-forget")) {
      if (!confirm("Forget this? Cases stop using it from the next run.")) return;
      await post("/api/brain/forget", { id });
      return load();
    }
  });
  document.addEventListener("input", (e) => {
    if (e.target.id !== "br-find") return;
    B.find = e.target.value;
    const pos = e.target.selectionStart;
    paint();
    const n = q("#br-find"); n?.focus(); n?.setSelectionRange(pos, pos);
  });

  const onView = () => { if (/^#\/brain\b/.test(location.hash)) load(); };
  window.addEventListener("hashchange", onView);
  document.addEventListener("change", (e) => { if (e.target.id === "client" && /^#\/brain\b/.test(location.hash)) load(); });
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", onView); else onView();
})();
