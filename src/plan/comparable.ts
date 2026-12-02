// Ranks every candidate by how comparable their profile is to Moritz's: engineering depth, tier-1 engineering,
// founder track record, life sciences (bonus) and availability. Graduation recency is informational only.
//   npx tsx src/plan/comparable.ts rank   -> output/comparable-ranked.json (all people, features, Moritz's position)
import dotenv from "dotenv";
import fs from "fs";
import { MongoClient } from "mongodb";
import { linkedinSlug, parseCsv } from "../discovery/dedupe.js";
import { features, Features } from "./comparable-features.js";
import { exaToLinkedInProfile } from "../utils/exa.js";
import { evaluateHardFilters } from "../config/arca-filters.js";

dotenv.config();

export interface Ranked { id: string; name: string; linkedin: string; github: string; sheet: { tier: string; list: string; review: string; priority: string; location: string }; f: Features; unrated: boolean; anchor?: boolean }

function loadSheet(file: string) {
  const [h, ...rows] = parseCsv(fs.readFileSync(file, "utf8"));
  const c = (n: string) => h.indexOf(n);
  const m = new Map<string, Ranked["sheet"]>();
  for (const r of rows) m.set(linkedinSlug(r[c("linkedin_url")]) ?? "", { tier: r[c("tier")], list: r[c("list")], review: r[c("review_status")], priority: r[c("outreach_priority")], location: r[c("location")] });
  return m;
}

async function main() {
  const sheet = loadSheet(process.argv[3] ?? "output/arca-final-new.csv");
  const client = new MongoClient(process.env.MONGODB_URI || "mongodb://127.0.0.1:27018");
  await client.connect();
  const users = client.db(process.env.MONGODB_DB).collection<any>("users");
  const docs = await users.find({ linkedinExperience: { $ne: null }, arcaFilter: { $ne: null } }).toArray();
  const out: Ranked[] = [];
  let skippedOther = 0, tooSeniorIncluded = 0;
  for (const u of docs) {
    const reasons: string[] = u.arcaFilter.skipReasons ?? [];
    // "too senior" (years since undergrad) is not a criterion here: those people are ranked on merit.
    if (reasons.some((r) => !/too senior/.test(r))) { skippedOther++; continue; }
    if (reasons.length) tooSeniorIncluded++;
    const f = features(u);
    const slug = linkedinSlug(u.linkedinUrl) ?? "";
    out.push({ id: u._id, name: u.name || u._id, linkedin: u.linkedinUrl, github: `https://github.com/${u.login ?? u._id}`, sheet: sheet.get(slug) ?? { tier: "", list: "", review: "", priority: "", location: "" }, f, unrated: u.rating == null });
  }
  // calibration anchor
  const mo = JSON.parse(fs.readFileSync("output/moritz-exa.json", "utf8"));
  const mdoc = await users.findOne({ _id: "moritzWa" });
  const li = mo.li;
  const anchorUser = { ...mdoc, linkedinExperience: li, arcaFilter: evaluateHardFilters(li, new Date(), "New York"), rating: null, secondPass: null };
  const anchor: Ranked = { id: "moritzWa", name: "Moritz Wallawitsch (anchor)", linkedin: "https://www.linkedin.com/in/moritzw", github: "https://github.com/moritzWa", sheet: { tier: "", list: "", review: "", priority: "", location: "NYC" }, f: features(anchorUser), unrated: true, anchor: true };
  const all = out.filter((r) => !r.f.excluded).sort((a, b) => b.f.total - a.f.total);
  const pos = all.filter((r) => r.f.total > anchor.f.total).length + 1;
  fs.writeFileSync("output/comparable-ranked.json", JSON.stringify({ at: new Date().toISOString(), population: out.length, skippedOther, tooSeniorIncluded, excluded: out.filter((r) => r.f.excluded).map((r) => ({ name: r.name, why: r.f.excluded, sheet: r.sheet })), anchor, anchorPosition: pos, ranked: all }, null, 1));
  console.log("population", out.length, "excluded", out.length - all.length, "skippedOther", skippedOther, "tooSeniorIncluded", tooSeniorIncluded);
  console.log("anchor total", anchor.f.total.toFixed(1), "would rank", pos, "of", all.length);
  const a = anchor.f; console.log("anchor parts: tech", a.tech.score.toFixed(0), "tier1", a.tier1.score.toFixed(0), "founder", a.founder.score.toFixed(0), "life", a.life.grade, "avail", a.avail.score, "|", a.founder.outcome.join(" ; "), "|", a.tier1.lines.join(" ; "));
  all.slice(0, 40).forEach((r, i) => console.log(i + 1, r.name, "|", r.f.current.slice(0, 40), "|", r.f.total.toFixed(1), "t", r.f.tech.score.toFixed(0), "t1", r.f.tier1.score.toFixed(0), "f", r.f.founder.score.toFixed(0), r.f.life.grade, "av", r.f.avail.score, r.sheet.tier + "/" + r.sheet.list, r.unrated ? "UNRATED" : ""));
  await client.close();
}
if (process.argv[2] === "rank") main().catch((e) => { console.error(e); process.exit(1); });
