// Make a test PO through the API (poMaker.ts) from a terminal:
//   <prototype>/node_modules/.bin/tsx agents/procol-mcp/make-po.ts <company> [--qty 10] [--price 100] [--lines 1] [--qa No] [--up-to draft|submitted|released]
//   … make-po.ts <company> --resync <PO uuid>      put right a released PO's blank vendor-copy statuses
// Prints one JSON result. Needs the same .env files as the procol MCP server (prototype/.env, "procol test/.env").
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { makePo, resyncVendorCopy } from "./poMaker.ts";

const AGENTS = join(dirname(fileURLToPath(import.meta.url)), "..");
const PROTO = process.env.SPINE_PROTO ?? join(AGENTS, "../prototype");
const req = createRequire(join(PROTO, "package.json"));
req("dotenv").config({ path: join(PROTO, ".env") });
req("dotenv").config({ path: join(AGENTS, "../procol test/.env"), override: false });
req("dotenv").config({ path: join(AGENTS, "../procol-ui-tests/.env"), override: false });
process.chdir(PROTO);
console.log = (...a: unknown[]) => console.error(...a); // the result is the only thing on stdout

const args = process.argv.slice(2);
const company = Number(args[0]);
const opt = (name: string) => { const i = args.indexOf(`--${name}`); return i > 0 ? args[i + 1] : undefined; };
if (!company) { process.stderr.write("usage: make-po.ts <company> [--qty n] [--price n] [--lines n] [--qa Yes|No] [--up-to draft|submitted|released] | --resync <PO uuid>\n"); process.exit(2); }

const pg = req("pg");
pg.types.setTypeParser(1114, (v: string) => v.replace(" ", "T") + "Z");
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false }, max: 2, options: "-c default_transaction_read_only=on -c statement_timeout=30000" });
const q = async (sql: string, params: unknown[] = []) => (await pool.query(sql, params)).rows;
const { openClientContext } = await import(join(PROTO, "src/executor.ts"));
const { encodeProcolId, decodeProcolId } = await import(join(PROTO, "src/checks/biddingMatrix.ts"));
const dec = (u: string) => { try { const n = Number(decodeProcolId(decodeURIComponent(u))); return Number.isFinite(n) && n > 0 ? n : null; } catch { return null; } };

const client = await openClientContext(company);
const deps = { api: client.ctx.buyerApi, q, enc: (n: number) => encodeProcolId(n), dec, log: (l: string) => process.stderr.write(`» ${l}\n`) };
const resync = opt("resync");
const result = resync
  ? await resyncVendorCopy(deps, company, resync)
  : await makePo(deps, {
      company,
      quantity: opt("qty") ? Number(opt("qty")) : undefined,
      unit_price: opt("price") ? Number(opt("price")) : undefined,
      lines: opt("lines") ? Number(opt("lines")) : undefined,
      header: opt("qa") ? { qa_required: String(opt("qa")) } : undefined,
      upTo: (opt("up-to") as any) ?? "released",
    });
process.stdout.write(JSON.stringify(result, null, 1) + "\n");
await client.dispose?.().catch?.(() => {});
await pool.end().catch(() => {});
process.exit((result as any).ok ? 0 : 1);
