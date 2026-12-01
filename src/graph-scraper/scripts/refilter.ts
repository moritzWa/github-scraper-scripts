// Re-applies the Arca hard filters to already-fetched LinkedIn data (no API calls) and re-queues
// users who now pass. Run after changing src/config/arca-filters.ts.
//   npx tsx src/graph-scraper/scripts/refilter.ts [--dry]
import dotenv from "dotenv";
import { MongoClient } from "mongodb";
import { evaluateHardFilters } from "../../config/arca-filters.js";

dotenv.config();

async function main() {
  const dry = process.argv.includes("--dry");
  // --rescore: re-queue already-rated users so the new scoring (school bonus) is applied
  const rescore = process.argv.includes("--rescore");
  const client = new MongoClient(process.env.MONGODB_URI || "mongodb://127.0.0.1:27018");
  await client.connect();
  const users = client.db(process.env.MONGODB_DB).collection<any>("users");
  const docs = await users.find({ status: "ignored", ignoredReason: "ARCA_FILTER", linkedinExperience: { $ne: null } }).toArray();
  let requeued = 0;
  const hist = (m: Record<string, number>, reasons: string[]) => reasons.forEach((x) => { const k = x.replace(/\(.*\)/, "").trim(); m[k] = (m[k] ?? 0) + 1; });
  const before: Record<string, number> = {}, after: Record<string, number> = {};
  for (const u of docs) {
    hist(before, u.arcaFilter?.skipReasons ?? []);
    const r = evaluateHardFilters(u.linkedinExperience, new Date(), u.location);
    hist(after, r.skipReasons);
    const pass = r.skipReasons.length === 0;
    if (pass) requeued++;
    if (dry) continue;
    await users.updateOne(
      { _id: u._id },
      pass
        ? { $set: { arcaFilter: r, status: "pending", priority: 900 }, $unset: { ignoredReason: "" } }
        : { $set: { arcaFilter: r } }
    );
  }
  // Already-rated users: refresh the stored filter result and demote anyone who no longer passes.
  const rated = await users.find({ status: "processed", linkedinExperience: { $ne: null } }).toArray();
  let demoted = 0;
  for (const u of rated) {
    const r = evaluateHardFilters(u.linkedinExperience, new Date(), u.location);
    if (r.skipReasons.length) demoted++;
    if (!dry)
      await users.updateOne(
        { _id: u._id },
        r.skipReasons.length
          ? { $set: { arcaFilter: r, status: "ignored", ignoredReason: "ARCA_FILTER" } }
          : rescore
            ? { $set: { arcaFilter: r, status: "pending", priority: 900 }, $unset: { rating: "", criteriaScores: "", criteriaReasonings: "", ratingReasoning: "" } }
            : { $set: { arcaFilter: r } }
      );
  }
  console.log(`rated users demoted by the new rules: ${demoted} of ${rated.length}`);
  console.log("skip reasons before:", before);
  console.log("skip reasons after:", after);
  console.log(`re-evaluated ${docs.length}; now passing ${requeued}${dry ? " (dry run)" : " (re-queued)"}`);
  await client.close();
}
main().catch((e) => { console.error(e); process.exit(1); });
