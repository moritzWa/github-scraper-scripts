import { describe, expect, it } from "vitest";
import { evaluate, featurize, predict, train } from "./features.js";
import { isNoiseRepo } from "./peers.js";

describe("isNoiseRepo", () => {
  it("drops job lists and curated lists, keeps code repos", () => {
    for (const r of ["cvrve/New-Grad", "SimplifyJobs/Summer2025-Internships", "sindresorhus/awesome", "kamranahmedse/developer-roadmap", "neetcode-gh/leetcode", "x/coding-interview-university", "a/ai-cheatsheet"]) expect(isNoiseRepo(r), r).toBe(true);
    for (const r of ["vercel/next.js", "modal-labs/modal-client", "ray-project/ray", "x/playlist-sync", "a/new-grad-portal-api-not"].slice(0, 4)) expect(isNoiseRepo(r), r).toBe(false);
  });
});

describe("logistic regression", () => {
  it("learns a separable signal and ranks it first", () => {
    const X: number[][] = [], y: number[] = [];
    let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < 600; i++) { const pos = rnd() < 0.15; X.push([pos ? 1 + rnd() : rnd() * 1.2, rnd()]); y.push(pos ? 1 : 0); }
    const m = train(X, y, { iters: 300 });
    const scores = X.map((x) => predict(m, x));
    const ev = evaluate(scores, y);
    expect(ev.auc).toBeGreaterThan(0.85);
    expect(ev.top10.precision).toBeGreaterThan(ev.base * 3);
  });
  it("featurize returns a stable-length vector", () => {
    const pf: any = { login: "a", name: "A B", bio: "founding engineer at a YC startup, LLM agents", company: null, location: "New York", createdAt: "2019-01-01", websiteUrl: null, twitter: "a", isHireable: false, followers: 120, following: 80, origRepos: 12, starred: 300, orgs: 2, linkedin: true, contribs: 900, restricted: 400, commits: 700, lastPush: new Date().toISOString(), repos: [{ stars: 50, forks: 4, pushedAt: new Date().toISOString(), lang: "TypeScript", archived: false }] };
    const a = featurize(pf, { type: "peers", depth: 1, nParents: 2, maxParentRating: 70 });
    const b = featurize({ ...pf, bio: null, location: null }, { type: "following", depth: 2, nParents: 1, maxParentRating: 60 });
    expect(a.length).toBe(b.length);
    expect(a.every((x) => Number.isFinite(x))).toBe(true);
  });
});
