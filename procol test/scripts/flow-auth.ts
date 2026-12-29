/**
 * Sign-in headers for a recorded-flow run, the way the agent's own API tools sign in (agents/procol-mcp/server.ts):
 *   buyer  = openClientContext(company).ctx.buyerApi   — the company's named buyer's live session, nothing typed
 *   vendor = vendorClient(company, <QA user of the company's Internal Procol Vendor>) — agents/approved-vendors.json
 *
 * Run with spine's tsx (it imports spine's code):  prototype/node_modules/.bin/tsx "procol test/scripts/flow-auth.ts" 47053 buyer,vendor
 * Prints ONE JSON line: { "buyer": { "access-token": …, … }, "vendor": …, "errors": { … } }. It goes to the parent
 * process through a pipe and is never written to disk.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = join(here, "..", "..");
const PROTO = join(ROOT, "prototype");
const company = Number(process.argv[2]);
const actors = (process.argv[3] ?? "buyer").split(",").map((s) => s.trim()).filter(Boolean);

function headersOf(api: any): Record<string, string> {
  const t = api?.authTokens ?? api?.tokens;
  if (!t?.accessToken) throw new Error("the sign-in gave no token");
  return { "access-token": t.accessToken, "lightspeed-token": t.lightspeedToken, "app-version": String(api.appVersion ?? "") };
}

async function main() {
  // the same settings the agent's tools read (agents/procol-mcp/server.ts): spine's .env, then this suite's
  const dotenv = await import("dotenv");
  dotenv.config({ path: join(PROTO, ".env"), quiet: true } as any);
  dotenv.config({ path: join(here, "..", ".env"), override: false, quiet: true } as any);
  const out: Record<string, unknown> = {};
  const errors: Record<string, string> = {};
  // the console's own logs would mix with the JSON line: keep stdout for the answer only
  const log = console.log;
  console.log = (...a: unknown[]) => console.error(...a);
  for (const actor of actors) {
    try {
      if (actor === "buyer" || actor === "staff" || actor === "unknown") {
        const { openClientContext } = await import(pathToFileURL(join(PROTO, "src/executor.ts")).href);
        const c = await openClientContext(company);
        out[actor] = headersOf(c.ctx.buyerApi);
        await c.dispose?.().catch(() => {});
      } else if (actor === "vendor") {
        const approved = JSON.parse(readFileSync(join(ROOT, "agents", "approved-vendors.json"), "utf8")).approved ?? [];
        const a = approved.find((x: any) => Number(x.buyer) === company);
        if (!a) throw new Error(`no vendor for company ${company} in agents/approved-vendors.json`);
        const { query, closePool } = await import(pathToFileURL(join(here, "..", "src", "db", "pool.ts")).href);
        const email = (await query(`select u.email from users u join user_company_mappings m on m.user_id=u.id where m.company_id=$1 and u.email ~* '^qa_.*@example\\.com$' order by u.id limit 1`, [Number(a.vendorCompany)]))[0]?.email;
        await closePool().catch(() => {});
        if (!email) throw new Error(`vendor company ${a.vendorCompany} has no QA login (qa_…@example.com)`);
        const { vendorClient } = await import(pathToFileURL(join(PROTO, "src/checks/matrixVendors.ts")).href);
        const v = await vendorClient(company, email, undefined, { allowReal: true });
        if (!v.api) throw new Error(v.error ?? "vendor sign-in failed");
        out.vendor = headersOf(v.api);
      }
    } catch (e) {
      errors[actor] = (e as Error).message.split("\n")[0].replace(/(access-token|lightspeed-token)[:=]\s*\S+/gi, "$1: …").slice(0, 300);
    }
  }
  console.log = log;
  process.stdout.write(JSON.stringify({ ...out, errors }) + "\n");
  process.exit(0);
}
void main();
