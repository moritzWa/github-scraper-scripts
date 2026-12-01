// Free expansion stage: new seeds from our own output, edge quality, clean ClickHouse peers, a ranker trained on every
// rated user, and a ranked queue of everyone unscored. Free only: GitHub API, ClickHouse, Mongo. No LLM, RapidAPI or Exa.
//   npx tsx src/plan/build.ts --stage seeds|edges|peers|rank
import dotenv from "dotenv";
import fs from "fs";
import { MongoClient } from "mongodb";
import { loadDedupe, parseCsv } from "../discovery/dedupe.js";
import { ProfileLite, rest } from "../discovery/github.js";
import { regionOf } from "../discovery/geo.js";
import { prefilter } from "../discovery/prefilter.js";
import { buildRow } from "../review/row.js";
import { loadConnections } from "../review/signals.js";
import { edgeOf, streamOf } from "./coverage.js";
import { EdgeInfo, evaluate, featurize, FEATURE_NAMES, fetchFeatures, PF, predict, train } from "./features.js";
import { peerCandidates } from "./peers.js";

dotenv.config();
const arg = (n: string, d: string) => { const i = process.argv.indexOf("--" + n); return i > 0 ? process.argv[i + 1] : d; };
const STAGE = arg("stage", "rank");
const FEAT = "output/plan-feat.json";
const load = <T>(f: string, d: T): T => (fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : d);
const save = (f: string, v: unknown) => fs.writeFileSync(f, JSON.stringify(v));
const home = process.env.HOME ?? "";
const MORITZ_GOOD = ["Jason Hedman", "Anish Susarla", "Athan Zhang", "Khushal Mandavia", "Ken Gu", "Cole French", "Qasim Wani"];

interface Seed { login: string; name: string; rating: number; why: string }

function readCsv(p: string) {
  const [h, ...rows] = parseCsv(fs.readFileSync(p.replace("~", home), "utf8"));
  return rows.map((r) => Object.fromEntries(h.map((k, i) => [k, r[i]])));
}

// (a) seeds from OUTPUT: every A/B in the main list with a GitHub handle, plus Moritz's good-rated people
export function outputSeeds(): Seed[] {
  const final = readCsv("~/Desktop/arca-final.csv");
  const seeds = new Map<string, Seed>();
  for (const r of final) {
    const login = (r.github_url ?? "").replace("https://github.com/", "");
    if (!login || login.startsWith("li:")) continue;
    if (r.list === "main" && (r.tier === "A" || r.tier === "B")) seeds.set(login.toLowerCase(), { login, name: r.name, rating: r.tier === "A" ? 78 : 62, why: `tier ${r.tier} in arca-final` });
  }
  const pools: any[] = [...final, ...readCsv("~/Desktop/arca-xai.csv"), ...readCsv("~/Desktop/arca-quadrillion.csv")];
  for (const n of MORITZ_GOOD) {
    const aliases: Record<string, string[]> = { "Athan Zhang": ["Athan"] };
    const hit = pools.find((r) => ([n, ...(aliases[n] ?? [])].includes(r.name)) && r.github_url);
    if (hit) { const login = hit.github_url.replace("https://github.com/", ""); seeds.set(login.toLowerCase(), { login, name: n, rating: 85, why: "Moritz rated good" }); }
    else console.log("no GitHub handle found for", n);
  }
  return [...seeds.values()];
}

async function pages(route: string, username: string, maxPages: number): Promise<string[]> {
  const out: string[] = [];
  for (let page = 1; page <= maxPages; page++) {
    const d: any[] = (await rest(route, { username, per_page: 100, page })) ?? [];
    out.push(...d.filter((u) => u.type === "User").map((u) => u.login as string));
    if (d.length < 100) break;
  }
  return out;
}

const liteOf = (p: PF): ProfileLite => ({ login: p.login, name: p.name, bio: p.bio, location: p.location, company: p.company, createdAt: p.createdAt, followers: p.followers, twitter: p.twitter, websiteUrl: p.websiteUrl, linkedin: p.linkedin ? "linkedin" : null, publicRepos: p.origRepos, isHireable: p.isHireable, lastPush: p.lastPush });

async function main() {
  const client = new MongoClient(process.env.MONGODB_URI || "mongodb://127.0.0.1:27018");
  await client.connect();
  const users = client.db(process.env.MONGODB_DB).collection<any>("users");

  const seeds = outputSeeds();
  save("output/plan-seeds.json", seeds);
  console.log(`output seeds with a GitHub handle: ${seeds.length}`);
  if (STAGE === "seeds") { await client.close(); return; }

  // (b) edge quality: seed following / followers, reciprocal, multi-parent, hubs skipped
  const edges = load<Record<string, { parents: Record<string, number>; follows: string[]; followedBy: string[] }>>("output/plan-edges.json", {});
  const seedFeat = await fetchFeatures(seeds.map((s) => s.login), FEAT);
  const hubs = { followingOver1000: 0, followersOver10k: 0 };
  if (STAGE === "edges") {
    let i = 0;
    for (const s of seeds) {
      i++;
      const f = seedFeat.get(s.login);
      if (!f) continue;
      const skipFollowing = f.following > 1000, skipFollowers = f.followers > 10000;
      if (skipFollowing) hubs.followingOver1000++;
      if (skipFollowers) hubs.followersOver10k++;
      const key = "seed:" + s.login;
      if (key in edges) continue;
      const following = skipFollowing ? [] : await pages("GET /users/{username}/following", s.login, 4);
      const followers = skipFollowers ? [] : await pages("GET /users/{username}/followers", s.login, 5);
      edges[key] = { parents: {}, follows: following, followedBy: followers };
      if (i % 25 === 0) { save("output/plan-edges.json", edges); console.log(`  edges ${i}/${seeds.length}`); }
    }
    save("output/plan-edges.json", edges);
    console.log("hubs skipped as edge sources:", hubs);
    await client.close();
    return;
  }

  // ---- stage rank: assemble candidates ----
  const connections = loadConnections();
  const known = loadDedupe(["~/Desktop/arca-final.csv", "~/Desktop/arca-xai.csv", "~/Desktop/arca-quadrillion.csv", "~/Desktop/arca-eng-candidates.csv"]);
  const rated = new Map<string, number>(seeds.map((s) => [s.login.toLowerCase(), s.rating]));
  const seedNames = new Map(seeds.map((s) => [s.login.toLowerCase(), s.name]));

  // all Mongo users: labeled (scraped) and queue (pending)
  const labeled: Array<{ login: string; edge: EdgeInfo; y: number; stream: string }> = [];
  const queue: Array<{ login: string; edge: EdgeInfo; path: string; stream: string; edgeName: string; status: string }> = [];
  const inMongo = new Set<string>();
  const cursor = users.find({});
  for await (const u of cursor) {
    const login = String(u._id);
    if (login.startsWith("li:")) continue;
    inMongo.add(login.toLowerCase());
    const maxParent = Math.max(0, ...(u.parentRatings ?? []).map((p: any) => p.rating ?? 0));
    const typeName = edgeOf(u);
    const type: EdgeInfo["type"] = typeName === "seed following" ? "following" : typeName === "seed followers" ? "followers" : typeName === "bio search" ? "search" : typeName === "co-authors" ? "coauthor" : typeName === "seed (depth 0)" ? "seed" : "peers";
    const edge: EdgeInfo = { type, depth: u.depth ?? 0, nParents: (u.parentRatings ?? []).length, maxParentRating: maxParent };
    if ((u.depth ?? 0) === 0 && (u.ratingReasoning === "seed (not scored)" || u.rating == null)) continue;
    if (u.ignoredReason === "PRESCREEN") continue;
    if (u.status === "processed" || u.status === "ignored") {
      let y = 0;
      if (u.rating != null && u.arcaFilter) { const row = buildRow(u, { connections }); y = row && (row.tierRaw === "A" || row.tierRaw === "B") ? 1 : 0; }
      labeled.push({ login, edge, y, stream: streamOf(u) });
    } else if (u.status === "pending") {
      const parents = (u.quadPath?.length ? u.quadPath : (u.parentRatings ?? []).map((p: any) => p.parent)).slice(-3).join(" -> ");
      queue.push({ login, edge, path: `${typeName}${parents ? ": " + parents : ""}`, stream: streamOf(u), edgeName: typeName, status: "queued in Mongo (unscored)" });
    }
  }
  console.log(`labeled (scraped) ${labeled.length}, positives ${labeled.filter((l) => l.y).length}; queue (pending) ${queue.length}`);

  // candidates from the output seeds: following / followers edges with quality signals
  const cand = new Map<string, { parents: Map<string, number>; follows: Set<string>; followedBy: Set<string>; peerRepo?: string; peerKind?: string }>();
  const addCand = (login: string) => { const k = login.toLowerCase(); if (!cand.has(k)) cand.set(k, { parents: new Map(), follows: new Set(), followedBy: new Set() }); return cand.get(k)!; };
  for (const [key, e] of Object.entries(edges)) {
    const seed = key.slice(5);
    const rating = rated.get(seed.toLowerCase()) ?? 60;
    for (const l of e.follows) { const c = addCand(l); c.parents.set(seed, rating); c.follows.add(seed); } // seed follows l
    for (const l of e.followedBy) { const c = addCand(l); c.parents.set(seed, rating); c.followedBy.add(seed); } // l follows seed
  }
  // (c) clean ClickHouse peers
  let peerInfo: any = load("output/plan-peers.json", null);
  if (!peerInfo) { peerInfo = await peerCandidates(seeds.map((s) => s.login)); save("output/plan-peers.json", peerInfo); }
  console.log(`peer repos kept ${peerInfo.repos.length} (job/curated-list or low-signal repos dropped: ${peerInfo.dropped}); peers ${peerInfo.peers.length}`);
  // peers arrive sorted by (repos touched, events); keep the strongest 6,000 PR openers and 2,000 stargazers of seed repos
  const prPeers = (peerInfo.peers as Array<{ login: string; repo: string; kind: string }>).filter((p) => p.kind === "pr").slice(0, 6000);
  const starPeers = (peerInfo.peers as Array<{ login: string; repo: string; kind: string }>).filter((p) => p.kind === "star").slice(0, 2000);
  for (const p of [...prPeers, ...starPeers]) { const c = addCand(p.login); if (!c.peerRepo) { c.peerRepo = p.repo; c.peerKind = p.kind; } }
  for (const s of seeds) cand.delete(s.login.toLowerCase());
  const fresh = [...cand.keys()].filter((l) => !inMongo.has(l));
  console.log(`new candidates (not in Mongo): ${fresh.length} of ${cand.size}`);

  // free prescreen: GraphQL features for everyone (cached), then the same cheap rules as the crawl prescreen
  const wanted = [...new Set([...labeled.map((l) => l.login), ...queue.map((q) => q.login), ...fresh])];
  const feats = await fetchFeatures(wanted, FEAT);
  const dropReasons: Record<string, number> = {};
  const passes = (login: string, interest = 0): boolean => {
    const f = feats.get(login);
    if (!f) { dropReasons["profile not found"] = (dropReasons["profile not found"] ?? 0) + 1; return false; }
    const r = prefilter(liteOf(f), interest, known);
    if (r.skip) { dropReasons[r.skip] = (dropReasons[r.skip] ?? 0) + 1; return false; }
    return true;
  };

  // training set
  const lab = labeled.filter((l) => feats.get(l.login));
  const X = lab.map((l) => featurize(feats.get(l.login)!, l.edge)), y = lab.map((l) => l.y);
  let seed = 42; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const hold = lab.map(() => rnd() < 0.25);
  const model1 = train(X.filter((_, i) => !hold[i]), y.filter((_, i) => !hold[i]));
  const hs = X.map((x, i) => (hold[i] ? predict(model1, x) : null)).filter((s): s is number => s != null);
  const hy = y.filter((_, i) => hold[i]);
  const evalHold = evaluate(hs, hy);
  console.log("held-out:", JSON.stringify(evalHold));
  // calibration: precision of the held-out slice by score cut (model1 scores), used to turn scores into expected A/B counts
  const hsorted = hs.map((s, i) => [s, hy[i]] as [number, number]).sort((a, c) => c[0] - a[0]);
  const calib = [0.02, 0.05, 0.1, 0.2, 0.3, 0.5, 1].map((frac) => { const k = Math.max(1, Math.round(hsorted.length * frac)); const tp = hsorted.slice(0, k).reduce((s, x) => s + x[1], 0); return { frac, k, minScore: hsorted[k - 1][0], tp, precision: tp / k }; });
  const calPrecision = (s: number) => { for (let i = 0; i < calib.length; i++) if (s >= calib[i].minScore) { const prev = i ? calib[i - 1] : { k: 0, tp: 0 }; const dk = calib[i].k - prev.k; return dk > 0 ? (calib[i].tp - prev.tp) / dk : calib[i].precision; } return calib[calib.length - 1].precision * 0.5; };
  // by stream on the held-out slice
  const model = train(X, y);
  const weights = FEATURE_NAMES.map((n, j) => [n, model.w[j]] as [string, number]).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])).slice(0, 14);

  // rank: queue (already in Mongo) + fresh candidates, both prescreened free
  type R = { parents?: string[]; login: string; p: number; pCal: number; stream: string; edgeName: string; path: string; depth: number; nParents: number; reciprocal: boolean; source: string };
  const ranked: R[] = [];
  for (const q of queue) {
    if (!passes(q.login)) continue;
    const fv = featurize(feats.get(q.login)!, q.edge);
    const p = predict(model, fv);
    ranked.push({ login: q.login, p, pCal: calPrecision(predict(model1, fv)), stream: q.stream, edgeName: q.edgeName, path: q.path, depth: q.edge.depth, nParents: q.edge.nParents, reciprocal: false, source: "queued in Mongo" });
  }
  for (const l of fresh) {
    if (!passes(l)) continue;
    const c = cand.get(l)!;
    const nParents = c.parents.size, maxParent = Math.max(0, ...c.parents.values());
    const reciprocal = [...c.follows].some((s) => c.followedBy.has(s));
    const type: EdgeInfo["type"] = c.peerRepo && !nParents ? "peers" : reciprocal || c.follows.size >= c.followedBy.size ? "following" : "followers";
    const fv = featurize(feats.get(l)!, { type, depth: 1, nParents: Math.max(nParents, c.peerRepo ? 1 : 0), maxParentRating: maxParent || 60 });
    let p = predict(model, fv);
    if (reciprocal) p = Math.min(0.99, p * 1.25); // reciprocal follow with an output seed
    const parents = [...c.parents.keys()].slice(0, 3).map((s) => seedNames.get(s.toLowerCase()) ?? s);
    const path = c.peerRepo && !nParents ? `peer ${c.peerKind === "star" ? "(starred seed repo)" : "(opened PR)"} in ${c.peerRepo}` : `${reciprocal ? "mutual follow with " : c.follows.size ? "followed by seed " : "follows seed "}${parents.join(", ")}${nParents > 3 ? ` (+${nParents - 3} more seeds)` : ""}`;
    ranked.push({ parents: [...c.parents.keys()], login: feats.get(l)!.login, p, pCal: calPrecision(predict(model1, fv)) * (reciprocal ? 1.25 : 1), stream: "output seeds", edgeName: type, path, depth: 1, nParents, reciprocal, source: "new from output seeds" });
  }
  ranked.sort((a, b) => b.p - a.p);
  save("output/plan-model.json", { model, model1, calib });
  save("output/plan-ranked.json", { evalHold, calib, weights, dropReasons, counts: { labeled: lab.length, positives: y.reduce((a, c) => a + c, 0), queue: queue.length, fresh: fresh.length, ranked: ranked.length, seeds: seeds.length, hubs }, ranked: ranked.slice(0, 6000), allRanked: ranked.length, expectedAB: { top300: ranked.slice(0, 300).reduce((s, r) => s + r.pCal, 0), top1500: ranked.slice(0, 1500).reduce((s, r) => s + r.pCal, 0), all: ranked.reduce((s, r) => s + r.pCal, 0) }, peerRepos: peerInfo.repos.length, peerDropped: peerInfo.dropped });
  console.log("ranked", ranked.length, "drops", dropReasons);
  console.log("top weights", JSON.stringify(weights));
  await client.close();
}
main().catch((e) => { console.error(e); process.exit(1); });
