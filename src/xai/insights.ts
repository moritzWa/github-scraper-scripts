// Fetches company insights (headcount growth etc., ~6 RapidAPI credits each) only for people already tiered A/B,
// so mobility can use measured growth. Reads GitHub logins from the exports' github_url column.
//   npx tsx src/xai/insights.ts output/arca-xai-crawl-new.csv [more.csv ...]
import dotenv from "dotenv";
import fs from "fs";
import { MongoClient } from "mongodb";
import { parseCsv } from "../discovery/dedupe.js";
import { fetchCurrentEmployerInsights } from "../graph-scraper/core/scraper-helpers/linkedin-research.js";
import { creditsUsed, usageSummary } from "../utils/usage.js";

dotenv.config();

async function main() {
  const logins = new Set<string>();
  for (const f of process.argv.slice(2)) {
    const [h, ...rows] = parseCsv(fs.readFileSync(f, "utf8"));
    const gi = h.indexOf("github_url"), ti = h.indexOf("tier");
    for (const r of rows) if (r[gi] && /^(A|B)\b/.test(r[ti] ?? "A")) logins.add(r[gi].replace("https://github.com/", ""));
  }
  const client = new MongoClient(process.env.MONGODB_URI || "mongodb://127.0.0.1:27018");
  await client.connect();
  const users = client.db(process.env.MONGODB_DB).collection<any>("users");
  const maxCredits = Number(process.env.MAX_CREDITS ?? 250);
  let n = 0;
  for (const login of logins) {
    if (creditsUsed() >= maxCredits) { console.log("credit budget reached"); break; }
    const u = await users.findOne({ _id: login });
    if (!u?.linkedinExperience || u.currentCompanyInsights) continue;
    const ins = await fetchCurrentEmployerInsights(u, users);
    if (ins) { await users.updateOne({ _id: login }, { $set: { currentCompanyInsights: ins } }); n++; }
  }
  console.log(`insights stored for ${n} of ${logins.size}`);
  console.log(usageSummary());
  await client.close();
}
main().catch((e) => { console.error(e); process.exit(1); });
