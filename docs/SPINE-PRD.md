# spine.ai: product requirements and developer context

**Read this before changing spine.ai.** It is written for a developer, and for the Claude working with them.
It explains what the product must do, why it does it that way, where each part lives in the code, and the rules
that a change must not break.

Read it together with:
- [`LESSONS.md`](LESSONS.md): one rule for every mistake fixed so far;
- [`SETUP-ALL-IN-ONE.md`](SETUP-ALL-IN-ONE.md): setup.

Last updated 30 Dec 2026, on branch `demo`.

---

## 1. What spine.ai is

spine.ai is Procol's own QA platform. It does five things:
1. **Writes** test cases for Procol's procurement product (sourcing events, RFQs, auctions, PRs, POs, invoices).
2. **Runs** them on the real product, through its screens (a real browser) and its API.
3. **Marks** each case Pass or Fail from evidence.
4. **Reports** the results in the QA team's own formats.
5. **Learns** from every mistake, so it is not made again.

Procol is configured differently for every client: templates, approval workflows, settings, vendors, even whole
deployments. So spine.ai always works on a real company, and reads that company's real set-up before it tests.

**Who uses it.**
- **QA testers:** run sessions and sheets, review verdicts, and send bug sheets.
- **Developers:** read bug reports with screens and curl evidence.
- **Management:** reads run reports, coverage and PRD accuracy.

**Where it runs.** On a tester's own Mac, as a local web app. `npm run serve` serves http://localhost:4300. The team
also runs it on ports 4310 and 4320.

## 2. Words used everywhere

| Word | Meaning |
| --- | --- |
| Session | One testing job on Home: a company, a feature, its cases and their runs (`src/session/`) |
| Test case | One check, in the QA team's columns: ID, Title, Preconditions, Steps, Expected Result, Test Data, Priority, Test Type |
| Scenario / module | Cases group under scenarios; scenarios group under modules. Lists are always shown grouped by module |
| Sheet | A saved set of cases (pasted, uploaded Excel, written by spine.ai) run as a batch (`src/checks/sheetCases.ts`, `sheetRunner.ts`) |
| Company | A Procol client account. UAT companies: PROCOL DEMO 198678, GMMCO 47053, KFIN 34020, Amity 55379, Demo Account 2 32461 |
| Own-site company (token client) | A company on its own deployment: Decathlon 57675, Jindal Redesign 900004, Reliance on a colleague's set-up. Declared in `prototype/config/tokenClients.ts` |
| Start state | The record a case needs before it begins (an event in bidding, a closed round, an approved PO, a vendor prospect). Always built fresh |
| Flow | A chain such as PR → event → bids → award → PO |
| Browser / API / Both | How a case runs: on the screens, through the API, or both at once |
| Verdict | Pass, Fail, Partly checked, Could not check, Not run |
| Argus | The watcher that groups repeating failures and hands platform problems to be fixed (`src/argus/`) |
| Brain | Rules testers taught, plus what was learned per company, fed to every case (`src/brain/`, `#/brain`) |

## 3. The main journey: a testing session on Home

Home walks six steps as a conversation. Each step asks one short question and says what it is doing in plain words.

The code is in `src/session/guide.ts`. That file only orders the steps and translates what they say into plain
words; the steps themselves live in `environment.ts`, `intake.ts`, `understanding.ts`, `sanity.ts`, `generation.ts`,
`review.ts` and `execution.ts`.

1. **Where** (`runWhere` → `environment.ts`). The tester picks a company by name or number. spine.ai:
   - reaches the site;
   - signs in as the buyer (UAT: the buyer's live console session or the sign-in code from UAT's database; an own-site
     company: its saved key);
   - reads the company's settings;
   - finds the vendors it can use.

   A company checked less than a day ago is reused (saved profile). Errors are translated by `plainEnvError` and must
   name what is wrong (for example "DECATHLON_ACCESS_TOKEN is not in the .env yet").
2. **What** (`runRead` → `intake.ts`, `understanding.ts`). The tester gives a PRD (text, PDF, Word, Markdown), their
   own Excel sheet, screen designs, Figma frames, or a sentence. spine.ai says back what it understood.
3. **Here's what I'll test** (`runAuto` → `sanity.ts`). It tries each flow once on the real product.
4. **Cases** (`generation.ts`, `moduleWriter.ts`). It writes cases grouped by module and lists open questions.
5. **Review** (`review.ts`). Approve, reject, reword or add. Every change is kept and enforced on "Write again".
6. **Run** (`runGo`, `runRecheck` → `execution.ts`). Run all, the happy flow, or selected cases.
   - "Run the N that did not pass again" (`notPassed`) leaves out cases Argus placed as a Procol bug or a set-up
     matter.

Every automatic verdict waits for the tester's Approve or Change before it counts as signed off.

## 4. Writing test cases

**Method: a senior QA engineer's.**
- Prove, don't confirm: build each case so that a broken feature fails it. Contrast settings on and off, and check
  every screen a value appears on in one case.
- Case types: Positive, Negative, Edge, Bug-confirm (reproduces a known bug), Observation (no fixed expected result).
- Anything the PRD leaves open becomes an open question, never an invented expected result.
- Self-review before handing over: no duplicates, no config-only reads, no cases that cannot fail.
- Output: the exact Excel columns of the QA team.

**Plain words.** A title says what the tester does and sees, in at most 12 words. No PRD jargon, no "as the document
states".

**Sources.** A PRD, a client workflow, a typed request, or the tester's sheet.
- **Procol's backend code is never a source of cases.** It is read only to know where to look; there is no "Code"
  label or commit line on a case.
- A feature tree lists features, never inputs: a quantity is an input field, not a tickable feature.

**Screens and code.**
- PRD screen `#/prd` (`src/routes/prd.ts`, `public/prd.js`): PRD → rules → scenario cases, with Run all, happy
  flow, or selected.
- PRD brain: the `.claude/skills/prd-brain` skill.
  1. It writes cases blind.
  2. It compares them one by one with the tester's cases.
  3. It scores the result (`tools/score.py`).
  4. It turns every miss into a lesson.

  Run folders are in `prototype/data/prd-brain/runs/` (git-ignored).
- PRD Case Accuracy page: a shared claude.ai dashboard, one row per comparison.
  - Tags on Spine's cases: Good (matched, partial, valid extra), Not needed, Wrong. Tags on the tester's cases: Not
    generated (missed).
  - Accuracy = Good ÷ Spine cases.
  - Bugs covered = (found + ½ partial) ÷ tester cases.
  - Precision = (matched + ½ partial + extra) ÷ Spine cases.
  - Overall = F1 of Bugs covered and Precision.
- Client workflows `#/workflows` (`src/workflows/`, `src/routes/workflows.ts`):
  1. It takes flowcharts, documents or typed steps.
  2. It maps them.
  3. It asks one question card at a time, and waits for the answer.
  4. It writes cases into the sheet `wf-<job>` and runs them.

## 5. Running test cases

### Three modes
| Mode | Engine | Code |
| --- | --- | --- |
| Browser | A case agent works the screens through Playwright | `src/claude/claudeCase.ts` (spawns `claude -p`, max 120 turns), MCP servers in `.mcp.json`: `procol`, `spine`, `browser`; recipes in `agents/` |
| API | The case is compiled into setup → actions → read-back checks | `procol test/` (requests, sign-in), `src/executor.ts`, `src/checks/` |
| Both | Browser and API parts run at the same time in one turn; the turn closes after the last one | session execution |

The browser case agent runs on Claude, approved on 19 Dec for this. `SPINE_EXECUTOR=builtin` switches back to the
built-in runner.

**All other AI calls go through Procol's Slingring gateway only.**
- The model is GPT-6.1 Sol via `SLINGRING_CHAT_API_KEY`.
- The Astra model stays locked unless `SLINGRING_ASTRA_APPROVED=1` is set after an explicit yes.
- No other providers.

### Before the first click
- **Plan first.** The `show_plan` tool shows the case's plan, and the browser stays locked until the plan is on
  screen. Plan steps tick as the agent says `[n]`: a new line per step number, never two numbers in one line.
- **Start state built fresh,** mostly by API. Examples: `spine_build_state` with `closed` / `closed_two_bids`,
  `make_po`, `qa_prospect`, `start_onboarding`, `vendor_signup`, `vendor_form`, `qa_team`.
  - A missing, used-up or wrong-state record is never a reason to stop. Build a fresh one and say which record stood
    in for it.
  - The helper tools are listed in the repository's `CLAUDE.md`, which the case agent reads at every case start.
- **One sign-in per run** for the buyer and for the vendor side. Vendor steps run as the company's internal vendor
  login.
- **Settings:** switch it, test, put it back. Only on PROCOL DEMO; other companies are tested as they are set.
- **Required fields:** the run fills every required field itself, on any company. It never stops to ask about basic
  fields.
- **Start data:** the records each case needs are found before it starts.

### While it runs
- **Live view** (right-hand pane) shows still frames: about one every 800 ms, plus one per pointer landing. Motion on
  the page reads as glitches. Since 23 Dec a pane holds its last still while Procol is loading (up to 5 s).
- **Take control** (`src/routes/liveControl.ts`, `public/liveControl.js`) hands the tester the real browser.
  - The hold is machine-wide (`.plans/live-control.json`): it pauses every run started around it. Check it before
    trusting a frozen run.
  - Steps done by hand are saved as routes and replayed next run. A run with steps done by hand stays Partly tested.
- **Stuck step.**
  1. The step first reads the screen and tries up to 12 moves, never publishing.
  2. Only then does it show the stuck card and ask.
  3. The tester's answer is carried out there, and the rest of the plan continues. A stuck step never restarts the
     case.
- **A picked event or PR fails.** Say "failed because …", then offer the choices that fit: another event, another
  PR, mark failed, or fix it myself.
- **Ask, don't guess / guess first, then ask.**
  - When part of a case has no known step: run what exists, and ask at the gap.
  - When a count can't be met: take the nearest count and say so.
  - Never fake a pass.
- **Unattended runs** (sidebar switch, default on): runs never wait. Open questions are listed in the report.
  - A frozen case is restarted once (watchdog).
  - A Mac notification arrives at the end.
  - A stopped run carries on with Continue, or automatically after a restart.
- **Console tab:** console errors and failed requests from the browser, with "Report as bug" (sends it to the Bugs
  page).
- **Busy states:** every running state shows a spinner, what is happening, and why it is slow (`public/busy.js`).

### Verdicts
- Each Expected Result point is marked met, not met, or not checked.
  - Any point not met: Fail.
  - All points met: Pass.
  - A case that couldn't reach its check: Could not check, or Partly checked. Never Pass.
- An HTTP 5xx is always a defect. A refusal passes only if it is the refusal the case expects, with the same reason.
- An API failure counts only if it repeats on a second fresh record.
- An error toast that names the field counts as the app telling the user.
- Time the robot itself spent is never a bug ("keeps the user waiting" rows are not bugs). Retries are filed as test
  problems.
- No language model decides Pass or Fail on its own. AI proposes; rules and evidence decide.

## 6. Regression, flows and reusable steps

- **Regression suite** (`src/regression/suite.ts`, `public/regression.js`, catalog in `test-cases/`): saved cases
  grouped by module. Run on a chosen company.
- **Build your own flow** (form in `public/regression.js`, lists from `src/routes/flowVendors.ts`, saved via
  `src/routes/sheets.ts` to the sheet `your-own-flows`):
  - Choices: where the event starts (an open PR, or a new event), which PR, line items, vendors, award to L1,
    generate the PO.
  - Vendors: at most 5 real vendors mapped to the PR's products, ticked by name. At most 2 of them bid. Never
    Procol's whole suggested list.
  - Lists come from Procol's database (SELECT only).
    - A UAT company is read from UAT's database (`DATABASE_URL` in `procol test/.env`, VPN needed).
    - **An own-site company is read from its own database** (`dbUrlVar`, and `dbCompanyId` when its id differs).
      Without them, the form says what to add instead of showing an empty list (since 29 Dec).
- **Sheets** (`src/routes/sheets.ts`, `public/sheets.js`): run as a batch, write results back, download Excel.
  Set-up modules ("0. Set-up: …") sort last.
- **Client common steps** (`src/routes/commonSteps.ts`): steps many cases share, saved per company. For GMMCO, the PO
  is made by API (`make_po`, about 30 s, `agents/po-maker.json`). Acknowledgement, IR and QAN replay with values in
  about 20–55 s each.
- **Recorded API flows** (`src/claude/apiCapture.ts`, `src/routes/apiFlows.ts`): browser sheet cases record the API
  calls the screens made. Those become flows, then Playwright tests (CI) and Postman exports.
- **Postman export** (`src/routes/postmanExport.ts`): built on the server from the run record.
  - Requests follow the run order, one per step.
  - Sign-in is per role, the same as `login.ts` (+91 phone).
  - Ids are captured into variables.
  - It is checked with newman.

## 7. Reports, bugs and learning

- **Run reports** (`src/report/`, simple report): one light, shareable page. The old detail is only via `&full=1`.
  - **Test report:** steps in run order, plain English, Expected / Actual, Pass / Fail, evidence re-checked. API
    evidence is a curl command, never a network dump.
  - **API report:** the Postman journey (one plain step per request), with cases nested under their step.
  - **Batch report:** like the Sessions list.
    - Totals at the top.
    - A row per case, with a step bar, the mode and the verdict.
    - Each row expands to its steps.
    - Fixes come last.
- **Bug sheet:** mirrors the QA team's bug sheet.
  - Findings are deduplicated against bugs already filed.
  - Each bug has steps, expected, actual and evidence.
  - A wording or verdict fix must reach the run report, the bug sheet and the facts, past runs included.
- **Coverage report** (`npm run coverage:report`): counts only cases that ran with a sound plan, by module. The
  target for events is 70–90%.
- **Brain** (`#/brain`, `src/brain/brain.ts`, `data/brain/taught.json`): rules testers taught, plus what was learned
  per company. It is fed to every case first. Save a tester's rule there.
- **Argus** (eye at the top right; `src/argus/`, `docs/argus/inbox/`, the `/argus` skill):
  1. It watches every run, regression runs included, and groups failures that repeat.
  2. It asks whose problem each group is: spine.ai's, a Procol bug, or test set-up.
  3. It hands spine.ai problems to Claude Code to fix at the root.
  4. It checks the next runs to prove the fix.

## 8. Companies, environments and vendors

| Kind | Sign-in | Records read from | Declared in |
| --- | --- | --- | --- |
| UAT company | The buyer's live console session, or the code from `uat_login_otp`; the robot never types a code | UAT database, read-only, Procol VPN (Rohan grants access) | UAT company list (`src/session/companies.ts`) |
| Own-site company | Its saved key (`tokenVar` in .env). Some sign in per run with a saved phone and code (`otpFromEnv`, `browserLogin`) | Its own database (`dbUrlVar`) | `prototype/config/tokenClients.ts` |

**Adding an own-site company.**
1. Add an entry to `config/tokenClients.ts` with:
   - `apiBaseUrl` and `headerName`;
   - `tokenVar` and `tokenFiles`;
   - `dataProbe`: one read that proves the key sees **this** company's data, because a key for the wrong company
     still answers 200 on `dashboard_configuration`;
   - `dbUrlVar` and `dbCompanyId`.
2. Put the key and a read-only database address in `.env`.
3. Restart the server.

**Vendors.** Since 15 Dec runs invite the company's own real vendors.
- About 3 per run, named and mapped, with at least 2 who can sign in; one of them bids.
- "Invite Vendor" cases press that button for all suggested vendors.
- Build your own flow: at most 5 mapped vendors, ticked by name.
- A vendor sign-in code a tester types is used once, then masked everywhere. It is never echoed or logged.

**Records.** Runs only change records they built (event titles start "QA ") and use the company's existing vendors
and users. Opening a value on a Procol record can edit and save it (flexi records autosave and cascade), so records
are opened with the ↗ icon only.

## 9. Rules a change must never break

1. Procol's databases are read-only: SELECT only. New connections open with `default_transaction_read_only=on`.
2. Only records the run built are changed. Existing events, POs and records are never edited, withdrawn or closed by
   a script without the tester's yes.
3. No secret in the open: no code, password, key, `.env` value or session in a log, report, URL, chat or commit.
   `.env`, `.auth/` and run outputs are never committed.
4. Settings: switch, test, put back. Only where allowed (PROCOL DEMO).
5. No real person is signed in as. Only configured buyer logins, QA helper logins, and vendors' own logins for test
   events.
6. Nothing guessed or faked. No step → ask at the gap, or Could not check.
7. Approvals act only on the record's own `item_uuid`.
8. The app is never exposed to the internet (no tunnels): it holds signed-in sessions.
9. Procol's code (`procol-backend/`, `procol-client-dashboard/`) is read, never changed.
10. AI goes through Slingring only, except the Claude case agent.
11. Document Match cases never create, publish or invite on events.

## 10. How it is built

```
Tester's browser (public/*.js)  ──▶  spine.ai server (prototype/src/server.ts + src/routes/*)
                                        ├─ session steps        src/session/
                                        ├─ browser case agent   src/claude/claudeCase.ts → claude -p + Playwright MCP
                                        ├─ API runner           src/executor.ts → "procol test/"
                                        ├─ checks + verdicts    src/checks/, src/report/
                                        ├─ learning             src/brain/, src/argus/, src/rag/
                                        └─ own database         src/db/ (Postgres "spine", SPINE_DB_URL; files if absent)
                                   ──▶  Procol: UAT screens + API, UAT DB (read-only), own-site APIs + DBs
                                   ──▶  AI: Slingring gateway (writing, planning) · Claude (browser case agent)
```

| Path | What it holds |
| --- | --- |
| `prototype/src/server.ts` | The HTTP server: one long if-chain, about 4,100 lines. New endpoints go in `src/routes/` instead |
| `prototype/src/routes/*.ts` | Route modules, loaded automatically in file-name order; each exports `handle(ctx)` and returns true if it answered |
| `prototype/src/session/` | Home session steps; `guide.ts` puts them in order and in plain words |
| `prototype/src/claude/` | Case agent (`claudeCase.ts`), API capture, recordings, step corrections, MCP tool servers |
| `prototype/src/checks/` | Journeys, sheets, sheet runner, company settings, vendors, resilience (about 65 files) |
| `prototype/src/argus/`, `src/brain/` | The watcher and the taught rules |
| `prototype/config/` | Feature tree, API modules, token clients, demo cases |
| `prototype/public/` | The web app: plain JS and CSS, no build step (`index.html`, `app.js`, `guide.js`, `regression.js`, …) |
| `prototype/data/` | Runtime data: sessions, runs, profiles, brain, argus (mostly git-ignored) |
| `procol test/` | API framework: request builders, UAT sign-in, read-only DB pool (`src/db/pool.ts`) |
| `procol-ui-tests/` | Playwright automation: page objects, plan runner, screen-versus-API cross-check |
| `agents/` | Case-agent recipes, `approved-vendors.json`, `po-maker.json`, MCP servers (`procol-mcp`, `spine-mcp`) |
| `test-cases/` | The written catalog (Markdown), the source of truth for regression (`npm run cases:import`) |
| `CLAUDE.md` (repo root) | **Read by the case agent at the start of every case.** Keep it about running Procol cases only |
| `.claude/skills/` | `procol-qa`, `procol-execute`, `procol-setup`, `prd-brain`, `argus`, `spine-dev` |

The three code folders (`prototype`, `procol test`, `procol-ui-tests`) must stay side by side; paths are relative.

## 11. Working on the code

- **Branch.** `demo` is the trunk (`main` is old). Pull `demo`, work on your own branch, open pull requests into
  `demo`. Commit only when the owner of the work says so.
- **Before pushing:** `npm run typecheck` and `npm run ci:check` in `prototype/`. CI runs the same checks: typecheck,
  catalog freshness, case-data schema, migrations, unit tests, no secrets. Unit tests:
  - `npm run ci:unit`
  - `npm run prd:unit`
  - `npm run db:unit`
  - `npm run argus:unit`
- **New endpoint:** a new file in `src/routes/`. **New table:** a new numbered migration in `db/migrations/`, then
  `npm run db:migrate`.
- **Restarts.**
  - `npm run serve` uses `tsx watch`: every save under `src/` restarts the server and **kills runs in progress**.
  - Some servers are started without watch, and need a restart to pick up changes.
  - Either way: batch your edits, and warn the tester before anything restarts a server they are using.
- **UI words.** Short, plain words for testers. One-line questions, one-sentence "Running as", no setting keys or ids
  on screen. Every busy state shows a spinner and its reason.
- **Fix at the root.** Fix the root cause for every similar case, not only the one reported. Dry-run similar cases.
  Add one rule to `docs/LESSONS.md` so it is never repeated.
- **Fixes reach the reports.** Wording or verdict fixes go into the run reports, bug sheets and facts too, past runs
  included.
- **Probes and scripts.** Scratch scripts go in a temp folder, never the repo. A script that reads `.env` never prints
  its values.

## 12. Checking that a change works

1. Typecheck and run the unit tests (section 11).
2. For server code: call the function directly with `npx tsx` from `prototype/`. Import `src/executor.ts` first,
   because it loads `.env`. Use a real UAT company (PROCOL DEMO 198678) for the normal path.
3. For a company on its own site: add a temporary entry to `TOKEN_CLIENTS` in the probe, never in the file.
4. For screens: open the page on a running server after the restart, and check the exact text the tester sees.
5. Prove the change on the case that showed the problem. Then say what was checked, and what was not.

## 13. Known limits and open items

- A full run (PR → event → bids → award → PO) on an own-site company has not been proven. Parts of the run may still
  read UAT.
- UAT companies need the Procol VPN to sign in and to be read.
- About half of the automatable catalog cases can run today (`npm run coverage:report`).
- PRD accuracy scores are likely flattering where the PRD was written from the same human cases (the AMNS modules).
- Cases blocked by missing inputs count as Wrong on the accuracy page.
- Waiting on a yes from the team:
  - the nightly regression and the backend-change watcher are prepared but not scheduled;
  - the live CI workflow for recorded API flows.
