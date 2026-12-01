// Finds xAI alumni (and current staff) with Exa people search: structured LinkedIn work history lets us
// keep only people with a real xAI stint and tell ex from current by the stint end date.
//   npx tsx src/xai/alumni.ts [--max-spend 4]
import dotenv from "dotenv";
import fs from "fs";
import { exaPeople, exaSpend, ExaPerson, xaiStatus, xaiStints } from "../utils/exa.js";

dotenv.config();

const ROLES = [
  "Member of Technical Staff", "software engineer", "full stack engineer", "infrastructure engineer", "machine learning engineer",
  "research engineer", "founding engineer", "AI engineer", "backend engineer", "frontend engineer", "product engineer",
  "reinforcement learning engineer", "pretraining engineer", "post-training engineer", "data engineer", "platform engineer",
  "security engineer", "Grok engineer", "inference engineer", "applied AI engineer",
];
const CONTEXTS = [
  (r: string) => `${r} formerly at xAI, now founder of a startup`,
  (r: string) => `${r} who previously worked at xAI (SpaceX Super Intelligence) and left`,
  (r: string) => `ex-xAI ${r}`,
  (r: string) => `${r} at xAI`,
];
const PLACES = ["", " in New York", " in San Francisco"];

export function queryList(): string[] {
  const out: string[] = [];
  for (const r of ROLES) for (const c of CONTEXTS) out.push(c(r));
  for (const p of PLACES.slice(1)) for (const c of CONTEXTS.slice(0, 3)) for (const r of ROLES.slice(0, 8)) out.push(c(r) + p);
  out.push("xAI co-founder", "xAI intern turned full-time engineer", "left xAI to start a company 2026", "xAI Grok Imagine engineer", "xAI Colossus infrastructure engineer", "xAI Macrohard engineer", "xAI X platform engineer Twitter merged");
  return [...new Set(out)];
}

const CACHE = "output/xai-exa-cache.json";
const cache: Record<string, ExaPerson[]> = fs.existsSync(CACHE) ? JSON.parse(fs.readFileSync(CACHE, "utf8")) : {};

async function main() {
  const maxIdx = process.argv.indexOf("--max-spend");
  const maxSpend = maxIdx > 0 ? Number(process.argv[maxIdx + 1]) : 4;
  const startSpend = exaSpend.usd;
  const stats: Array<{ q: string; results: number; xai: number; newXai: number }> = [];
  const found = new Map<string, ExaPerson>();
  for (const people of Object.values(cache)) for (const p of people) if (xaiStatus(p)) found.set(p.url.toLowerCase(), p);

  for (const q of queryList()) {
    if (q in cache) continue;
    if (exaSpend.usd - startSpend >= maxSpend) { console.log("alumni search budget reached"); break; }
    const people = await exaPeople(q, 50);
    cache[q] = people;
    fs.writeFileSync(CACHE, JSON.stringify(cache));
    let newXai = 0;
    for (const p of people) if (xaiStatus(p) && !found.has(p.url.toLowerCase())) { found.set(p.url.toLowerCase(), p); newXai++; }
    stats.push({ q, results: people.length, xai: people.filter((p) => xaiStatus(p)).length, newXai });
    console.log(`${people.length} results, ${people.filter((p) => xaiStatus(p)).length} xAI, +${newXai} new | ${q}`);
  }
  const all = [...found.values()];
  fs.writeFileSync("output/xai-alumni.json", JSON.stringify(all, null, 1));
  const ex = all.filter((p) => xaiStatus(p) === "ex").length;
  console.log(`unique xAI people: ${all.length} (ex ${ex}, current ${all.length - ex}); Exa spend this run $${(exaSpend.usd - startSpend).toFixed(2)}, cumulative $${exaSpend.usd.toFixed(2)} (${exaSpend.searches} searches)`);
  fs.writeFileSync("output/xai-exa-stats.json", JSON.stringify(stats, null, 1));
}
main().catch((e) => { console.error(e); process.exit(1); });
