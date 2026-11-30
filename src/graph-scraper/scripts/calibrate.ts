// Scores people through the full pipeline WITHOUT touching the queue (results go to the
// "calibration" collection) and compares them with the rated survivors in "users".
//   npx tsx src/graph-scraper/scripts/calibrate.ts moritzWa --linkedin https://linkedin.com/in/x
//   npx tsx src/graph-scraper/scripts/calibrate.ts --seeds
import { Octokit } from "@octokit/core";
import dotenv from "dotenv";
import { MongoClient } from "mongodb";
import { assignTier, evaluateHardFilters } from "../../config/arca-filters.js";
import { companyConfig, computeProfileBonus, computeStagnationBonus } from "../../config/company.js";
import { scrapeUser } from "../core/scraper-helpers/scrape-user.js";
import { FOUNDER_TITLE_KEYWORDS } from "../core/scraper-helpers/linkedin-research.js";
import { creditsUsed, usageSummary } from "../../utils/usage.js";

dotenv.config();

const args = process.argv.slice(2);
const liIdx = args.indexOf("--linkedin");
const linkedin = liIdx >= 0 ? args[liIdx + 1] : undefined;
const handles = args.includes("--seeds") ? null : args.filter((a, i) => !a.startsWith("--") && i !== liIdx + 1);

async function main() {
  const client = new MongoClient(process.env.MONGODB_URI!);
  await client.connect();
  const db = client.db(process.env.MONGODB_DB);
  const users = db.collection<any>("users");
  const calib = db.collection<any>("calibration");
  const octokit = new Octokit({ auth: process.env.GITHUB_ACCESS_TOKEN });

  const list = handles ?? (await users.find({ depth: 0 }, { projection: { _id: 1 } }).toArray()).map((u) => String(u._id));
  const survivors = (await users.find({ depth: { $gte: 1 }, rating: { $exists: true }, status: "processed" }, { projection: { rating: 1 } }).toArray()).map((u) => u.rating as number).sort((a, b) => a - b);
  const pct = (score: number) => (survivors.length ? Math.round((100 * survivors.filter((x) => x <= score).length) / survivors.length) : null);
  const max = companyConfig.maxTierSum;

  for (const login of list) {
    if (await calib.findOne({ _id: login, rating: { $exists: true } })) continue; // already scored
    const { user } = await scrapeUser(octokit, login, 1, true, users, { linkedinUrl: linkedin });
    if (!user || user.rating == null) { console.log(`${login}: not scored`); continue; }
    const hf = evaluateHardFilters(user.linkedinExperience);
    const cur = user.linkedinExperience?.experiences?.find((e) => e.is_current);
    const isFounder = !!cur && FOUNDER_TITLE_KEYWORDS.some((k) => cur.title.toLowerCase().includes(k));
    const profileBonus = computeProfileBonus({ twitter_username: user.twitter_username, followers: user.followers, following: user.following });
    const stagnation = computeStagnationBonus(user.currentCompanyInsights, cur?.start_year ?? null, isFounder);
    const hire = user.criteriaScores?.hireability ?? 0;
    const w = companyConfig.criteria.find((c) => c.key === "hireability")?.weight ?? 1;
    const doc = {
      _id: login, name: user.name, rating: user.rating, qualityOnly: user.rating - hire * w, percentile: pct(user.rating),
      tier: assignTier(user.rating, max, hf.flags), skipReasons: hf.skipReasons, flags: hf.flags, schoolBonus: hf.schoolBonus,
      profileBonus, stagnation, criteriaScores: user.criteriaScores, criteriaReasonings: user.criteriaReasonings,
      role: hf.role, company: hf.company, linkedinUrl: user.linkedinUrl, at: new Date(),
    };
    await calib.updateOne({ _id: login }, { $set: doc }, { upsert: true });
    console.log(`${login}: ${doc.rating}/${max} tier=${doc.tier} pct=${doc.percentile} would-skip=[${hf.skipReasons.join("; ")}]`);
  }
  console.log(usageSummary(), `credits ${creditsUsed()}`);
  await client.close();
}
main().catch((e) => { console.error(e); process.exit(1); });
