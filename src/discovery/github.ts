import { Octokit } from "@octokit/core";
import dotenv from "dotenv";
import { execSync } from "child_process";

dotenv.config();

export function githubToken(): string {
  return (
    process.env.GITHUB_ACCESS_TOKEN ||
    execSync("gh auth token", { encoding: "utf8" }).trim()
  );
}

export const octokit = new Octokit({ auth: githubToken() });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// REST call with rate-limit / abuse backoff.
export async function rest<T = any>(
  route: string,
  params: Record<string, unknown> = {}
): Promise<T | null> {
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const res = await octokit.request(route, params as any);
      return res.data as T;
    } catch (err: any) {
      const status = err?.status;
      if (status === 404 || status === 451 || status === 403 && /disabled|blocked/i.test(err.message)) return null;
      if (status === 403 || status === 429) {
        const reset = Number(err?.response?.headers?.["x-ratelimit-reset"]) * 1000;
        const retryAfter = Number(err?.response?.headers?.["retry-after"]) * 1000;
        const wait = retryAfter || (reset ? Math.max(reset - Date.now(), 1000) : 30000);
        await sleep(Math.min(wait + 500, 120000));
        continue;
      }
      if (attempt === 4) throw err;
      await sleep(1000 * (attempt + 1));
    }
  }
  return null;
}

export interface ProfileLite {
  login: string;
  name: string | null;
  bio: string | null;
  location: string | null;
  company: string | null;
  createdAt: string;
  followers: number;
  twitter: string | null;
  websiteUrl: string | null;
  linkedin: string | null;
  publicRepos: number;
  isHireable: boolean;
  lastPush: string | null; // most recent push to any public repo (null if none)
  socials?: Array<{ provider: string; url: string }>;
  orgs?: string[];
}

const PROFILE_FIELDS = `login name bio location company createdAt websiteUrl twitterUsername isHireable
  followers { totalCount } repositories(privacy: PUBLIC, first: 1, orderBy: {field: PUSHED_AT, direction: DESC}) { totalCount nodes { pushedAt } }
  socialAccounts(first: 8) { nodes { provider url } } organizations(first: 20) { nodes { login } }`;

// Batch-fetch profiles via GraphQL aliases: ~1 rate-limit point per 50 users
// (the REST /users/{login} route costs 1 point per user).
export async function fetchProfilesBatch(
  logins: string[],
  onChunk?: (found: Map<string, ProfileLite>) => void,
  concurrency = 4
): Promise<Map<string, ProfileLite>> {
  const out = new Map<string, ProfileLite>();
  const CHUNK = 40;
  const chunks: string[][] = [];
  for (let i = 0; i < logins.length; i += CHUNK) chunks.push(logins.slice(i, i + CHUNK));

  async function fetchChunk(chunk: string[]) {
    const body = chunk
      .map((l, j) => `u${j}: user(login: ${JSON.stringify(l)}) { ${PROFILE_FIELDS} }`)
      .join("\n");
    let data: any;
    for (let attempt = 0; attempt < 4 && !data; attempt++) {
      try {
        data = await octokit.graphql(`query { ${body} }`);
      } catch (err: any) {
        // GraphQL returns partial data with NOT_FOUND errors for missing users
        if (err?.data) data = err.data;
        else await sleep(2000 * (attempt + 1));
      }
    }
    const found = new Map<string, ProfileLite>();
    for (const u of Object.values<any>(data ?? {})) {
      if (!u) continue;
      const linkedin = u.socialAccounts?.nodes?.find((n: any) => n.provider === "LINKEDIN")?.url ?? null;
      found.set(u.login.toLowerCase(), {
        login: u.login,
        name: u.name,
        bio: u.bio,
        location: u.location,
        company: u.company,
        createdAt: u.createdAt,
        followers: u.followers.totalCount,
        twitter: u.twitterUsername,
        websiteUrl: u.websiteUrl,
        linkedin,
        publicRepos: u.repositories.totalCount,
        isHireable: !!u.isHireable,
        lastPush: u.repositories.nodes?.[0]?.pushedAt ?? null,
        socials: (u.socialAccounts?.nodes ?? []).map((n: any) => ({ provider: n.provider, url: n.url })),
        orgs: (u.organizations?.nodes ?? []).map((n: any) => n.login),
      });
    }
    for (const [k, v] of found) out.set(k, v);
    onChunk?.(found);
  }

  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(concurrency, chunks.length) }, async () => {
      while (next < chunks.length) await fetchChunk(chunks[next++]);
    })
  );
  return out;
}
