// Evidence dossier for the second-pass review: what a candidate has actually shipped on GitHub.
// All calls are free GitHub REST calls (no RapidAPI credits).
import { rest } from "../discovery/github.js";
import { createLimiter } from "../utils/limiter.js";

export interface RepoDossier {
  name: string;
  url: string;
  description: string | null;
  homepage: string | null;
  stars: number;
  forks: number;
  language: string | null;
  pushedAt: string | null;
  languages: Record<string, number>; // percent of bytes, top 5
  readme: string; // first ~1,800 chars
  commitsLast12m: number; // by this author, capped at 30
  recentCommits: string[]; // first lines of the last commit messages by this author
  markers: string[]; // frontend/backend/infra/test markers from the root listing
  deps: string[]; // notable dependency names from package.json / pyproject / requirements
}

export interface PrDossier {
  totalOpened: number; // PRs authored in other people's repos
  merged: number;
  recent: Array<{ title: string; repo: string; url: string; state: string }>;
}

export interface Dossier {
  login: string;
  publicRepos: number;
  repos: RepoDossier[];
  prs: PrDossier;
  fetchedAt: string;
}

const restLimiter = createLimiter(6, 0);
const searchLimiter = createLimiter(1, 2200); // search API: 30 requests/min

// --- pure helpers (unit tested) ---

export function detectMarkers(rootNames: string[]): string[] {
  const names = new Set(rootNames.map((n) => n.toLowerCase()));
  const has = (re: RegExp) => [...names].some((n) => re.test(n));
  const out: string[] = [];
  if (has(/^(web|client|frontend|app|apps|pages|components|ui|public)$/) || names.has("next.config.js") || names.has("next.config.ts") || names.has("vite.config.ts")) out.push("frontend");
  if (has(/^(server|api|backend|services|functions|routes|cmd)$/) || names.has("main.py") || names.has("manage.py")) out.push("backend");
  if (names.has("dockerfile") || names.has("docker-compose.yml") || names.has("compose.yaml")) out.push("docker");
  if (names.has(".github")) out.push("ci");
  if (has(/^(terraform|k8s|helm|infra|deploy)$/)) out.push("infra-as-code");
  if (has(/^(tests?|__tests__|spec|e2e)$/)) out.push("tests");
  return out;
}

const NOTABLE_DEPS = /^(next|react|react-dom|vue|svelte|angular|express|fastify|hono|trpc|@trpc\/.*|prisma|drizzle-orm|tailwindcss|openai|anthropic|@anthropic-ai\/sdk|ai|langchain|@langchain\/.*|llamaindex|langgraph|crewai|autogen|pydantic|fastapi|flask|django|sqlalchemy|celery|redis|postgres|pg|supabase|stripe|temporal.*|pytorch|torch|transformers|numpy|pandas|scikit-learn|playwright|puppeteer|docker|kubernetes|terraform)$/i;

export function parsePackageDeps(packageJson: string): string[] {
  try {
    const j = JSON.parse(packageJson);
    const names = Object.keys({ ...(j.dependencies ?? {}), ...(j.devDependencies ?? {}) });
    return names.filter((n) => NOTABLE_DEPS.test(n)).slice(0, 25);
  } catch {
    return [];
  }
}

export function parsePythonDeps(text: string): string[] {
  const names = text
    .split("\n")
    .map((l) => l.trim().replace(/^["']|["',]+$/g, ""))
    .map((l) => l.match(/^([A-Za-z0-9_.-]+)/)?.[1]?.toLowerCase() ?? "")
    .filter(Boolean);
  return [...new Set(names.filter((n) => NOTABLE_DEPS.test(n)))].slice(0, 25);
}

export function languagePercents(bytes: Record<string, number>): Record<string, number> {
  const total = Object.values(bytes).reduce((a, b) => a + b, 0) || 1;
  return Object.fromEntries(
    Object.entries(bytes)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([k, v]) => [k, Math.round((100 * v) / total)])
  );
}

// Own, non-fork, non-archived repos ranked by stars and recency.
export function pickRepos<T extends { fork: boolean; archived: boolean; stargazers_count: number; pushed_at: string | null; size: number }>(repos: T[], n = 5, now = Date.now()): T[] {
  const score = (r: T) => {
    const ageDays = r.pushed_at ? (now - new Date(r.pushed_at).getTime()) / 864e5 : 9999;
    return Math.log2(r.stargazers_count + 1) * 2 + (ageDays < 365 ? 3 : ageDays < 730 ? 1 : 0) + (r.size > 50 ? 1 : 0);
  };
  return repos.filter((r) => !r.fork && !r.archived && r.size > 0).sort((a, b) => score(b) - score(a)).slice(0, n);
}

// --- GitHub calls ---

const RAW = { headers: { accept: "application/vnd.github.raw+json" } };

async function rawFile(owner: string, repo: string, path: string, max = 20000): Promise<string> {
  const data = await restLimiter(() => rest<string>("GET /repos/{owner}/{repo}/contents/{path}", { owner, repo, path, ...RAW }));
  return typeof data === "string" ? data.slice(0, max) : "";
}

async function repoDossier(login: string, r: any): Promise<RepoDossier> {
  const [owner, repo] = r.full_name.split("/");
  const since = new Date(Date.now() - 365 * 864e5).toISOString();
  const [readme, langs, commits, root] = await Promise.all([
    restLimiter(() => rest<string>("GET /repos/{owner}/{repo}/readme", { owner, repo, ...RAW })),
    restLimiter(() => rest<Record<string, number>>("GET /repos/{owner}/{repo}/languages", { owner, repo })),
    restLimiter(() => rest<any[]>("GET /repos/{owner}/{repo}/commits", { owner, repo, author: login, since, per_page: 30 })),
    restLimiter(() => rest<any[]>("GET /repos/{owner}/{repo}/contents/", { owner, repo })),
  ]);
  const rootNames = Array.isArray(root) ? root.map((e) => e.name as string) : [];
  let deps: string[] = [];
  if (rootNames.includes("package.json")) deps = parsePackageDeps(await rawFile(owner, repo, "package.json"));
  else if (rootNames.includes("pyproject.toml")) deps = parsePythonDeps(await rawFile(owner, repo, "pyproject.toml"));
  else if (rootNames.includes("requirements.txt")) deps = parsePythonDeps(await rawFile(owner, repo, "requirements.txt"));
  return {
    name: r.name,
    url: r.html_url,
    description: r.description,
    homepage: r.homepage || null,
    stars: r.stargazers_count,
    forks: r.forks_count,
    language: r.language,
    pushedAt: r.pushed_at,
    languages: languagePercents(langs ?? {}),
    readme: (typeof readme === "string" ? readme : "").replace(/\s+/g, " ").slice(0, 1800),
    commitsLast12m: Array.isArray(commits) ? commits.length : 0,
    recentCommits: (Array.isArray(commits) ? commits : []).slice(0, 8).map((c) => String(c.commit?.message ?? "").split("\n")[0].slice(0, 100)),
    markers: detectMarkers(rootNames),
    deps,
  };
}

async function prDossier(login: string): Promise<PrDossier> {
  const q = `author:${login} type:pr -user:${login}`;
  const [recent, merged] = await Promise.all([
    searchLimiter(() => rest<any>("GET /search/issues", { q, sort: "updated", order: "desc", per_page: 10 })),
    searchLimiter(() => rest<any>("GET /search/issues", { q: q + " is:merged", per_page: 1 })),
  ]);
  return {
    totalOpened: recent?.total_count ?? 0,
    merged: merged?.total_count ?? 0,
    recent: (recent?.items ?? []).map((i: any) => ({
      title: String(i.title).slice(0, 110),
      repo: String(i.repository_url).replace("https://api.github.com/repos/", ""),
      url: i.html_url,
      state: i.pull_request?.merged_at ? "merged" : i.state,
    })),
  };
}

export async function buildDossier(login: string, nRepos = 5): Promise<Dossier> {
  const all = (await rest<any[]>("GET /users/{username}/repos", { username: login, type: "owner", sort: "pushed", per_page: 100 })) ?? [];
  const picked = pickRepos(all, nRepos);
  const [repos, prs] = await Promise.all([Promise.all(picked.map((r) => repoDossier(login, r))), prDossier(login)]);
  return { login, publicRepos: all.length, repos, prs, fetchedAt: new Date().toISOString() };
}

export function renderDossier(d: Dossier): string {
  const lines = [`Public repos (own): ${d.publicRepos}`];
  for (const r of d.repos) {
    lines.push(
      `\nREPO ${r.url} [${Object.entries(r.languages).map(([k, v]) => `${k} ${v}%`).join(", ") || r.language || "?"}] ${r.stars} stars, ${r.forks} forks, last push ${r.pushedAt?.slice(0, 10) ?? "?"}`,
      r.description ? `  Description: ${r.description}` : "",
      r.homepage ? `  Homepage/deploy: ${r.homepage}` : "",
      `  Author commits last 12 months: ${r.commitsLast12m}${r.commitsLast12m >= 30 ? "+" : ""}; markers: ${r.markers.join(", ") || "none"}; notable deps: ${r.deps.join(", ") || "none"}`,
      r.recentCommits.length ? `  Recent commits: ${r.recentCommits.join(" | ")}` : "",
      r.readme ? `  README: ${r.readme}` : "  README: (none)"
    );
  }
  lines.push(`\nPRs authored in other people's repos: ${d.prs.totalOpened} opened, ${d.prs.merged} merged. Most recent:`);
  for (const p of d.prs.recent) lines.push(`  - [${p.state}] ${p.repo}: ${p.title} ${p.url}`);
  return lines.filter(Boolean).join("\n");
}
