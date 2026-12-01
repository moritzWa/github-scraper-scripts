// Resolve GitHub handles for xAI alumni found by Exa (output/xai-alumni.json).
//   npx tsx src/xai/resolve-all.ts [--status ex|current|all] [--limit 300]
import dotenv from "dotenv";
import fs from "fs";
import { fetchProfilesBatch, ProfileLite, rest } from "../discovery/github.js";
import { ExaPerson, xaiStatus } from "../utils/exa.js";
import { nameVariants, verifyHandle } from "./resolve.js";

dotenv.config();

const arg = (n: string, d: string) => { const i = process.argv.indexOf("--" + n); return i > 0 ? process.argv[i + 1] : d; };
const STATUS = arg("status", "ex");
const LIMIT = Number(arg("limit", "300"));
const FILE = "output/xai-resolved.json";
const done: Record<string, { login: string | null; evidence: string[]; unverified: string[] }> = fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE, "utf8")) : {};

async function main() {
  const people: ExaPerson[] = JSON.parse(fs.readFileSync("output/xai-alumni.json", "utf8"));
  const todo = people.filter((p) => (STATUS === "all" || xaiStatus(p) === STATUS) && !(p.url in done) && nameVariants(p.name).some((n) => n.split(" ").length >= 2 && !/^[A-Z]\.?$/.test(n.split(" ").pop() ?? "")) ).slice(0, LIMIT);
  console.log(`resolving ${todo.length} people (${STATUS})`);
  let ok = 0;
  for (const [i, p] of todo.entries()) {
    const logins = new Set<string>();
    for (const n of nameVariants(p.name)) {
      const d: any = await rest("GET /search/users", { q: `"${n}" in:fullname type:user`, per_page: 6 });
      for (const it of d?.items ?? []) logins.add(it.login);
      await new Promise((r) => setTimeout(r, 2100));
    }
    const profs = logins.size ? [...(await fetchProfilesBatch([...logins])).values()] : [];
    let hit: { login: string; evidence: string[] } | null = null;
    const unverified: string[] = [];
    for (const gh of profs) {
      const v = verifyHandle(p, gh);
      if (v && (!hit || v.evidence.length > hit.evidence.length)) hit = v;
      else if (!v) unverified.push(gh.login);
    }
    done[p.url] = { login: hit?.login ?? null, evidence: hit?.evidence ?? [], unverified: hit ? [] : unverified.slice(0, 3) };
    if (hit) { ok++; console.log(`[${i + 1}/${todo.length}] ${p.name} -> ${hit.login} (${hit.evidence.join("; ")})`); }
    fs.writeFileSync(FILE, JSON.stringify(done));
  }
  console.log(`resolved ${ok} of ${todo.length}`);
}
main().catch((e) => { console.error(e); process.exit(1); });
