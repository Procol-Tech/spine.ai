---
name: spine-dev
description: Context for changing spine.ai's own code — what the product must do, where each part lives, and the rules a change must not break. Use before fixing, debugging, extending or reviewing anything in prototype/, procol test/, procol-ui-tests/, agents/ or config/ ("fix this bug in spine", "why does the flow form show nothing", "add a company", "change this screen", "make the runner do X"). Not for running Procol test cases (that is procol-qa / procol-execute).
---

# Working on spine.ai's code

1. **Read [`docs/SPINE-PRD.md`](../../../docs/SPINE-PRD.md) first.** It covers:
   - what spine.ai does and why;
   - the session journey and each feature, with its code paths;
   - companies, own-site companies and vendors;
   - the rules that never bend;
   - the code map and how to check a change.
2. **Then search [`docs/LESSONS.md`](../../../docs/LESSONS.md)** for the area you are changing. Every rule there came
   from a real mistake; don't repeat one.
3. **Before you edit:**
   - Find the real cause. Reproduce it with a small `npx tsx` probe from `prototype/`: import `src/executor.ts` first,
     because it loads `.env`. Never print `.env` values.
   - Check whether a server is running from this folder: `lsof -nP -iTCP -sTCP:LISTEN | grep 43`.
     - `npm run serve` uses `tsx watch`: saving a file under `src/` restarts it and kills runs in progress.
     - Batch your edits, and tell the person before anything restarts.
4. **While you edit:**
   - New endpoints go in `prototype/src/routes/`.
   - New tables go in a new numbered migration.
   - Words on screen stay short and plain.
   - Procol's databases stay read-only.
   - AI calls go through Slingring only, except the Claude case agent.
   - No secrets anywhere.
5. **After you edit:**
   - Run `npm run typecheck` and the unit tests that cover the area (`npm run ci:check` runs everything CI runs).
   - Prove the fix on the case that showed the problem.
   - Add one rule to `docs/LESSONS.md` if the mistake could happen again.
   - Say what you checked and what you did not.
6. **Git:** work from `demo`. Commit and push only when the person asks. Never commit `.env`, `.auth/`, run outputs
   or Procol's repositories.

The repository's root `CLAUDE.md` is read by spine's case agent at the start of every Procol case. Keep developer
notes out of it; put them in `docs/SPINE-PRD.md` or `docs/LESSONS.md`.
