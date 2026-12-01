// Free ClickHouse peer discovery that ignores job-list / curated-list repos and keeps real code repos only.
import { chQuery, contributorsOfRepos, stargazersOfRepos } from "../discovery/clickhouse.js";

const NOISE_TOKENS = new Set(["newgrad", "internship", "internships", "awesome", "interview", "interviews", "leetcode", "cheatsheet", "cheatsheets", "roadmap", "roadmaps", "list", "lists", "resources", "tutorial", "tutorials", "bootcamp", "dsa", "handbook", "hacktoberfest", "contributions", "books", "apis", "jobs", "job", "hiring", "learn", "learning", "course", "courses", "notes", "dotfiles", "homework", "assignment", "assignments", "challenge", "challenges", "algorithms", "grad", "summer2025", "summer2026", "summer2024", "offseason"]);

// "cvrve/New-Grad", "SimplifyJobs/Summer2025-Internships", "sindresorhus/awesome", "kamranahmedse/developer-roadmap"
export function isNoiseRepo(fullName: string): boolean {
  const name = fullName.split("/").pop() ?? fullName;
  const tokens = name.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  if (tokens.some((t) => NOISE_TOKENS.has(t))) return true;
  const joined = name.toLowerCase().replace(/[^a-z0-9]/g, "");
  return /newgrad|internship|awesome|leetcode|cheatsheet|roadmap|interviewprep|summer20\d\d/.test(joined);
}

const q = (s: string) => `'${s.replace(/'/g, "")}'`;

export interface Peer { login: string; repo: string; kind: "pr" | "star"; events: number }

export async function peerCandidates(seeds: string[]): Promise<{ repos: Array<{ repo: string; ev: number; stars: number }>; dropped: number; peers: Peer[] }> {
  const list = seeds.map(q).join(",");
  const rows = await chQuery<[string, number]>(`
    SELECT repo_name, count() ev FROM github_events
    WHERE event_type IN ('PushEvent','PullRequestEvent') AND actor_login IN (${list}) AND created_at > now() - INTERVAL 2 YEAR
    GROUP BY repo_name HAVING ev >= 5 ORDER BY ev DESC LIMIT 1500`);
  const cand = rows.map((r) => ({ repo: r[0], ev: Number(r[1]) }));
  const clean = cand.filter((c) => !isNoiseRepo(c.repo));
  const stars = new Map<string, number>();
  for (let i = 0; i < clean.length; i += 400) {
    const chunk = clean.slice(i, i + 400).map((c) => q(c.repo)).join(",");
    const rs = await chQuery<[string, number]>(`SELECT repo_name, count() FROM github_events WHERE event_type = 'WatchEvent' AND repo_name IN (${chunk}) GROUP BY repo_name`);
    for (const r of rs) stars.set(r[0], Number(r[1]));
  }
  // real code repos: the seed has 20+ commit/PR events there, or the repo has 10+ stars
  const kept = clean.map((c) => ({ ...c, stars: stars.get(c.repo) ?? 0 })).filter((c) => c.ev >= 20 || c.stars >= 10);
  const names = kept.map((c) => c.repo);
  const owners = new Set(seeds.map((s) => s.toLowerCase()));
  const own = names.filter((n) => owners.has(n.split("/")[0].toLowerCase()));
  const peers: Peer[] = [];
  if (names.length) for (const p of await contributorsOfRepos(names, { minRepos: 1, sinceYears: 3, limit: 20000 })) peers.push({ login: p.login, repo: p.repo ?? "?", kind: "pr", events: p.events });
  if (own.length) for (const p of await stargazersOfRepos(own, { minRepos: 1, sinceYears: 3, limit: 20000 })) peers.push({ login: p.login, repo: p.repo ?? "?", kind: "star", events: p.events });
  return { repos: kept, dropped: cand.length - kept.length, peers };
}
