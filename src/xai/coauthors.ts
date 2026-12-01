// Co-authors of xAI seeds: "Co-authored-by:" trailers in the seeds' recent public push events point at the
// people they pair with. Adds them to the queue (xAI stream, pending).
//   npx tsx src/xai/coauthors.ts output/xai-seed-logins.json
import dotenv from "dotenv";
import fs from "fs";
import { MongoClient } from "mongodb";
import { rest } from "../discovery/github.js";

dotenv.config();

// "Co-authored-by: Name <12345+login@users.noreply.github.com>" -> login
export function coauthorLogins(message: string): string[] {
  const out: string[] = [];
  for (const m of message.matchAll(/co-authored-by:[^<\n]*<(?:\d+\+)?([A-Za-z0-9-]+)@users\.noreply\.github\.com>/gi)) out.push(m[1]);
  return out;
}

async function main() {
  const seeds: string[] = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
  const client = new MongoClient(process.env.MONGODB_URI || "mongodb://127.0.0.1:27018");
  await client.connect();
  const users = client.db(process.env.MONGODB_DB).collection<any>("users");
  const seedSet = new Set(seeds.map((s) => s.toLowerCase()));
  const found = new Map<string, string[]>();
  for (const seed of seeds) {
    for (let page = 1; page <= 3; page++) {
      const ev: any[] = (await rest("GET /users/{username}/events/public", { username: seed, per_page: 100, page })) ?? [];
      if (!ev.length) break;
      for (const e of ev)
        if (e.type === "PushEvent")
          for (const c of e.payload?.commits ?? [])
            for (const l of coauthorLogins(c.message ?? "")) if (!seedSet.has(l.toLowerCase()) && !/\[bot\]/.test(l) && l.toLowerCase() !== seed.toLowerCase()) found.set(l, [...(found.get(l) ?? []), seed]);
    }
  }
  let added = 0;
  for (const [login, via] of found) {
    const res = await users.updateOne(
      { _id: login },
      { $setOnInsert: { _id: login, status: "pending", depth: 1, priority: 650, xaiStream: true, discoveredVia: "coauthor", scrapedConnections: { followers: false, following: false } }, $addToSet: { xaiParents: { $each: [...new Set(via)] }, parentRatings: { parent: via[0], rating: 60 } } },
      { upsert: true }
    );
    if (res.upsertedCount) added++;
  }
  console.log(`co-authors found: ${found.size}, newly queued: ${added}`);
  await client.close();
}
if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.error(e); process.exit(1); });
