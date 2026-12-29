/** What the tester told the Brain to forget (brain.ts): ids that stop being shown and used. data/brain/forgotten.json */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const FILE = join(resolve(dirname(fileURLToPath(import.meta.url)), "../.."), "data", "brain", "forgotten.json");

export function forgotten(): Set<string> {
  try { return new Set(JSON.parse(readFileSync(FILE, "utf8")) as string[]); } catch { return new Set(); }
}
export function forget(id: string): void {
  const s = forgotten();
  s.add(id);
  mkdirSync(dirname(FILE), { recursive: true });
  writeFileSync(FILE, JSON.stringify([...s], null, 1));
}
