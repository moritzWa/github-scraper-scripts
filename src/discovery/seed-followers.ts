// Adds the followers of the seed engineers to the queue (depth 1, pending). Followers are a noisy
// signal for ranking, but they are a cheap supply of startup-engineer-adjacent people: the prescreen
// (batched GraphQL) removes non-NYC/SF, dormant and non-engineer accounts before any paid call.
//   npx tsx src/discovery/seed-followers.ts output/seed-keep.json [--max 3000]
import dotenv from "dotenv";
import fs from "fs";
import { MongoClient } from "mongodb";
import { rest } from "./github.js";

dotenv.config();

async function main() {
  const seeds: string[] = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
  const maxIdx = process.argv.indexOf("--max");
  const max = maxIdx > 0 ? Number(process.argv[maxIdx + 1]) : 3000;
  const client = new MongoClient(process.env.MONGODB_URI || "mongodb://127.0.0.1:27018");
  await client.connect();
  const users = client.db(process.env.MONGODB_DB).collection<any>("users");
  let added = 0;
  for (const seed of seeds) {
    let n = 0;
    for (let page = 1; n < max; page++) {
      const data: any[] = (await rest("GET /users/{username}/followers", { username: seed, per_page: 100, page })) ?? [];
      if (!data.length) break;
      const logins = data.filter((u) => u.type === "User").map((u) => u.login as string);
      n += data.length;
      const res = await users.bulkWrite(
        logins.map((l) => ({
          updateOne: {
            filter: { _id: l } as any,
            update: {
              $setOnInsert: { _id: l, status: "pending", depth: 1, priority: 0, discoveredVia: "followers", scrapedConnections: { followers: false, following: false } },
              $addToSet: { parentRatings: { parent: seed, rating: 60 } },
            },
            upsert: true,
          },
        })),
        { ordered: false }
      ).catch(() => null);
      added += res?.upsertedCount ?? 0;
      if (data.length < 100) break;
    }
    console.log(`${seed}: ${n} followers`);
  }
  console.log(`new users queued: ${added}`);
  await client.close();
}
main().catch((e) => { console.error(e); process.exit(1); });
