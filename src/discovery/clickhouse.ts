// GitHub removed the stargazers/watchers endpoints (REST and GraphQL both return
// empty/404 now). The public ClickHouse playground mirrors GH Archive's full event
// stream (WatchEvent = star) with minute-level freshness, queryable for free.
const ENDPOINT = "https://play.clickhouse.com/?user=play&default_format=JSONCompact";

export async function chQuery<T = any[]>(sql: string): Promise<T[]> {
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await fetch(ENDPOINT, { method: "POST", body: sql });
    const text = await res.text();
    if (res.ok) return JSON.parse(text).data as T[];
    if (attempt === 3) throw new Error(`ClickHouse ${res.status}: ${text.slice(0, 300)}`);
    await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
  }
  return [];
}

const quote = (repos: string[]) => repos.map((r) => `'${r.replace(/'/g, "")}'`).join(",");

export interface ActorScore {
  repo?: string; // one of the matching repos (path evidence)
  login: string;
  repoCount: number;
  events: number;
}

// Users who starred >= minRepos of the given repos since `sinceYears` ago.
export async function stargazersOfRepos(
  repos: string[],
  opts: { minRepos?: number; sinceYears?: number; limit?: number } = {}
): Promise<ActorScore[]> {
  const { minRepos = 2, sinceYears = 3, limit = 20000 } = opts;
  const rows = await chQuery<[string, number, number, string]>(`
    SELECT actor_login, uniqExact(repo_name) AS repos, count() AS events, any(repo_name) AS repo
    FROM github_events
    WHERE event_type = 'WatchEvent'
      AND repo_name IN (${quote(repos)})
      AND created_at > now() - INTERVAL ${sinceYears} YEAR
      AND actor_login NOT LIKE '%[bot]'
    GROUP BY actor_login
    HAVING repos >= ${minRepos}
    ORDER BY repos DESC, events DESC
    LIMIT ${limit}`);
  return rows.map(([login, repoCount, events, repo]) => ({ login, repoCount: Number(repoCount), events: Number(events), repo }));
}

// Users who opened PRs / issues against the given repos (stronger signal than a star).
export async function contributorsOfRepos(
  repos: string[],
  opts: { minRepos?: number; sinceYears?: number; limit?: number } = {}
): Promise<ActorScore[]> {
  const { minRepos = 1, sinceYears = 3, limit = 20000 } = opts;
  const rows = await chQuery<[string, number, number, string]>(`
    SELECT actor_login, uniqExact(repo_name) AS repos, count() AS events, any(repo_name) AS repo
    FROM github_events
    WHERE event_type IN ('PullRequestEvent','IssuesEvent')
      AND action = 'opened'
      AND repo_name IN (${quote(repos)})
      AND created_at > now() - INTERVAL ${sinceYears} YEAR
      AND actor_login NOT LIKE '%[bot]'
    GROUP BY actor_login
    HAVING repos >= ${minRepos}
    ORDER BY repos DESC, events DESC
    LIMIT ${limit}`);
  return rows.map(([login, repoCount, events, repo]) => ({ login, repoCount: Number(repoCount), events: Number(events), repo }));
}
