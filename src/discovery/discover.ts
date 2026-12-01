// Builds the Arca candidate pool from life-science / health GitHub communities.
//
//   npx tsx src/discovery/discover.ts [--limit 150] [--seed]
//
// Sources: ClickHouse mirror of GH Archive (stars + PRs/issues on life-science repos;
// replaces the removed stargazers API) and GitHub user search (NYC/SF x health keywords).
// Profiles are batch-fetched over GraphQL and cached, then prefiltered before any paid lookup.
import fs from "fs";
import { MongoClient } from "mongodb";
import dotenv from "dotenv";
import { rest, ProfileLite } from "./github.js";
import { cachedProfiles, cacheSize } from "./profile-cache.js";
import { chQuery, contributorsOfRepos, stargazersOfRepos } from "./clickhouse.js";
import { findTopicRepos, RepoRef } from "./topics.js";
import { Region } from "./geo.js";
import { prefilter } from "./prefilter.js";
import { DEFAULT_FILES, loadDedupe } from "./dedupe.js";

dotenv.config();

const args = process.argv.slice(2);
const flag = (n: string, d?: string) => {
  const i = args.indexOf(`--${n}`);
  return i >= 0 ? args[i + 1] ?? "true" : d;
};
const LIMIT = Number(flag("limit", "150"));
const SEED = args.includes("--seed");
// --seeds <json file of GitHub handles>: peer-engineer mode. Repos are the ones the seed engineers
// opened PRs in (their startup repos), instead of life-science topic repos.
const SEEDS_FILE = flag("seeds");
// --xai: peers of xAI seeds. xai-org repos only contribute PR/issue openers (their stargazers are the whole internet).
const XAI = args.includes("--xai");
// --quad: peers of the Quadrillion team (distance 1, path = the repo that links them to a seed)
const QUAD = args.includes("--quad");
const OUT = "output";
fs.mkdirSync(OUT, { recursive: true });

const XAI_ORG_REPOS = ["grok-1", "xai-cookbook", "grok-prompts", "xai-sdk-python", "xai-proto", "x-algorithm", "plugin-marketplace", "grok-build-plugin-cc", "grok-build", "xai-sdk-ts", "grok", "xla", "arroyo", "warc"].map((r) => "xai-org/" + r);

interface Cand {
  login: string;
  interest: number; // life-science interest: stars + 2 x PR/issue repos
  starRepos: number;
  prRepos: number;
  repo?: string;
  viaSearch: boolean;
}

async function getTopicRepos(): Promise<RepoRef[]> {
  const p = `${OUT}/topic-repos.json`;
  if (fs.existsSync(p) && Date.now() - fs.statSync(p).mtimeMs < 7 * 864e5) return JSON.parse(fs.readFileSync(p, "utf8"));
  const repos = await findTopicRepos();
  fs.writeFileSync(p, JSON.stringify(repos, null, 1));
  return repos;
}

// Life-science interest of an arbitrary set of users (for those found via location search).
async function interestFor(logins: string[], repos: string[]): Promise<Map<string, { stars: number; prs: number }>> {
  const out = new Map<string, { stars: number; prs: number }>();
  const q = (s: string) => `'${s.replace(/'/g, "")}'`;
  const repoList = repos.map(q).join(",");
  for (let i = 0; i < logins.length; i += 500) {
    const chunk = logins.slice(i, i + 500).map(q).join(",");
    const rows = await chQuery<[string, string, number]>(`
      SELECT actor_login, event_type, uniqExact(repo_name) FROM github_events
      WHERE event_type IN ('WatchEvent','PullRequestEvent','IssuesEvent')
        AND actor_login IN (${chunk}) AND repo_name IN (${repoList})
        AND created_at > now() - INTERVAL 3 YEAR
      GROUP BY actor_login, event_type`);
    for (const [login, type, n] of rows) {
      const e = out.get(login.toLowerCase()) ?? { stars: 0, prs: 0 };
      if (type === "WatchEvent") e.stars = Number(n); else e.prs = Math.max(e.prs, Number(n));
      out.set(login.toLowerCase(), e);
    }
  }
  return out;
}

const SEARCH_KEYWORDS = [
  "bioinformatics", "biotech", "healthcare", "genomics", "clinical", "health", "medical", "pharma", "biology", "life sciences",
  "healthtech", "digital health", "fhir", "founding engineer health", "ai agents healthcare", "medtech", "drug discovery startup", "founder biotech",
];
const STARTUP_KEYWORDS = ["founding engineer", "startup engineer", "ai engineer", "full stack engineer", "cto", "ai agents", "typescript engineer", "member of technical staff"];
const SEARCH_LOCS = ["New York", "Brooklyn", "San Francisco"];

async function seedRepos(seeds: string[]): Promise<string[]> {
  const list = seeds.map((s) => `'${s.replace(/'/g, "")}'`).join(",");
  const rows = await chQuery<[string, number]>(`
    SELECT repo_name, count() c FROM github_events
    WHERE event_type IN ('PullRequestEvent','PushEvent') AND actor_login IN (${list})
      AND created_at > now() - INTERVAL 4 YEAR
    GROUP BY repo_name ORDER BY c DESC LIMIT 250`);
  // plus repos the seeds own (their stargazers are the closest thing to "people who follow their work")
  const own = await chQuery<[string]>(`
    SELECT repo_name FROM github_events
    WHERE event_type = 'WatchEvent' AND created_at > now() - INTERVAL 4 YEAR
      AND lower(splitByChar('/', repo_name)[1]) IN (${seeds.map((s) => `'${s.toLowerCase().replace(/'/g, "")}'`).join(",")})
    GROUP BY repo_name HAVING count() >= 5 ORDER BY count() DESC LIMIT 150`);
  const all = [...new Set([...rows.map((r) => r[0]), ...own.map((r) => r[0])])];
  return all;
}

async function searchCandidates(): Promise<string[]> {
  const logins: string[] = [];
  const keywords = SEEDS_FILE ? STARTUP_KEYWORDS : SEARCH_KEYWORDS;
  for (const loc of SEARCH_LOCS)
    for (const kw of keywords) {
      const data: any = await rest("GET /search/users", { q: `${kw} location:"${loc}" type:user repos:>3`, per_page: 100 });
      logins.push(...(data?.items ?? []).map((i: any) => i.login));
      await new Promise((r) => setTimeout(r, 2200)); // search API: 30 req/min
    }
  return logins;
}

async function main() {
  const names = SEEDS_FILE
    ? await seedRepos(JSON.parse(fs.readFileSync(SEEDS_FILE, "utf8")))
    : (await getTopicRepos()).map((r) => r.fullName);
  console.log(`${SEEDS_FILE ? "seed-engineer" : "life-science"} repos: ${names.length}`);

  const cands = new Map<string, Cand>();
  const upsert = (login: string, patch: Partial<Cand>) => {
    const k = login.toLowerCase();
    const c = cands.get(k) ?? { login, interest: 0, starRepos: 0, prRepos: 0, viaSearch: false };
    Object.assign(c, patch);
    cands.set(k, c);
  };

  const seedOwners = new Set<string>(SEEDS_FILE ? JSON.parse(fs.readFileSync(SEEDS_FILE, "utf8")).map((s: string) => s.toLowerCase()) : []);
  const starNames = QUAD ? names.filter((n) => seedOwners.has(n.split("/")[0].toLowerCase())) : XAI ? names.filter((n) => !n.startsWith("xai-org/")) : names;
  // Quadrillion: stars on the seeds' own repos are the closest peers; stars on huge shared repos are not
  const minStarRepos = QUAD ? 1 : XAI ? 2 : SEEDS_FILE ? 1 : 2;
  const prNames = XAI ? [...new Set([...names, ...XAI_ORG_REPOS])] : names;
  const [stars, prs] = await Promise.all([
    stargazersOfRepos(starNames, { minRepos: minStarRepos, sinceYears: 3, limit: SEEDS_FILE ? 40000 : 15000 }),
    contributorsOfRepos(prNames, { minRepos: 1, sinceYears: 3, limit: SEEDS_FILE ? 40000 : 15000 }),
  ]);
  console.log(`clickhouse: ${stars.length} starrers (>=2 repos), ${prs.length} PR/issue openers`);
  for (const s of stars) upsert(s.login, { starRepos: s.repoCount, repo: s.repo });
  for (const p of prs) upsert(p.login, { prRepos: p.repoCount, repo: p.repo });

  const searched = XAI || QUAD ? [] : await searchCandidates();
  console.log(`user search: ${new Set(searched.map((s) => s.toLowerCase())).size} users`);
  const searchOnly = [...new Set(searched)].filter((l) => !cands.has(l.toLowerCase()));
  const extra = await interestFor(searchOnly, names);
  for (const l of searched) {
    const e = extra.get(l.toLowerCase());
    upsert(l, { viaSearch: true, ...(e ? { starRepos: Math.max(cands.get(l.toLowerCase())?.starRepos ?? 0, e.stars), prRepos: Math.max(cands.get(l.toLowerCase())?.prRepos ?? 0, e.prs) } : {}) });
  }
  for (const c of cands.values()) c.interest = c.starRepos + 2 * c.prRepos + (c.viaSearch ? 1 : 0);

  // Fetch profiles for the plausible slice only: cheap GraphQL batches.
  const pool = [...cands.values()].sort((a, b) => b.interest - a.interest).slice(0, SEEDS_FILE ? 40000 : 20000);
  console.log(`profiles to fetch: ${pool.length} (cached: ${cacheSize()})`);
  const profiles = await cachedProfiles(pool.map((c) => c.login));

  // Anyone already in the review sheet is skipped too (the xAI stream reports only new people)
  const dedupe = loadDedupe([...DEFAULT_FILES, "~/Desktop/arca-final.csv", "~/Desktop/arca-xai.csv"]);
  const skips: Record<string, number> = {};
  const skip = (r: string) => { skips[r] = (skips[r] ?? 0) + 1; };
  const kept: Array<Cand & { p: ProfileLite; region: Region; score: number }> = [];

  const seedSet = new Set<string>(SEEDS_FILE ? JSON.parse(fs.readFileSync(SEEDS_FILE, "utf8")).map((s: string) => s.toLowerCase()) : []);
  for (const c of pool) {
    if (seedSet.has(c.login.toLowerCase())) { skip("is a seed"); continue; }
    const p = profiles.get(c.login.toLowerCase());
    if (!p) { skip("profile not found"); continue; }
    const r = prefilter(p, c.interest, dedupe);
    if (r.skip) { skip(r.skip); continue; }
    kept.push({ ...c, p, region: r.region, score: r.score });
  }
  kept.sort((a, b) => b.score - a.score);
  console.log("skips:", skips);
  console.log(`kept ${kept.length}; NYC ${kept.filter((k) => k.region === "NYC").length}, SF ${kept.filter((k) => k.region === "SF").length}, unknown ${kept.filter((k) => k.region === "UNKNOWN").length}`);

  // At most 15% of the shortlist may have an unknown location (LinkedIn resolves it later).
  const unknownCap = Math.ceil(LIMIT * 0.15);
  let unknownSeen = 0;
  const top = kept.filter((k) => k.region !== "UNKNOWN" || ++unknownSeen <= unknownCap).slice(0, LIMIT);
  fs.writeFileSync(`${OUT}/candidates.json`, JSON.stringify({ skips, total: kept.length, top }, null, 1));
  console.log(top.slice(0, 15).map((t) => `${t.login} (${t.p.name}) ${t.region} score=${t.score} stars=${t.starRepos} prs=${t.prRepos} ${t.p.location ?? ""} | ${(t.p.bio ?? "").slice(0, 60)}`).join("\n"));

  if (SEED) {
    const client = new MongoClient(process.env.MONGODB_URI || "mongodb://127.0.0.1:27018");
    await client.connect();
    const users = client.db(process.env.MONGODB_DB).collection<any>("users");
    for (const t of top) {
      await users.updateOne(
        { _id: t.login },
        {
          $setOnInsert: {
            _id: t.login, status: "pending", depth: 1, parentRatings: [], discoveredVia: "discovery",
            scrapedConnections: { followers: false, following: false },
          },
          $set: { priority: t.score + (XAI ? 600 : QUAD ? 600 : 0), ...(XAI ? { xaiStream: true } : {}), ...(QUAD ? { quadStream: true, quadDistance: 1, quadPath: ["repo:" + (t.repo ?? "?")] } : {}), discovery: { starRepos: t.starRepos, prRepos: t.prRepos, viaSearch: t.viaSearch, region: t.region, mode: XAI ? "xai-peers" : QUAD ? "quad-peers" : SEEDS_FILE ? "seed-peers" : "life-science" } },
        },
        { upsert: true }
      );
    }
    console.log(`seeded ${top.length} users into Mongo`);
    await client.close();
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
