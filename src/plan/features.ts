// Free GitHub features (GraphQL, ~1 point per 25 users) and a tiny dependency-free logistic regression.
import fs from "fs";
import { octokit } from "../discovery/github.js";
import { regionOf } from "../discovery/geo.js";

export interface PF {
  login: string; name: string | null; bio: string | null; company: string | null; location: string | null; createdAt: string; websiteUrl: string | null;
  twitter: string | null; isHireable: boolean; followers: number; following: number; origRepos: number; starred: number; orgs: number;
  linkedin: boolean; contribs: number; restricted: number; commits: number; lastPush: string | null;
  repos: Array<{ stars: number; forks: number; pushedAt: string | null; lang: string | null; archived: boolean }>;
}

const FIELDS = `login name bio location company createdAt websiteUrl twitterUsername isHireable
  followers { totalCount } following { totalCount } organizations(first: 10) { totalCount }
  repositories(privacy: PUBLIC, isFork: false, ownerAffiliations: OWNER, first: 20, orderBy: {field: PUSHED_AT, direction: DESC}) { totalCount nodes { stargazerCount forkCount pushedAt isArchived primaryLanguage { name } } }
  socialAccounts(first: 8) { nodes { provider url } }`;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function fetchFeatures(logins: string[], cacheFile: string, concurrency = 6, chunk = 10): Promise<Map<string, PF | null>> {
  const cache: Record<string, PF | null> = fs.existsSync(cacheFile) ? JSON.parse(fs.readFileSync(cacheFile, "utf8")) : {};
  const need = [...new Set(logins)].filter((l) => !(l.toLowerCase() in cache));
  const chunks: string[][] = [];
  for (let i = 0; i < need.length; i += chunk) chunks.push(need.slice(i, i + chunk));
  let next = 0, done = 0;
  async function one(ch: string[]) {
    const body = ch.map((l, j) => `u${j}: user(login: ${JSON.stringify(l)}) { ${FIELDS} }`).join("\n");
    let data: any;
    for (let attempt = 0; attempt < 4 && !data; attempt++) {
      try { data = await octokit.graphql(`query { ${body} }`); }
      catch (err: any) { if (err?.data) data = err.data; else await sleep(3000 * (attempt + 1)); }
    }
    const got = new Set<string>();
    for (const u of Object.values<any>(data ?? {})) {
      if (!u) continue;
      got.add(u.login.toLowerCase());
      cache[u.login.toLowerCase()] = {
        login: u.login, name: u.name, bio: u.bio, company: u.company, location: u.location, createdAt: u.createdAt, websiteUrl: u.websiteUrl, twitter: u.twitterUsername,
        isHireable: !!u.isHireable, followers: u.followers.totalCount, following: u.following.totalCount, origRepos: u.repositories.totalCount, starred: 0,
        orgs: u.organizations.totalCount, linkedin: (u.socialAccounts?.nodes ?? []).some((n: any) => n?.provider === "LINKEDIN") || /linkedin\.com/i.test(u.websiteUrl ?? ""),
        contribs: 0, restricted: 0, commits: 0,
        lastPush: u.repositories.nodes?.[0]?.pushedAt ?? null,
        repos: (u.repositories.nodes ?? []).filter(Boolean).map((r: any) => ({ stars: r.stargazerCount, forks: r.forkCount, pushedAt: r.pushedAt, lang: r.primaryLanguage?.name ?? null, archived: r.isArchived })),
      };
    }
    // a failed query (no data) is retried next run; only a successful response marks missing logins as deleted / renamed
    if (data) for (const l of ch) if (!got.has(l.toLowerCase())) cache[l.toLowerCase()] = null;
    if (++done % 40 === 0) { fs.writeFileSync(cacheFile, JSON.stringify(cache)); console.log(`  features ${done * chunk}/${need.length}`); }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, chunks.length) }, async () => { while (next < chunks.length) await one(chunks[next++]); }));
  if (need.length) fs.writeFileSync(cacheFile, JSON.stringify(cache));
  return new Map(logins.map((l) => [l, cache[l.toLowerCase()] ?? null]));
}

// ---------- features ----------
export interface EdgeInfo { type: "following" | "followers" | "peers" | "search" | "coauthor" | "seed"; depth: number; nParents: number; maxParentRating: number; reciprocal?: boolean }

const re = (s: string) => new RegExp(s, "i");
const BIO = { eng: re("\\b(engineer|developer|swe|programmer|hacker)\\b"), founder: re("\\b(founder|co-?founder|cto|ceo|founding)\\b"), ai: re("\\b(ai|ml|llm|agents?|machine learning|deep learning|nlp)\\b"), startup: re("\\b(startup|yc|y combinator|seed|series [a-c])\\b"), academic: re("\\b(ph\\.?d|professor|postdoc|researcher|scientist|student|undergrad|intern|lab)\\b"), health: re("\\b(health|bio|clinical|medical|pharma|genom\\w*)\\b") };
const LANGS: Array<[string, RegExp]> = [["ts", /^(typescript|javascript)$/i], ["py", /^python$/i], ["rust", /^rust$/i], ["go", /^go$/i], ["jvm", /^(java|kotlin|scala)$/i], ["cpp", /^(c|c\+\+)$/i], ["swift", /^(swift|objective-c)$/i], ["nb", /^jupyter notebook$/i]];
const lg = (x: number) => Math.log1p(Math.max(0, x));

export const FEATURE_NAMES: string[] = [];
export function featurize(p: PF, e: EdgeInfo, now = Date.now()): number[] {
  const v: number[] = [], n: string[] = [];
  const add = (name: string, x: number) => { v.push(x); n.push(name); };
  const text = `${p.bio ?? ""} ${p.company ?? ""}`;
  add("logFollowers", lg(p.followers)); add("logFollowing", lg(p.following)); add("logOrigRepos", lg(p.origRepos)); 
  add("ageYears", (now - new Date(p.createdAt).getTime()) / 3.15e10); add("orgs", Math.min(p.orgs, 8));
  add("hasTwitter", p.twitter ? 1 : 0); add("hasLinkedin", p.linkedin ? 1 : 0); add("hasWebsite", p.websiteUrl ? 1 : 0); add("hasBio", p.bio ? 1 : 0); add("hasCompany", p.company ? 1 : 0); add("hireable", p.isHireable ? 1 : 0);
  for (const [k, r] of Object.entries(BIO)) add("bio_" + k, r.test(text) ? 1 : 0);
  const reg = regionOf(p.location);
  add("regNYC", reg === "NYC" ? 1 : 0); add("regSF", reg === "SF" ? 1 : 0); add("regUnknown", reg === "UNKNOWN" ? 1 : 0);
  const days = p.lastPush ? (now - new Date(p.lastPush).getTime()) / 864e5 : 3650;
  add("logDaysSincePush", lg(days)); add("pushedLast90d", days < 90 ? 1 : 0);
  const live = p.repos.filter((r) => !r.archived);
  add("logStarSum", lg(live.reduce((s, r) => s + r.stars, 0))); add("logMaxStars", lg(Math.max(0, ...live.map((r) => r.stars)))); add("logForkSum", lg(live.reduce((s, r) => s + r.forks, 0)));
  add("activeRepos1y", Math.min(20, live.filter((r) => r.pushedAt && now - new Date(r.pushedAt).getTime() < 365 * 864e5).length));
  const total = live.length || 1;
  for (const [k, r] of LANGS) add("lang_" + k, live.filter((x) => x.lang && r.test(x.lang)).length / total);
  for (const t of ["following", "followers", "peers", "search", "coauthor"] as const) add("edge_" + t, e.type === t ? 1 : 0);
  add("depth", Math.min(e.depth, 3)); add("logParents", lg(e.nParents)); add("parentRating", e.maxParentRating / 100);
  if (!FEATURE_NAMES.length) FEATURE_NAMES.push(...n);
  return v;
}

// ---------- logistic regression ----------
export interface Model { mean: number[]; sd: number[]; w: number[]; b: number }

export function train(X: number[][], y: number[], opts: { l2?: number; iters?: number; lr?: number; posWeight?: number } = {}): Model {
  const { l2 = 0.01, iters = 600, lr = 0.3, posWeight = 3 } = opts;
  const d = X[0].length, n = X.length;
  const mean = Array(d).fill(0), sd = Array(d).fill(0);
  for (const x of X) x.forEach((v, j) => (mean[j] += v / n));
  for (const x of X) x.forEach((v, j) => (sd[j] += (v - mean[j]) ** 2 / n));
  sd.forEach((s, j) => (sd[j] = Math.sqrt(s) || 1));
  const Z = X.map((x) => x.map((v, j) => (v - mean[j]) / sd[j]));
  let w = Array(d).fill(0), b = Math.log((y.reduce((a, c) => a + c, 0) + 1) / (n - y.reduce((a, c) => a + c, 0) + 1));
  for (let it = 0; it < iters; it++) {
    const gw = Array(d).fill(0); let gb = 0, tot = 0;
    for (let i = 0; i < n; i++) {
      let z = b; for (let j = 0; j < d; j++) z += w[j] * Z[i][j];
      const p = 1 / (1 + Math.exp(-z)), wt = y[i] ? posWeight : 1, err = (p - y[i]) * wt;
      for (let j = 0; j < d; j++) gw[j] += err * Z[i][j];
      gb += err; tot += wt;
    }
    for (let j = 0; j < d; j++) w[j] -= lr * (gw[j] / tot + l2 * w[j]);
    b -= lr * (gb / tot);
  }
  return { mean, sd, w, b };
}

export function predict(m: Model, x: number[]): number {
  let z = m.b; for (let j = 0; j < x.length; j++) z += (m.w[j] * (x[j] - m.mean[j])) / m.sd[j];
  return 1 / (1 + Math.exp(-z));
}

// precision of the top fraction of a ranked list and AUC
export function evaluate(scores: number[], y: number[]) {
  const idx = scores.map((s, i) => [s, i]).sort((a, b) => b[0] - a[0]).map((x) => x[1]);
  const pos = y.reduce((a, c) => a + c, 0), base = pos / y.length;
  const at = (frac: number) => { const k = Math.max(1, Math.round(idx.length * frac)); const tp = idx.slice(0, k).filter((i) => y[i]).length; return { k, precision: tp / k, recall: pos ? tp / pos : 0, lift: base ? tp / k / base : 0 }; };
  // AUC by rank sums
  let rankSum = 0; idx.slice().reverse().forEach((i, r) => { if (y[i]) rankSum += r + 1; });
  const auc = pos && y.length - pos ? (rankSum - (pos * (pos + 1)) / 2) / (pos * (y.length - pos)) : 0.5;
  return { n: y.length, pos, base, auc, top5: at(0.05), top10: at(0.1), top20: at(0.2), top30: at(0.3) };
}
