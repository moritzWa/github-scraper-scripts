// Second-pass LLM review of A/B/C survivors: judges what the person actually ships from a GitHub
// evidence dossier (repos, READMEs, commits, deps, PRs) plus LinkedIn role text.
// Hard filters, school/profile/stagnation bonuses and tier cut-offs stay deterministic.
//
//   npx tsx src/review/second-pass.ts [--min 38] [--limit 300] [--force] [--budget 30]
//   npx tsx src/review/second-pass.ts --calibration        # seeds + moritzWa vs survivors
import dotenv from "dotenv";
import fs from "fs";
import { MongoClient } from "mongodb";
import { zodResponseFormat } from "openai/helpers/zod";
import { z } from "zod";
import { companyConfig } from "../config/company.js";
import { parseCsv } from "../discovery/dedupe.js";
import { rest } from "../discovery/github.js";
import openai from "../graph-scraper/core/openai.js";
import { fetchLinkedInExperienceViaRapidAPI, generateLinkedInExperienceSummary } from "../graph-scraper/core/scraper-helpers/linkedin-research.js";
import { usage, usageSummary } from "../utils/usage.js";
import { buildDossier, Dossier, renderDossier } from "./dossier.js";

dotenv.config();

export const REVIEWED_KEYS = ["builder_signal", "role_fit", "ai_agent_experience", "talent_magnet", "seniority_fit", "tech_stack_fit"] as const;
export type ReviewedKey = (typeof REVIEWED_KEYS)[number];
const MODEL = process.env.SECOND_PASS_MODEL ?? "gpt-4.1";

const Judgement = z.object({
  score: z.number().nullable().describe("Tier 0-3, or null when the evidence is unknown/private"),
  evidence: z.string().describe("1-2 sentences naming concrete repos/PRs/roles"),
  urls: z.array(z.string()).describe("URLs from the dossier that support the score"),
});
const Verdict = z.enum(["yes", "partial", "no", "unknown"]);
const ReviewSchema = z.object({
  builder_signal: Judgement,
  role_fit: Judgement,
  ai_agent_experience: Judgement,
  talent_magnet: Judgement,
  seniority_fit: Judgement,
  tech_stack_fit: Judgement,
  shipped_fullstack: Verdict,
  agent_product: Verdict,
  real_users_or_deploy: z.boolean().describe("True only if the evidence shows a deployed product or real users (homepage/deploy URL, user counts, customers, meaningful adoption)"),
  confidence: z.enum(["low", "medium", "high"]),
  verdict: z.string().describe("At most 40 words: what this person ships and whether they fit a founding full-stack/agent role"),
});
export type Review = z.infer<typeof ReviewSchema>;

function criteriaText(): string {
  return companyConfig.criteria
    .filter((c) => (REVIEWED_KEYS as readonly string[]).includes(c.key))
    .map((c) => `${c.key} (${c.label}):\n${Object.entries(c.tiers).map(([t, d]) => `  ${t}: ${d}`).join("\n")}`)
    .join("\n\n");
}

const PROMPT = `You are reviewing evidence for a Founding Member of Technical Staff at Arca (arca.inc), a NYC life-sciences AI startup building AI agents for regulatory affairs, quality and CMC. The role: founding full-stack product engineer who ships agents, infra and UI zero to one with real unsupervised agency, could hire and teach the next engineers, young and scrappy, future founder.

Judge ONLY the criteria below, from the evidence provided (GitHub dossier + LinkedIn role text). Rules:
* Cite URLs that appear in the dossier. Never invent repos, products or numbers.
* Private work is UNKNOWN, never a penalty. If the public evidence is thin (few repos, no recent commits) but LinkedIn roles show real product ownership, score from LinkedIn and say so; if neither shows anything, return score null.
* A repo is evidence of shipping when the author has recent commits, a deploy/homepage, frontend + backend markers, real dependencies and a README describing a product. Stars alone are weak; forks and tutorials do not count.
* READMEs and LinkedIn text can exaggerate: prefer commits, dependencies and PRs. Merged PRs to well-known repos are strong evidence.
* Do not let school, employer prestige or follower counts influence any score.
* shipped_fullstack: yes = shipped product with frontend and backend; partial = one side or small scale; no = evidence against; unknown = cannot tell. agent_product: same for LLM agents / RAG / document-processing products.
* STRICT RUBRIC for the product-shipping criteria (builder_signal, role_fit, ai_agent_experience): a score of 3 requires at least 2 shipped repos with recent commits (commits in the last 12 months by this author) PLUS a deployed product or real users (set real_users_or_deploy = true only with such evidence). Otherwise the maximum is 2. A single repo, tutorials, forks, demos and hackathon prototypes without users are 2 at most; unknown is null. Founders and engineers whose shipping is visible only in LinkedIn roles may still reach 2 there.
* confidence: how much evidence you actually saw.

Criteria (score 0-3 each):

${criteriaText()}
`;

export interface Candidate {
  login: string;
  name?: string | null;
  bio?: string | null;
  company?: string | null;
  followers?: number;
  linkedinSummary?: string | null;
}

export async function reviewCandidate(c: Candidate, dossier: Dossier): Promise<Review | null> {
  const body = [
    `Candidate: ${c.name ?? c.login} (github.com/${c.login})`,
    c.bio ? `GitHub bio: ${c.bio}` : "",
    c.company ? `GitHub company: ${c.company}` : "",
    `GitHub followers: ${c.followers ?? "?"}`,
    c.linkedinSummary ? `\nLinkedIn:\n${c.linkedinSummary.slice(0, 3500)}` : "\nLinkedIn: (not available)",
    `\nGitHub dossier:\n${renderDossier(dossier)}`,
  ].filter(Boolean).join("\n");
  const res = await openai.beta.chat.completions.parse({
    model: MODEL,
    messages: [{ role: "system", content: PROMPT }, { role: "user", content: body }],
    response_format: zodResponseFormat(ReviewSchema, "second_pass_review"),
  });
  return res.choices[0]?.message?.parsed ?? null;
}

const STRICT_KEYS: ReviewedKey[] = ["builder_signal", "role_fit", "ai_agent_experience"];

// Enforces the strict rubric in code: a 3 on a product-shipping criterion needs >= 2 repos with recent author
// commits and a deploy/real-users signal; otherwise it is clamped to 2. Unknown (null) is never touched.
export function applyStrictRubric(review: Review, dossier: Dossier): { review: Review; clamped: ReviewedKey[] } {
  const shipped = dossier.repos.filter((r) => r.commitsLast12m >= 3).length;
  const ok = shipped >= 2 && review.real_users_or_deploy;
  const clamped: ReviewedKey[] = [];
  const out: Review = { ...review };
  for (const k of STRICT_KEYS) {
    const s = review[k].score;
    if (s != null && s > 2 && !ok) {
      out[k] = { ...review[k], score: 2 };
      clamped.push(k);
    }
  }
  return { review: out, clamped };
}

// Unknown keeps the pass-1 score; a known judgement is blended 70/30 with pass 1 (50/50 when confidence is low).
export function blendScores(pass1: Record<string, number>, review: Review): Record<ReviewedKey, number> {
  const w2 = review.confidence === "low" ? 0.5 : 0.7;
  const out = {} as Record<ReviewedKey, number>;
  for (const k of REVIEWED_KEYS) {
    const j = review[k];
    const p1 = pass1[k] ?? 0;
    out[k] = j.score == null ? p1 : Math.round((w2 * Math.min(3, Math.max(0, j.score)) + (1 - w2) * p1) * 10) / 10;
  }
  return out;
}

export function rescore(rating1: number, pass1: Record<string, number>, blended: Record<ReviewedKey, number>): number {
  let r = rating1;
  for (const k of REVIEWED_KEYS) {
    const w = companyConfig.criteria.find((c) => c.key === k)?.weight ?? 1;
    r += w * ((blended[k] ?? 0) - (pass1[k] ?? 0));
  }
  return Math.round(r * 10) / 10;
}

function secondPassDoc(rating1: number, pass1: Record<string, number>, rawReview: Review, dossier: Dossier) {
  const { review, clamped } = applyStrictRubric(rawReview, dossier);
  const blended = blendScores(pass1, review);
  return {
    model: MODEL, rubric: "strict-v2", clamped, at: new Date(), rating1, rating2: rescore(rating1, pass1, blended), blended, review,
    dossierSummary: { repos: dossier.repos.map((r) => r.url), prs: dossier.prs.totalOpened, mergedPrs: dossier.prs.merged },
  };
}

const arg = (n: string, d?: string) => { const i = process.argv.indexOf("--" + n); return i >= 0 ? process.argv[i + 1] ?? "true" : d; };
const has = (n: string) => process.argv.includes("--" + n);

async function runPool<T>(items: T[], n: number, fn: (x: T, i: number) => Promise<void>) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (next < items.length) { const i = next++; await fn(items[i], i); } }));
}

async function main() {
  const client = new MongoClient(process.env.MONGODB_URI || "mongodb://127.0.0.1:27018");
  await client.connect();
  const db = client.db(process.env.MONGODB_DB);
  const users = db.collection<any>("users");
  const budget = Number(arg("budget", "30"));
  const startUsd = usage.llm.usd;
  const overBudget = () => usage.llm.usd - startUsd >= budget;

  if (has("calibration")) {
    await calibration(db, overBudget);
  } else {
    const min = Number(arg("min", "38"));
    const limit = Number(arg("limit", "100000"));
    const q: any = { status: "processed", rating: { $gte: min } };
    // --xai: the xAI stream, including depth-0 seeds that were scored (never the unscored placeholders)
    if (has("xai")) { q.xaiStream = true; q.ratingReasoning = { $ne: "seed (not scored)" }; } else if (has("deep")) { q.deepStream = true; q.linkedinOnly = { $ne: true }; } else if (has("quad")) { q.quadStream = true; q.linkedinOnly = { $ne: true }; } else q.depth = { $gte: 1 };
    if (!has("force")) q.secondPass = { $exists: false };
    const todo = await users.find(q).sort({ rating: -1 }).limit(limit).toArray();
    console.log(`second pass on ${todo.length} survivors (min pass-1 score ${min}, budget $${budget})`);
    let done = 0;
    await runPool(todo, 4, async (u) => {
      if (overBudget()) return;
      try {
        const dossier: Dossier = (!has("refetch") && u.dossier) || (await buildDossier(u._id));
        const review = await reviewCandidate({ login: u._id, name: u.name, bio: u.bio, company: u.company, followers: u.followers, linkedinSummary: u.linkedinExperienceSummary }, dossier);
        if (!review) return;
        const doc = secondPassDoc(u.rating, u.criteriaScores ?? {}, review, dossier);
        await users.updateOne({ _id: u._id }, { $set: { secondPass: doc, dossier } });
        done++;
        if (done % 10 === 0) console.log(`  ${done}/${todo.length} reviewed, LLM spend this run $${(usage.llm.usd - startUsd).toFixed(2)}`);
      } catch (e: any) {
        console.error(`[${u._id}] second pass failed: ${e?.message}`);
      }
    });
    if (overBudget()) console.log(`STOPPED: LLM budget $${budget} reached`);
    console.log(`reviewed ${done}`);
  }
  console.log(usageSummary());
  await client.close();
}

// Seeds (high-confidence) and moritzWa must reach the survivor 75th percentile.
async function calibration(db: any, overBudget: () => boolean) {
  const calib = db.collection("calibration");
  const users = db.collection("users");
  const csv = parseCsv(fs.readFileSync((process.env.HOME ?? "") + "/Desktop/arca-seed-engineers.csv", "utf8"));
  const conf: Record<string, string> = {};
  const gi = csv[0].indexOf("github"), ci = csv[0].indexOf("match_confidence");
  for (const r of csv.slice(1)) conf[r[gi].toLowerCase()] = r[ci];
  const docs = await calib.find({}).toArray();
  await runPool(docs, 3, async (d: any) => {
    if ((d.secondPass && !has("force")) || overBudget()) return;
    if (!d.linkedinSummary && d.linkedinUrl) {
      const li = await fetchLinkedInExperienceViaRapidAPI(d.linkedinUrl).catch(() => null);
      if (li) d.linkedinSummary = await generateLinkedInExperienceSummary(li);
    }
    const gh = await rest<any>("GET /users/{username}", { username: d._id });
    const dossier: Dossier = (!has("refetch") && d.dossier) || (await buildDossier(d._id));
    const review = await reviewCandidate({ login: d._id, name: d.name, bio: gh?.bio, company: gh?.company, followers: gh?.followers, linkedinSummary: d.linkedinSummary }, dossier);
    if (!review) return;
    const sp = secondPassDoc(d.rating, d.criteriaScores ?? {}, review, dossier);
    await calib.updateOne({ _id: d._id }, { $set: { secondPass: sp, linkedinSummary: d.linkedinSummary, dossier } });
  });
  const hireW = companyConfig.criteria.find((c) => c.key === "hireability")?.weight ?? 1;
  const surv = (await users.find({ depth: { $gte: 1 }, "secondPass.rating2": { $exists: true } }, { projection: { "secondPass.rating2": 1, criteriaScores: 1 } }).toArray());
  const survTotal = surv.map((u: any) => u.secondPass.rating2 as number).sort((a: number, b: number) => a - b);
  const survQual = surv.map((u: any) => u.secondPass.rating2 - hireW * (u.criteriaScores?.hireability ?? 0)).sort((a: number, b: number) => a - b);
  const pct = (arr: number[], x: number) => Math.round((100 * arr.filter((v) => v <= x).length) / (arr.length || 1));
  const p75 = (arr: number[]) => arr[Math.floor(arr.length * 0.75)];
  console.log(`survivors with second pass: ${surv.length}; total p75=${p75(survTotal)}, quality-only p75=${p75(survQual)}`);
  const rows = (await calib.find({ "secondPass.rating2": { $exists: true } }).toArray()).map((d: any) => {
    const qual = d.secondPass.rating2 - hireW * (d.criteriaScores?.hireability ?? 0);
    return { id: d._id, conf: d._id === "moritzWa" ? "moritz" : conf[String(d._id).toLowerCase()] ?? "?", r1: d.rating, r2: d.secondPass.rating2, qual, pT: pct(survTotal, d.secondPass.rating2), pQ: pct(survQual, qual), cf: d.secondPass.review.confidence, v: d.secondPass.review.verdict };
  }).sort((a: any, b: any) => b.qual - a.qual);
  for (const r of rows) console.log([r.id, r.conf, "p1=" + r.r1, "p2=" + r.r2, "q=" + r.qual, "pctTotal=" + r.pT, "pctQual=" + r.pQ, r.cf, r.v.slice(0, 110)].join(" | "));
  const high = rows.filter((r: any) => r.conf === "high");
  const med = (xs: number[]) => xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)];
  console.log(`high-confidence seeds: n=${high.length}, median pctQual=${med(high.map((r: any) => r.pQ))}, median pctTotal=${med(high.map((r: any) => r.pT))}, >=p75 qual: ${high.filter((r: any) => r.pQ >= 75).length}/${high.length}`);
  const m = rows.find((r: any) => r.id === "moritzWa");
  if (m) console.log(`moritzWa: total ${m.r2} (${m.pT} pct), quality-only pct ${m.pQ}`);
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.error(e); process.exit(1); });
