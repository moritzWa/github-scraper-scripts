// Measures each candidate-discovery source: how many unique users it yields and
// how many of a random sample are in NYC/SF, have a real name and a young account.
import fs from "fs";
import { fetchProfilesBatch, rest } from "./github.js";
import { contributorsOfRepos, stargazersOfRepos } from "./clickhouse.js";
import { findTopicRepos } from "./topics.js";
import { regionOf } from "./geo.js";

const SAMPLE = Number(process.env.SAMPLE ?? 200);

function sample<T>(arr: T[], n: number): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a.slice(0, n);
}

async function evaluate(name: string, logins: string[], note = "") {
  const unique = [...new Set(logins.map((l) => l.toLowerCase()))].filter((l) => !l.includes("[bot]"));
  const t0 = Date.now();
  const profiles = await fetchProfilesBatch(sample(unique, SAMPLE));
  const ps = [...profiles.values()];
  const n = ps.length || 1;
  const pct = (f: (p: (typeof ps)[number]) => boolean) => Math.round((100 * ps.filter(f).length) / n);
  const row = {
    source: name,
    unique: unique.length,
    sampled: ps.length,
    nycPct: pct((p) => regionOf(p.location) === "NYC"),
    sfPct: pct((p) => regionOf(p.location) === "SF"),
    unknownLocPct: pct((p) => regionOf(p.location) === "UNKNOWN"),
    realNamePct: pct((p) => !!p.name && p.name.trim().includes(" ")),
    linkedinOnProfilePct: pct((p) => !!p.linkedin),
    createdSince2018Pct: pct((p) => new Date(p.createdAt).getFullYear() >= 2018),
    yieldNYCorSF: Math.round((unique.length * pct((p) => ["NYC", "SF"].includes(regionOf(p.location)))) / 100),
    secs: Math.round((Date.now() - t0) / 1000),
    note,
  };
  console.log(JSON.stringify(row));
  return row;
}

async function main() {
  const repos = await findTopicRepos();
  console.log(`topic repos: ${repos.length}`);
  fs.mkdirSync("output", { recursive: true });
  fs.writeFileSync("output/topic-repos.json", JSON.stringify(repos, null, 1));
  const names = repos.map((r) => r.fullName);
  const rows: any[] = [];

  // S1 stars via ClickHouse (REST/GraphQL stargazers are gone)
  const stars2 = await stargazersOfRepos(names, { minRepos: 2, sinceYears: 3 });
  rows.push(await evaluate("clickhouse stars >=2 repos (3y)", stars2.map((s) => s.login)));
  const stars4 = stars2.filter((s) => s.repoCount >= 4);
  rows.push(await evaluate("clickhouse stars >=4 repos (3y)", stars4.map((s) => s.login)));

  // S2 PR/issue openers via ClickHouse
  const contrib = await contributorsOfRepos(names, { minRepos: 1, sinceYears: 3 });
  rows.push(await evaluate("clickhouse PR/issue openers (3y)", contrib.map((s) => s.login)));

  // S3 REST contributors of the 40 biggest repos
  const restContribs: string[] = [];
  for (const r of repos.sort((a, b) => b.stars - a.stars).slice(0, 40)) {
    const data: any[] = (await rest("GET /repos/{owner}/{repo}/contributors", {
      owner: r.fullName.split("/")[0], repo: r.fullName.split("/")[1], per_page: 100,
    })) ?? [];
    restContribs.push(...data.filter((d) => d.type === "User").map((d) => d.login));
  }
  rows.push(await evaluate("REST contributors (top 40 repos, 100 each)", restContribs));

  // S4 REST forks owners (top 15 repos, 100 newest each)
  const forkOwners: string[] = [];
  for (const r of repos.slice(0, 15)) {
    const data: any[] = (await rest("GET /repos/{owner}/{repo}/forks", {
      owner: r.fullName.split("/")[0], repo: r.fullName.split("/")[1], per_page: 100, sort: "newest",
    })) ?? [];
    forkOwners.push(...data.map((d) => d.owner.login));
  }
  rows.push(await evaluate("REST forks (15 repos, 100 newest)", forkOwners));

  // S5 user search by location + bio keyword
  const searchLogins: string[] = [];
  for (const loc of ["New York", "Brooklyn", "San Francisco"]) {
    for (const kw of ["bioinformatics", "biotech", "healthcare", "genomics", "clinical", "health"]) {
      const data: any = await rest("GET /search/users", { q: `${kw} location:"${loc}" type:user repos:>5`, per_page: 100 });
      searchLogins.push(...(data?.items ?? []).map((i: any) => i.login));
      await new Promise((r) => setTimeout(r, 2200));
    }
  }
  rows.push(await evaluate("user search (location x bio keyword)", searchLogins));

  fs.writeFileSync("output/discovery-measure.json", JSON.stringify(rows, null, 1));
  fs.writeFileSync("output/discovery-stars2.json", JSON.stringify(stars2));
  fs.writeFileSync("output/discovery-contrib.json", JSON.stringify(contrib));
}
main().catch((e) => { console.error(e); process.exit(1); });
