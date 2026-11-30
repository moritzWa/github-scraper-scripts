import { describe, expect, it } from "vitest";
import { detectMarkers, languagePercents, parsePackageDeps, parsePythonDeps, pickRepos } from "./dossier.js";
import { blendScores, rescore, Review } from "./second-pass.js";

const j = (score: number | null) => ({ score, evidence: "", urls: [] });
const review = (scores: Array<number | null>, confidence: "low" | "medium" | "high" = "high"): Review => ({
  builder_signal: j(scores[0]), role_fit: j(scores[1]), ai_agent_experience: j(scores[2]), talent_magnet: j(scores[3]), seniority_fit: j(scores[4]), tech_stack_fit: j(scores[5]),
  shipped_fullstack: "yes", agent_product: "unknown", confidence, verdict: "",
});

describe("dossier helpers", () => {
  it("detects frontend/backend/infra markers", () => {
    expect(detectMarkers(["web", "api", "Dockerfile", ".github", "tests"]).sort()).toEqual(["backend", "ci", "docker", "frontend", "tests"]);
    expect(detectMarkers(["README.md"])).toEqual([]);
  });
  it("extracts notable deps", () => {
    expect(parsePackageDeps(JSON.stringify({ dependencies: { next: "1", left_pad: "1", openai: "4" }, devDependencies: { tailwindcss: "3" } }))).toEqual(["next", "openai", "tailwindcss"]);
    expect(parsePythonDeps("fastapi==0.1\nrequests\nopenai>=1\n")).toEqual(["fastapi", "openai"]);
    expect(parsePackageDeps("not json")).toEqual([]);
  });
  it("computes language percents and picks own active repos", () => {
    expect(languagePercents({ TypeScript: 750, Python: 250 })).toEqual({ TypeScript: 75, Python: 25 });
    const now = Date.parse("2026-11-30");
    const repos = [
      { fork: true, archived: false, stargazers_count: 999, pushed_at: "2026-11-01", size: 100, id: "fork" },
      { fork: false, archived: false, stargazers_count: 5, pushed_at: "2026-10-01", size: 100, id: "recent" },
      { fork: false, archived: false, stargazers_count: 5, pushed_at: "2019-01-01", size: 100, id: "old" },
      { fork: false, archived: true, stargazers_count: 500, pushed_at: "2026-10-01", size: 100, id: "archived" },
    ];
    expect(pickRepos(repos, 2, now).map((r) => r.id)).toEqual(["recent", "old"]);
  });
});

describe("second-pass scoring", () => {
  const p1 = { builder_signal: 1, role_fit: 2, ai_agent_experience: 1, talent_magnet: 0, seniority_fit: 3, tech_stack_fit: 2 };
  it("unknown keeps the pass-1 score (private work is never a penalty)", () => {
    const b = blendScores(p1, review([null, null, null, null, null, null]));
    expect(b).toEqual(p1);
    expect(rescore(50, p1, b)).toBe(50);
  });
  it("blends 70/30 and applies criterion weights", () => {
    const b = blendScores(p1, review([3, null, null, null, null, null]));
    expect(b.builder_signal).toBe(2.4); // 0.7*3 + 0.3*1
    // builder_signal weight is 3: +1.4 * 3 = +4.2
    expect(rescore(50, p1, b)).toBeCloseTo(54.2, 1);
  });
  it("trusts a low-confidence review less", () => {
    expect(blendScores(p1, review([3, 2, 1, 0, 3, 2], "low")).builder_signal).toBe(2);
  });
});
