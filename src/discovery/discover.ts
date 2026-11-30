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
import { fetchProfilesBatch, rest, ProfileLite } from "./github.js";
import { chQuery, contributorsOfRepos, stargazersOfRepos } from "./clickhouse.js";
import { findTopicRepos, RepoRef } from "./topics.js";
import { regionOf, Region } from "./geo.js";
import { loadDedupe } from "./dedupe.js";

dotenv.config();

const args = process.argv.slice(2);
const flag = (n: string, d?: string) => {
  const i = args.indexOf(`--${n}`);
  return i >= 0 ? args[i + 1] ?? "true" : d;
};
const LIMIT = Number(flag("limit", "150"));
const SEED = args.includes("--seed");
const OUT = "output";
fs.mkdirSync(OUT, { recursive: true });

const cachePath = `${OUT}/profile-cache.json`;
const profileCache: Record<string, ProfileLite | null> = fs.existsSync(cachePath)
  ? JSON.parse(fs.readFileSync(cachePath, "utf8"))
  : {};

async function cachedProfiles(logins: string[]): Promise<Map<string, ProfileLite>> {
  const need = logins.filter((l) => !(l.toLowerCase() in profileCache));
  let done = 0;
  const fetched = await fetchProfilesBatch(need, (found) => {
    for (const [k, v] of found) profileCache[k] = v;
    if (++done % 50 === 0) {
      console.log(`  fetched ${done * 40}/${need.length}`);
      fs.writeFileSync(cachePath, JSON.stringify(profileCache));
    }
  });
  // anything not returned is a deleted/renamed account
  for (const l of need) if (!(l.toLowerCase() in profileCache)) profileCache[l.toLowerCase()] = fetched.get(l.toLowerCase()) ?? null;
  fs.writeFileSync(cachePath, JSON.stringify(profileCache));
  const out = new Map<string, ProfileLite>();
  for (const l of logins) {
    const p = profileCache[l.toLowerCase()];
    if (p) out.set(l.toLowerCase(), p);
  }
  return out;
}

interface Cand {
  login: string;
  interest: number; // life-science interest: stars + 2 x PR/issue repos
  starRepos: number;
  prRepos: number;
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
const SEARCH_LOCS = ["New York", "Brooklyn", "San Francisco"];

async function searchCandidates(): Promise<string[]> {
  const logins: string[] = [];
  for (const loc of SEARCH_LOCS)
    for (const kw of SEARCH_KEYWORDS) {
      const data: any = await rest("GET /search/users", { q: `${kw} location:"${loc}" type:user repos:>3`, per_page: 100 });
      logins.push(...(data?.items ?? []).map((i: any) => i.login));
      await new Promise((r) => setTimeout(r, 2200)); // search API: 30 req/min
    }
  return logins;
}

// GitHub-only proxy for "young product engineer at a startup" (the hard filters on LinkedIn data run later).
const ENGINEER_BIO = /\b(engineer|developer|founder|co-?founder|cto|swe|software|full[- ]?stack|startup|founding|building|product)\b/i;
const ACADEMIC_BIO = /\b(ph\.?d|professor|postdoc|post-doc|scientist|researcher|research (assistant|fellow|associate)|lecturer|faculty|lab\b|university|institute|hospital)\b/i;

function profileFit(p: ProfileLite): number {
  const text = `${p.bio ?? ""} ${p.company ?? ""}`;
  let s = 0;
  if (ENGINEER_BIO.test(text)) s += 4;
  if (ACADEMIC_BIO.test(text)) s -= 8;
  const y = new Date(p.createdAt).getFullYear();
  if (y >= 2016) s += 2;
  if (y < 2013) s -= 3;
  if (p.company) s += 1;
  return s;
}

const STUDENT = /\b(student|undergrad(uate)?|intern(ship)?|class of 20(2[5-9])|candidate for|ph\.?d\.? (student|candidate)|freshman|sophomore|junior at|senior at)\b/i;
const ORG_LIKE = /\b(inc|labs|team|official|org|bot)\b/i;

async function main() {
  const repos = await getTopicRepos();
  const names = repos.map((r) => r.fullName);
  console.log(`life-science repos: ${names.length}`);

  const cands = new Map<string, Cand>();
  const upsert = (login: string, patch: Partial<Cand>) => {
    const k = login.toLowerCase();
    const c = cands.get(k) ?? { login, interest: 0, starRepos: 0, prRepos: 0, viaSearch: false };
    Object.assign(c, patch);
    cands.set(k, c);
  };

  const [stars, prs] = await Promise.all([
    stargazersOfRepos(names, { minRepos: 2, sinceYears: 3 }),
    contributorsOfRepos(names, { minRepos: 1, sinceYears: 3 }),
  ]);
  console.log(`clickhouse: ${stars.length} starrers (>=2 repos), ${prs.length} PR/issue openers`);
  for (const s of stars) upsert(s.login, { starRepos: s.repoCount });
  for (const p of prs) upsert(p.login, { prRepos: p.repoCount });

  const searched = await searchCandidates();
  console.log(`user search: ${new Set(searched.map((s) => s.toLowerCase())).size} users`);
  const searchOnly = [...new Set(searched)].filter((l) => !cands.has(l.toLowerCase()));
  const extra = await interestFor(searchOnly, names);
  for (const l of searched) {
    const e = extra.get(l.toLowerCase());
    upsert(l, { viaSearch: true, ...(e ? { starRepos: Math.max(cands.get(l.toLowerCase())?.starRepos ?? 0, e.stars), prRepos: Math.max(cands.get(l.toLowerCase())?.prRepos ?? 0, e.prs) } : {}) });
  }
  for (const c of cands.values()) c.interest = c.starRepos + 2 * c.prRepos + (c.viaSearch ? 1 : 0);

  // Fetch profiles for the plausible slice only: cheap GraphQL batches.
  const pool = [...cands.values()].sort((a, b) => b.interest - a.interest).slice(0, 20000);
  console.log(`profiles to fetch: ${pool.length} (cached: ${Object.keys(profileCache).length})`);
  const profiles = await cachedProfiles(pool.map((c) => c.login));

  const dedupe = loadDedupe();
  const skips: Record<string, number> = {};
  const skip = (r: string) => { skips[r] = (skips[r] ?? 0) + 1; };
  const kept: Array<Cand & { p: ProfileLite; region: Region; score: number }> = [];

  for (const c of pool) {
    const p = profiles.get(c.login.toLowerCase());
    if (!p) { skip("profile not found"); continue; }
    const region = regionOf(p.location);
    if (region === "OTHER") { skip("location outside NYC/SF"); continue; }
    if (region === "UNKNOWN" && c.interest < 3) { skip("no location, weak life-sci signal"); continue; }
    if (!p.name || !p.name.trim().includes(" ")) { skip("no real name"); continue; }
    if (ORG_LIKE.test(p.name)) { skip("org-like account"); continue; }
    if (STUDENT.test(`${p.bio ?? ""} ${p.company ?? ""}`)) { skip("student/intern bio"); continue; }
    if (p.publicRepos < 3) { skip("fewer than 3 public repos"); continue; }
    if (p.followers > 5000) { skip("too famous (>5k followers)"); continue; }
    if (/arca/i.test(p.company ?? "")) { skip("current Arca employee"); continue; }
    const known = dedupe.isKnown({ name: p.name, linkedin: p.linkedin });
    if (known) { skip(`already sourced (${known})`); continue; }
    // Location dominates (Arca is NYC-first); interest is capped so heavy starrers do not drown out locals.
    const score = Math.min(c.interest, 10) + (region === "NYC" ? 10 : region === "SF" ? 5 : -2) + (p.linkedin ? 3 : 0) + (p.twitter ? 0.5 : 0) + (p.isHireable ? 1 : 0) + profileFit(p);
    kept.push({ ...c, p, region, score });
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
          $set: { priority: t.score, discovery: { starRepos: t.starRepos, prRepos: t.prRepos, viaSearch: t.viaSearch, region: t.region } },
        },
        { upsert: true }
      );
    }
    console.log(`seeded ${top.length} users into Mongo`);
    await client.close();
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
