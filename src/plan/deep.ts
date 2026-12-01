// Level-by-level deep crawl orchestrator (quality-gated).
//   npx tsx src/plan/deep.ts level1 --n 700
//   npx tsx src/plan/deep.ts expand --level 1 --n 300
//   npx tsx src/plan/deep.ts status
// Level 0 = best people we have (output seeds); level 1 = their followers/following/clean peers ranked by the ranker;
// level L+1 = followers/following of level-L people who came out tier A/B. Scoring itself is done by the normal scraper
// (DEEP_STREAM=1), which claims deepStream users in priority (= ranker) order.
import dotenv from "dotenv";
import fs from "fs";
import { MongoClient } from "mongodb";
import { loadDedupe } from "../discovery/dedupe.js";
import { ProfileLite, rest } from "../discovery/github.js";
import { prefilter } from "../discovery/prefilter.js";
import { buildRow } from "../review/row.js";
import { loadConnections } from "../review/signals.js";
import { EdgeInfo, featurize, fetchFeatures, Model, PF, predict } from "./features.js";

dotenv.config();
const cmd = process.argv[2];
const arg = (n: string, d: string) => { const i = process.argv.indexOf("--" + n); return i > 0 ? process.argv[i + 1] : d; };
const load = <T>(f: string, d: T): T => (fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : d);
const FEAT = "output/plan-feat.json";
const liteOf = (p: PF): ProfileLite => ({ login: p.login, name: p.name, bio: p.bio, location: p.location, company: p.company, createdAt: p.createdAt, followers: p.followers, twitter: p.twitter, websiteUrl: p.websiteUrl, linkedin: p.linkedin ? "linkedin" : null, publicRepos: p.origRepos, isHireable: p.isHireable, lastPush: p.lastPush });
const MIN_YIELD = 0.015, MIN_SAMPLE = 100;

async function pages(route: string, username: string, maxPages: number): Promise<string[]> {
  const out: string[] = [];
  for (let page = 1; page <= maxPages; page++) {
    const d: any[] = (await rest(route, { username, per_page: 100, page })) ?? [];
    out.push(...d.filter((u) => u.type === "User").map((u) => u.login as string));
    if (d.length < 100) break;
  }
  return out;
}

// A/B per scored profile, by level and edge type (from Mongo)
async function yields(users: any) {
  const connections = loadConnections();
  const out: Record<string, { scored: number; ab: number; rated: number }> = {};
  for await (const u of users.find({ deepStream: true, status: { $in: ["processed", "ignored"] } })) {
    if (u.ignoredReason === "PRESCREEN") continue;
    const k = `L${u.deepLevel}|${u.deepEdge}`;
    const c = (out[k] ??= { scored: 0, ab: 0, rated: 0 });
    c.scored++;
    if (u.rating != null) { c.rated++; const row = buildRow(u, { connections }); if (row && ["A", "B"].includes(row.tierRaw as string)) c.ab++; }
  }
  return out;
}

async function main() {
  const client = new MongoClient(process.env.MONGODB_URI || "mongodb://127.0.0.1:27018");
  await client.connect();
  const users = client.db(process.env.MONGODB_DB).collection<any>("users");

  if (cmd === "status") {
    const y = await yields(users);
    const byLevel: Record<string, { scored: number; ab: number; rated: number }> = {};
    for (const [k, v] of Object.entries(y)) { const L = k.split("|")[0]; const c = (byLevel[L] ??= { scored: 0, ab: 0, rated: 0 }); c.scored += v.scored; c.ab += v.ab; c.rated += v.rated; }
    console.log("by level", JSON.stringify(byLevel));
    for (const [k, v] of Object.entries(y).sort()) console.log(k, `scored ${v.scored} rated ${v.rated} A/B ${v.ab} (${(100 * v.ab / Math.max(1, v.scored)).toFixed(1)}%)`);
    const pend = await users.aggregate([{ $match: { deepStream: true, status: "pending" } }, { $group: { _id: "$deepLevel", n: { $sum: 1 } } }]).toArray();
    console.log("pending by level", JSON.stringify(pend));
    await client.close();
    return;
  }

  const N = Number(arg("n", "500"));
  if (cmd === "level1") {
    const plan = load<any>("output/plan-ranked.json", null);
    const seedNames = new Map<string, string>((load<any[]>("output/plan-seeds.json", [])).map((s) => [s.login.toLowerCase(), s.name]));
    let n = 0;
    for (const r of plan.ranked.slice(0, N)) {
      const chain = (r.parents ?? []).slice(0, 3);
      const path = r.parents?.length ? `level 0 seed ${chain.map((s: string) => seedNames.get(s.toLowerCase()) ?? s).join(", ")} -> ${r.edgeName}` : r.path;
      const set: any = { deepStream: true, deepLevel: 1, deepEdge: r.edgeName, deepChain: chain, deepPath: path, priority: 5000 + r.p * 1000, depth: 1, deepP: r.p };
      const ex = await users.findOne({ _id: r.login }, { projection: { status: 1 } });
      if (ex) { if (ex.status !== "pending") continue; await users.updateOne({ _id: r.login }, { $set: set }); }
      else await users.updateOne({ _id: r.login }, { $set: set, $setOnInsert: { _id: r.login, status: "pending", parentRatings: (r.parents ?? []).slice(0, 3).map((s: string) => ({ parent: s, rating: 75 })), scrapedConnections: { followers: true, following: true } } }, { upsert: true });
      n++;
    }
    console.log(`level 1: ${n} people tagged/inserted (top ${N} of ${plan.allRanked} ranked)`);
    await client.close();
    return;
  }

  if (cmd === "expand") {
    const L = Number(arg("level", "1"));
    const modelFile = load<any>("output/plan-model.json", null);
    const model: Model = modelFile.model;
    const connections = loadConnections();
    const known = loadDedupe(["~/Desktop/arca-final.csv", "~/Desktop/arca-xai.csv", "~/Desktop/arca-quadrillion.csv", "~/Desktop/arca-eng-candidates.csv", "~/.local/share/arca-scraper-backups/pre-deep-arca-final.csv"]);
    // parents: level-L people who came out tier A/B on pass 1 (B+ or better)
    const parents: Array<{ login: string; name: string; rating: number; chain: string[]; following: number; followers: number }> = [];
    for await (const u of users.find({ deepStream: true, deepLevel: L, status: "processed", rating: { $exists: true } })) {
      const row = buildRow(u, { connections });
      if (row && ["A", "B"].includes(row.tierRaw as string)) parents.push({ login: String(u._id), name: u.name ?? String(u._id), rating: u.rating, chain: [...(u.deepChain ?? []), String(u._id)], following: u.following ?? 0, followers: u.followers ?? 0 });
    }
    console.log(`level ${L} A/B parents: ${parents.length}`);
    // stop low-yield sources (>= 100 scored and < 1.5% A/B so far)
    const y = await yields(users);
    const agg: Record<string, { scored: number; ab: number }> = {};
    for (const [k, v] of Object.entries(y)) { const e = k.split("|")[1]; const c = (agg[e] ??= { scored: 0, ab: 0 }); c.scored += v.scored; c.ab += v.ab; }
    const stopped = new Set(Object.entries(agg).filter(([, v]) => v.scored >= MIN_SAMPLE && v.ab / v.scored < MIN_YIELD).map(([e]) => e));
    console.log("source yields:", JSON.stringify(agg), "stopped sources:", [...stopped]);

    const cand = new Map<string, { parents: Map<string, number>; follows: Set<string>; followedBy: Set<string>; chain: string[] }>();
    let hubSkips = 0;
    for (const p of parents) {
      const lists: Array<["following" | "followers", string[]]> = [];
      if (p.following <= 1000) lists.push(["following", await pages("GET /users/{username}/following", p.login, 4)]); else hubSkips++;
      if (p.followers <= 10000) lists.push(["followers", await pages("GET /users/{username}/followers", p.login, 5)]); else hubSkips++;
      for (const [type, logins] of lists) for (const l of logins) {
        const k = l.toLowerCase();
        const c = cand.get(k) ?? { parents: new Map(), follows: new Set(), followedBy: new Set(), chain: p.chain };
        c.parents.set(p.login, p.rating);
        (type === "following" ? c.follows : c.followedBy).add(p.login);
        cand.set(k, c);
      }
    }
    const seeds = new Set(parents.map((p) => p.login.toLowerCase()));
    const fresh: string[] = [];
    for (const k of cand.keys()) { if (seeds.has(k)) continue; if (await users.findOne({ _id: { $regex: `^${k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, $options: "i" } }, { projection: { _id: 1 } })) continue; fresh.push(k); }
    console.log(`candidates ${cand.size}, new (not in Mongo) ${fresh.length}, hub parents skipped ${hubSkips}`);
    const feats = await fetchFeatures(fresh, FEAT);
    const drops: Record<string, number> = {};
    const ranked: Array<{ login: string; p: number; edge: string; c: any }> = [];
    for (const k of fresh) {
      const f = feats.get(k);
      if (!f) { drops["profile not found"] = (drops["profile not found"] ?? 0) + 1; continue; }
      const r = prefilter(liteOf(f), 0, known);
      if (r.skip) { drops[r.skip] = (drops[r.skip] ?? 0) + 1; continue; }
      const c = cand.get(k)!;
      const reciprocal = [...c.follows].some((s) => c.followedBy.has(s));
      const edge = reciprocal ? "mutual" : c.follows.size >= c.followedBy.size ? "following" : "followers";
      if (stopped.has(edge)) { drops["source stopped (low yield)"] = (drops["source stopped (low yield)"] ?? 0) + 1; continue; }
      const type: EdgeInfo["type"] = edge === "followers" ? "followers" : "following";
      let p = predict(model, featurize(f, { type, depth: L + 1, nParents: c.parents.size, maxParentRating: Math.max(...c.parents.values()) }));
      if (reciprocal) p = Math.min(0.99, p * 1.25);
      ranked.push({ login: f.login, p, edge, c });
    }
    ranked.sort((a, b) => b.p - a.p);
    console.log("prescreen drops:", JSON.stringify(drops), "ranked", ranked.length);
    let ins = 0;
    for (const r of ranked.slice(0, N)) {
      const parentLogins = [...r.c.parents.keys()];
      const best = parentLogins[0];
      const parentDoc = await users.findOne({ _id: best }, { projection: { name: 1, deepChain: 1 } });
      const chain = [...(parentDoc?.deepChain ?? []), best];
      const names = await users.find({ _id: { $in: chain } }, { projection: { name: 1 } }).toArray();
      const nm = (l: string) => names.find((x: any) => x._id === l)?.name ?? l;
      const path = `${chain.map(nm).join(" -> ")} (${r.edge}${parentLogins.length > 1 ? `, +${parentLogins.length - 1} more level-${L} A/B` : ""})`;
      await users.updateOne({ _id: r.login }, { $set: { deepStream: true, deepLevel: L + 1, deepEdge: r.edge, deepChain: chain, deepPath: path, priority: 5000 + r.p * 1000, depth: L + 1, deepP: r.p },
        $setOnInsert: { _id: r.login, status: "pending", parentRatings: parentLogins.slice(0, 3).map((s) => ({ parent: s, rating: r.c.parents.get(s)! })), scrapedConnections: { followers: true, following: true } } }, { upsert: true });
      ins++;
    }
    console.log(`level ${L + 1}: inserted ${ins} (top ${N} of ${ranked.length}); expected by ranker ${ranked.slice(0, N).reduce((s, r) => s + r.p, 0).toFixed(1)} (uncalibrated)`);
    await client.close();
    return;
  }
  console.log("unknown command");
  await client.close();
}
main().catch((e) => { console.error(e); process.exit(1); });
