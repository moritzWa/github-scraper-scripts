// Prescreens pending graph users (found via follow edges) with batched GraphQL profile data, so
// only plausible NYC/SF engineers reach the expensive LinkedIn + LLM stages.
//   npx tsx src/discovery/prescreen.ts
import dotenv from "dotenv";
import { MongoClient } from "mongodb";
import { loadDedupe } from "./dedupe.js";
import { prefilter } from "./prefilter.js";
import { cachedProfiles } from "./profile-cache.js";

dotenv.config();

async function main() {
  const client = new MongoClient(process.env.MONGODB_URI || "mongodb://127.0.0.1:27018");
  await client.connect();
  const users = client.db(process.env.MONGODB_DB).collection<any>("users");
  const pending = await users
    .find({ status: "pending", depth: { $gte: 1 }, prescreened: { $ne: true } }, { projection: { _id: 1, discovery: 1, depth: 1, discoveredVia: 1, xaiStream: 1, quadStream: 1, quadDistance: 1 } })
    .toArray();
  console.log(`pending to prescreen: ${pending.length}`);
  const profiles = await cachedProfiles(pending.map((u) => u._id));
  const dedupe = loadDedupe();
  const skips: Record<string, number> = {};
  const ops: any[] = [];
  let kept = 0;
  for (const u of pending) {
    const p = profiles.get(String(u._id).toLowerCase());
    const r = p ? prefilter(p, (u.discovery?.starRepos ?? 0) + 2 * (u.discovery?.prRepos ?? 0), dedupe, { depth: u.depth, discoveredVia: u.discoveredVia }) : { skip: "profile not found", region: "UNKNOWN", score: 0 };
    if (r.skip) {
      skips[r.skip] = (skips[r.skip] ?? 0) + 1;
      ops.push({ updateOne: { filter: { _id: u._id }, update: { $set: { status: "ignored", ignoredReason: "PRESCREEN", prescreenReason: r.skip, prescreened: true } } } });
    } else {
      kept++;
      // xAI stream: source-based base priority (peers of seeds' repos and followers beat following edges)
      const qd = u.quadDistance ?? u.depth ?? 1;
      const quadBase = u.discovery?.mode === "quad-peers" ? 600 : u.discoveredVia === "followers" ? 550 - 100 * (qd - 1) : u.discoveredVia === "following" ? 400 - 100 * (qd - 1) : 300;
      const base = u.quadStream ? quadBase : !u.xaiStream ? 0 : u.discovery?.mode === "xai-peers" ? 600 : u.discoveredVia === "coauthor" ? 650 : u.discoveredVia === "followers" ? 550 : u.discoveredVia === "following" ? 300 : 0;
      ops.push({ updateOne: { filter: { _id: u._id }, update: { $set: { priority: r.score + base, prescreened: true, "discovery.region": r.region } } } });
    }
  }
  if (ops.length) await users.bulkWrite(ops, { ordered: false });
  console.log("prescreen skips:", skips);
  console.log(`kept ${kept} of ${pending.length}`);
  await client.close();
}
main().catch((e) => { console.error(e); process.exit(1); });
