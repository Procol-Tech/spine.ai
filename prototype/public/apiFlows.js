/**
 * API TESTS OF A SHEET (28 Dec 2026, Aanya: "if the user also wants the api automation of the same then he should
 * be able to do so"). A card on the Test sheets page, under "Run the whole sheet".
 *
 * Every case run in the browser records its API calls (claude/apiCapture.ts). Here: Build turns those recordings into
 * API tests, Run runs them (Playwright, no browser), Postman downloads the same tests as a collection + environment.
 * Data: /api/api-flows (routes/apiFlows.ts). sheets.js redraws the page often, so the card re-attaches itself.
 */
(function () {
  const q = (s, el = document) => el.querySelector(s);
  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  const PILL = { passed: "ok", failed: "bad", "not run": "idle" };
  const WORD = { passed: "Pass", failed: "Fail", "not run": "Not run" };
  const A = { sheet: "", data: null, off: "", run: null, open: new Set(), busy: "" };

  const sheetNow = () => q("#sht-sheet")?.value || "";

  async function load() {
    A.sheet = sheetNow();
    if (!A.sheet) { A.data = null; return paint(); }
    const r = await fetch(`/api/api-flows?sheet=${encodeURIComponent(A.sheet)}`, { cache: "no-store" }).catch(() => null);
    if (!r || r.status === 404) { A.off = "Restart spine once to turn on API tests (added 28 Dec)."; A.data = null; return paint(); }
    A.off = "";
    A.data = await r.json().catch(() => null);
    paint();
  }

  function caseRow(c) {
    const res = c.result;
    const pill = res ? `<span class="pill ${PILL[res.status] || "idle"}">${WORD[res.status] || esc(res.status)}</span>` : c.flow ? `<span class="pill idle">Ready</span>` : c.recorded ? `<span class="pill idle">Recorded</span>` : `<span class="sht-muted">—</span>`;
    const what = c.flow
      ? `${c.flow.steps} calls · ${c.flow.checks} checks${c.flow.placeholders ? ` · ${c.flow.placeholders} done by a tool` : ""}${c.flow.stale ? ` · <b>newer recording: Build</b>` : ""}`
      : c.recorded ? `${c.recorded.calls} calls recorded — Build to make the test` : "Not run in the browser yet";
    const open = A.open.has(c.id);
    const detail = open ? `<tr class="apf-detail"><td colspan="4">
        ${res?.failed?.length ? `<div><b>What failed</b><ul>${res.failed.map((f) => `<li>${esc(f)}</li>`).join("")}</ul></div>` : res ? `<div>${esc(res.why || "Every check held.")}</div>` : ""}
        ${c.flow?.notes?.length ? `<div class="sht-muted"><b>Before trusting it</b><ul>${c.flow.notes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul></div>` : ""}
        ${c.flow ? `<div class="sht-cardfoot"><a class="sht-link" href="/api/api-flows/flow?sheet=${encodeURIComponent(A.sheet)}&case=${encodeURIComponent(c.id)}" target="_blank" rel="noopener">See the calls and checks</a><span class="sht-grow"></span>
          <button class="btn" data-apf-review="${esc(c.id)}" data-undo="${c.flow.review === "reviewed" ? "1" : ""}">${c.flow.review === "reviewed" ? "Checked ✓ (undo)" : "I checked this test"}</button></div>` : ""}
      </td></tr>` : "";
    return `<tr data-apf-case="${esc(c.id)}" style="cursor:pointer"><td><b>${esc(c.id)}</b></td><td>${esc(c.title)}<br><small class="sht-muted">${what}</small></td><td>${pill}</td><td><small class="sht-muted">${res ? esc(new Date(res.at).toLocaleString()) : ""}</small></td></tr>${detail}`;
  }

  function html() {
    if (A.off) return `<div class="sht-cardhead"><b>API tests of this sheet</b></div><p class="sht-muted">${esc(A.off)}</p>`;
    const d = A.data;
    if (!d) return `<div class="sht-cardhead"><b>API tests of this sheet</b></div><p class="sht-muted">Pick a sheet.</p>`;
    const ready = d.flows, rec = d.recorded;
    const run = A.run;
    const done = d.cases.filter((c) => c.result);
    const pass = done.filter((c) => c.result.status === "passed").length, fail = done.filter((c) => c.result.status === "failed").length;
    const busy = A.busy || (run?.live ? `Running ${run.cases} API test${run.cases === 1 ? "" : "s"} — each call goes straight to Procol, no browser.` : "");
    const shown = d.cases.filter((c) => c.recorded || c.flow || c.result);
    return `<div class="sht-cardhead"><b>API tests of this sheet</b><span class="sht-muted">${rec} of ${d.total} cases recorded in the browser · ${ready} API test${ready === 1 ? "" : "s"} ready${done.length ? ` · last run ${pass} pass, ${fail} fail` : ""}</span></div>
      <p class="sht-muted" style="margin:4px 0 10px">Each case run in the browser records its calls. Build turns them into API tests with data checks; Run runs them without a browser; Postman gives the same tests to Postman or newman (CI).</p>
      ${busy ? (window.Busy ? window.Busy.html({ what: busy, why: run?.live ? "Each call waits for Procol's answer; a record an automation changes (Release, sync to the vendor) is read again for up to 20 s before a check fails." : "", since: run?.since, small: true }) : `<p>${esc(busy)}</p>`) : ""}
      ${run?.lines?.length ? `<pre class="apf-log" style="max-height:140px;overflow:auto;font-size:12px;background:var(--panel-2,#f6f7f9);padding:8px;border-radius:8px">${esc(run.lines.slice(-12).join("\n"))}</pre>` : ""}
      ${shown.length ? `<table class="sht-table"><thead><tr><th>Case</th><th>API test</th><th>Last API run</th><th></th></tr></thead><tbody>${shown.map(caseRow).join("")}</tbody></table>`
        : `<p class="sht-muted">No case of this sheet has been run in the browser since recording started. Run some, then come back.</p>`}
      <div class="sht-cardfoot">
        <button class="btn" id="apf-build" ${rec && !run?.live ? "" : "disabled"} title="Make (or remake) the API tests from the latest browser recordings. A test you marked as checked is kept.">Build API tests</button>
        <button class="btn primary" id="apf-run" ${ready && !run?.live ? "" : "disabled"}>Run ${ready ? ready : ""} API test${ready === 1 ? "" : "s"}</button>
        ${run?.live ? `<button class="btn" id="apf-stop">Stop</button>` : ""}
        <span class="sht-grow"></span>
        ${ready ? `<a class="sht-link" href="/api/api-flows/postman?sheet=${encodeURIComponent(A.sheet)}" download>Postman collection</a>
          <a class="sht-link" href="/api/api-flows/postman?sheet=${encodeURIComponent(A.sheet)}&part=environment" download title="No secrets in it: add buyer_session / access tokens in Postman">Environment</a>` : ""}
      </div>`;
  }

  function paint() {
    const el = q("#sht-apiflows");
    if (!el) return;
    el.innerHTML = html();
    wire(el);
  }

  function wire(el) {
    el.querySelectorAll("[data-apf-case]").forEach((tr) => tr.addEventListener("click", () => { const id = tr.dataset.apfCase; A.open.has(id) ? A.open.delete(id) : A.open.add(id); paint(); }));
    el.querySelectorAll("[data-apf-review]").forEach((b) => b.addEventListener("click", async (e) => {
      e.stopPropagation();
      await fetch("/api/api-flows/review", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sheet: A.sheet, case: b.dataset.apfReview, undo: !!b.dataset.undo }) });
      load();
    }));
    q("#apf-build", el)?.addEventListener("click", async () => {
      A.busy = "Building API tests from the browser recordings…"; paint();
      const r = await fetch("/api/api-flows/build", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sheet: A.sheet }) }).then((x) => x.json()).catch(() => null);
      A.busy = ""; A.run = r ? { live: false, lines: [`Built ${r.built} API test${r.built === 1 ? "" : "s"}${r.kept ? `; kept ${r.kept} you had checked` : ""}.`] } : { live: false, lines: ["The server did not answer."] };
      load();
    });
    q("#apf-stop", el)?.addEventListener("click", async () => { await fetch("/api/api-flows/stop", { method: "POST" }); });
    q("#apf-run", el)?.addEventListener("click", () => {
      const ready = A.data.cases.filter((c) => c.flow).length;
      A.run = { live: true, cases: ready, lines: [], since: Date.now() };
      paint();
      const es = new EventSource(`/api/api-flows/run?sheet=${encodeURIComponent(A.sheet)}`);
      es.addEventListener("line", (e) => { const d = JSON.parse(e.data); A.run.lines.push(d.text); paint(); });
      es.addEventListener("error", (e) => { try { const d = JSON.parse(e.data); A.run.lines.push(d.say); } catch { /* the stream closed */ } A.run.live = false; es.close(); load(); });
      es.addEventListener("done", (e) => {
        const d = JSON.parse(e.data);
        A.run.live = false;
        A.run.lines.push(`Done: ${d.passed} pass, ${d.failed} fail${d.notRun ? `, ${d.notRun} not run` : ""}.`);
        d.results.filter((r) => r.status === "failed").forEach((r) => A.open.add(r.caseId));
        es.close();
        load();
      });
    });
  }

  // attach under "Run the whole sheet" whenever sheets.js draws the page, and reload when the sheet changes
  function attach() {
    const camp = q("#sht-camp");
    if (!camp) return;
    if (!q("#sht-apiflows")) {
      const sec = document.createElement("section");
      sec.className = "sht-card";
      sec.id = "sht-apiflows";
      sec.style.marginTop = "12px";
      camp.insertAdjacentElement("afterend", sec);
      if (A.data || A.off) paint();
    }
    if (sheetNow() !== A.sheet) load();
  }
  new MutationObserver(() => attach()).observe(document.body, { childList: true, subtree: true });
  document.addEventListener("change", (e) => { if (e.target?.id === "sht-sheet") setTimeout(load, 300); });
  window.ApiFlows = { load };
})();
