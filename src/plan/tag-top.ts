// Tags the next N unscored people of the ranked queue (arca-expansion-plan.csv) as deep-stream level 1, in rank order.
//   npx tsx src/plan/tag-top.ts --total 500
import dotenv from "dotenv";
import fs from "fs";
import { MongoClient } from "mongodb";
import { parseCsv } from "../discovery/dedupe.js";

dotenv.config();
const arg = (n: string, d: string) => { const i = process.argv.indexOf("--" + n); return i > 0 ? process.argv[i + 1] : d; };
const TOTAL = Number(arg("total", "500"));

async function main() {
  const client = new MongoClient(process.env.MONGODB_URI || "mongodb://127.0.0.1:27018");
  await client.connect();
  const users = client.db(process.env.MONGODB_DB).collection<any>("users");
  const leftover = await users.countDocuments({ deepStream: true, status: "pending" });
  // leftovers (level 1/2 people already queued) go first: level-2 followers of A/B people were the best source
  await users.updateMany({ deepStream: true, status: "pending" }, { $set: { priority: 5500 } });
  const want = Math.max(0, TOTAL - leftover);
  const [h, ...rows] = parseCsv(fs.readFileSync("output/plan.csv", "utf8"));
  const col = (n: string) => h.indexOf(n);
  let tagged = 0, skippedScored = 0;
  for (const r of rows) {
    if (tagged >= want) break;
    const login = r[col("github_url")].replace("https://github.com/", "");
    const ex = await users.findOne({ _id: { $regex: `^${login.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, $options: "i" } }, { projection: { status: 1, deepStream: 1 } });
    if (ex && ex.status !== "pending") { skippedScored++; continue; }
    if (ex?.deepStream) continue; // already counted as leftover
    const p = Number(r[col("predicted_p")]);
    const set: any = { deepStream: true, deepLevel: 1, deepEdge: r[col("edge_type")], deepChain: [], deepPath: `rank ${r[col("rank")]}: ${r[col("path")]}`, priority: 5000 + p * 1000, depth: 1, deepP: p, deepBatch: "top500" };
    if (ex) await users.updateOne({ _id: ex._id }, { $set: set });
    else await users.updateOne({ _id: login }, { $set: set, $setOnInsert: { _id: login, status: "pending", parentRatings: [{ parent: "output-seed", rating: 75 }], scrapedConnections: { followers: true, following: true } } }, { upsert: true });
    tagged++;
  }
  console.log(`leftover pending deep people: ${leftover}; newly tagged from the ranked queue: ${tagged} (skipped ${skippedScored} already scored); total to score: ${leftover + tagged}`);
  await client.close();
}
main().catch((e) => { console.error(e); process.exit(1); });
