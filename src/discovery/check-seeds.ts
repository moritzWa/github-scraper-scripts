// Validates a seed CSV (github,name,company,title,location,linkedin,...,match_confidence):
// high-confidence rows are kept; medium ones only if the GitHub profile's own LinkedIn link or
// company/bio agrees with the CSV. Prints the kept handles.
//   npx tsx src/discovery/check-seeds.ts ~/Desktop/arca-seed-engineers.csv
import fs from "fs";
import { fetchProfilesBatch } from "./github.js";
import { linkedinSlug, parseCsv } from "./dedupe.js";

async function main() {
  const file = (process.argv[2] ?? "").replace(/^~/, process.env.HOME ?? "");
  const [h, ...rows] = parseCsv(fs.readFileSync(file, "utf8"));
  const recs = rows.map((r) => Object.fromEntries(h.map((k, i) => [k.trim(), r[i]])));
  const profs = await fetchProfilesBatch(recs.map((r) => r.github));
  const kept: string[] = [];
  for (const r of recs) {
    const p = profs.get(r.github.toLowerCase());
    const co = (r.company || "").toLowerCase().replace(/\b(labs?|inc|ai)\b/g, "").trim();
    const ghText = ((p?.company ?? "") + " " + (p?.bio ?? "")).toLowerCase();
    const liMatch = !!p?.linkedin && linkedinSlug(p.linkedin) === linkedinSlug(r.linkedin);
    const coMatch = co.length > 2 && ghText.includes(co);
    const keep = !!p && (r.match_confidence === "high" || liMatch || coMatch);
    if (keep) kept.push(p!.login);
    if (!keep || r.match_confidence !== "high")
      console.log(`${keep ? "KEEP" : "DROP"} ${r.github} [${r.match_confidence}] csv=${r.company} gh_company=${p?.company ?? "-"} liMatch=${liMatch} coMatch=${coMatch}`);
  }
  console.log(`kept ${kept.length} of ${recs.length}`);
  fs.writeFileSync("output/seed-keep.json", JSON.stringify(kept));
}
main().catch((e) => { console.error(e); process.exit(1); });
