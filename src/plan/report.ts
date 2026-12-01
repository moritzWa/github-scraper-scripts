// Writes ~/Desktop-ready arca-expansion-plan.md/.csv from coverage.json + plan-ranked.json + plan-feat.json.
//   npx tsx src/plan/report.ts --out output/arca-expansion-plan
import fs from "fs";
import { parseCsv } from "../discovery/dedupe.js";
import { regionOf } from "../discovery/geo.js";

const OUT = process.argv.includes("--out") ? process.argv[process.argv.indexOf("--out") + 1] : "output/arca-expansion-plan";
const cov = JSON.parse(fs.readFileSync("output/coverage.json", "utf8"));
const plan = JSON.parse(fs.readFileSync("output/plan-ranked.json", "utf8"));
const feat: Record<string, any> = JSON.parse(fs.readFileSync("output/plan-feat.json", "utf8"));
const seeds = JSON.parse(fs.readFileSync("output/plan-seeds.json", "utf8"));
const csvCell = (v: unknown) => { const s = String(v ?? ""); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
const pct = (x: number) => (100 * x).toFixed(1) + "%";
const $ = (x: number) => "$" + x.toFixed(2);

// measured unit costs from the streams run on 2026-11-30 .. 2026-12-01
const UNIT = {
  // measured in the deep crawl (868 people scored end to end): Exa $6.08, 104 RapidAPI credits, LLM $1.90 with the gpt-4o-mini prefilter
  exaPerScraped: 0.0070,
  rapidCreditsPerScraped: 0.12,
  llmPerScraped: 0.0022, // mini prefilter on every rated person + gpt-4.1 only above mini score 38
  secondPerReview: 0.0155,
  reviewedShare: 1,
};

const rows: any[] = cov.rows;
const sum = (f: (r: any) => number) => rows.reduce((s, r) => s + f(r), 0);
const lines: string[] = [];
const P = (s = "") => lines.push(s);

P("# Arca graph expansion plan (free stage, Dec 1 2026)");
P();
P("Everything below was computed from Mongo, the GitHub API and ClickHouse only. No LinkedIn lookups, RapidAPI, Exa or LLM ratings were spent.");
P();
P("## 1. How deep did we go, and what is still unscored");
P();
const byStream = (s: string) => rows.filter((r) => r.stream === s);
const tot = (rs: any[], k: string) => rs.reduce((a, r) => a + (r[k] ?? 0), 0);
for (const s of ["startup seeds", "xAI", "Quadrillion"]) {
  const rs = byStream(s);
  const q = rs.reduce((a, r) => a + Object.values<number>(r.queuedUnscored ?? {}).reduce((x, y) => x + y, 0), 0);
  P(`- **${s}**: ${tot(rs, "discovered")} people discovered, ${tot(rs, "passedPrescreen")} passed the free prescreen, ${tot(rs, "scraped")} scraped, ${tot(rs, "rated")} rated, A/B/C = ${tot(rs, "A")}/${tot(rs, "B")}/${tot(rs, "C")}; ${q} are queued and never scored.`);
}
P();
P("**Follower graph, plainly.** Seed *followers* were only crawled for the xAI seeds (up to 1,000 followers each, 18,461 found; 97% dropped by the free prescreen because they are outside NYC/SF or dormant, 339 scraped, 55 rated, 18 A/B), for 2,177 followers of the original startup seeds (93 survived the prescreen) and 31 for Quadrillion. Followers of people we rated well (depth 1) were never crawled in the xAI or startup streams: only their *following* lists, and those only until the run budget ended. Depth 2 exists for the startup seeds (8,311 discovered, 2,658 scraped, 90 rated) and for Quadrillion (3 levels, then stopped by the parent-rating gate); xAI depth 2 is almost entirely unscored (4,263 discovered, 19 scraped).");
P();
P("| stream | depth | edge type | discovered | prescreen dropped | passed prescreen | scraped | GitHub prefilter dropped | hard-filter dropped | rated | A | B | C |");
P("|---|---|---|---|---|---|---|---|---|---|---|---|---|");
for (const r of rows) P(`| ${r.stream} | ${r.depth} | ${r.edge} | ${r.discovered} | ${r.prescreenDropped} | ${r.passedPrescreen} | ${r.scraped} | ${r.ghPrefilterDropped} | ${r.hardFilterDropped} | ${r.rated} | ${r.A} | ${r.B} | ${r.C} |`);
P();
P("*The life-science pilot (about 200 people) shares its cells with 'startup seeds / depth 1 / bio search + ClickHouse peers': later seed-peer runs overwrote its discovery tag, so it cannot be separated any more. Depth 4 does not exist. Tiers are after the mobility and evidence caps.*");
P();
P("### Why people were never expanded (rated, connections not crawled) and what waits in the queue");
P();
const agg = (key: "notExpanded" | "queuedUnscored") => { const m: Record<string, number> = {}; for (const r of rows) for (const [k, v] of Object.entries<number>(r[key] ?? {})) m[k] = (m[k] ?? 0) + v; return Object.entries(m).sort((a, b) => b[1] - a[1]); };
for (const [k, v] of agg("notExpanded")) P(`- ${v} rated people not expanded: ${k}`);
for (const [k, v] of agg("queuedUnscored")) P(`- ${v} people queued and unscored: ${k}`);
P();

P("## 2. Deeper expansion: design and what the free stage built");
P();
P(`**(a) Seeds from our own output.** ${seeds.length} depth-0 seeds: every tier A/B person in the arca-final main list with a GitHub handle, plus Moritz's good-rated people (Jason Hedman, Anish Susarla, Athan Zhang, Khushal Mandavia, Ken Gu, Cole French, Qasim Wani). Their following lists (up to 400 each) and followers (up to 500 each) were pulled: ${plan.counts.hubs.followingOver1000} seeds followed over 1,000 accounts and ${plan.counts.hubs.followersOver10k} had over 10k followers, so the hub cap (skip those as edge sources) was not binding on this seed set.`);
P();
P("**(b) Edge quality.** Candidates are scored with: number of distinct seeds pointing at them (log), reciprocal follow with a seed (+25% on the score), edge type, the best seed rating, and distance. People pointed at by 2+ seeds are the strongest.");
P();
P(`**(c) Clean peers.** ClickHouse peers now come only from repos where a seed has 20+ commit/PR events or the repo has 10+ stars, minus job-list and curated-list repos (new-grad, internships, awesome-*, leetcode, roadmaps, cheatsheets...): ${plan.peerRepos} repos kept, ${plan.peerDropped} dropped.`);
P();
P("**(d) Ranker.** A dependency-free logistic regression trained on every scraped user whose outcome is known (label = tier A/B before caps) with free GitHub features only: followers, following, original repos, account age, bio keywords, region, push recency, stars and forks of the 20 most recent original repos, language mix, orgs, source type, depth, number of parent seeds and the best parent rating.");
const h = plan.evalHold;
P();
P(`Held-out slice (25% of ${plan.counts.labeled} labeled users, ${h.n} people, ${h.pos} positives, base rate ${pct(h.base)}): AUC ${h.auc.toFixed(3)}; top 5% precision ${pct(h.top5.precision)} (lift ${h.top5.lift.toFixed(1)}x), top 10% ${pct(h.top10.precision)} (${h.top10.lift.toFixed(1)}x), top 20% ${pct(h.top20.precision)} (${h.top20.lift.toFixed(1)}x), top 30% ${pct(h.top30.precision)} (${h.top30.lift.toFixed(1)}x).`);
P();
P("Largest weights: " + plan.weights.map((w: [string, number]) => `${w[0]} ${w[1] >= 0 ? "+" : ""}${w[1].toFixed(2)}`).join(", ") + ".");
P();
P(`**(e) Ranked queue.** ${plan.allRanked} people passed the free prescreen (region NYC/SF/unknown-with-signal, real name, active in the last year, not already in our sheets): ${plan.counts.queue} were already queued in Mongo and ${plan.counts.fresh} are new from the output seeds. Prescreen drops: ${Object.entries(plan.dropReasons).sort((a: any, b: any) => b[1] - a[1]).slice(0, 8).map(([k, v]) => k + " " + v).join("; ")}. The full ranked list is arca-expansion-plan.csv; the top 300 are below.`);
P();

P("## 3. Cost to score the ranked queue end to end");
P();
P("Unit costs measured in the deep crawl (868 people scored end to end): Exa about $0.0070 per scored person (a name search finds the LinkedIn URL and work history in one call), RapidAPI 0.12 credits per person (only profiles Exa cannot read), LLM about $0.0022 per scored person (gpt-4o-mini prefilter on everyone rated, gpt-4.1 only when the cheap pass scores 38+), plus $0.0155 per second-pass repo review for expected A/B people.");
P();
const exp = plan.expectedAB;
const nAll = plan.allRanked;
const costFor = (n: number, _rated: number) => {
  const exa = n * UNIT.exaPerScraped, rapid = n * UNIT.rapidCreditsPerScraped, rapidUsd = rapid * 0.012;
  const ab = plan.ranked.slice(0, n).reduce((s: number, x: any) => s + x.pCal, 0);
  const llm = n * UNIT.llmPerScraped + ab * UNIT.secondPerReview;
  return { exa, rapid, rapidUsd, llm, total: exa + rapidUsd + llm, R: ab };
};
const expAt = (n: number) => plan.ranked.slice(0, n).reduce((s: number, r: any) => s + r.pCal, 0);
P("| people scored | Exa | RapidAPI credits ($) | LLM (prefilter + pass 1 + second pass for A/B) | total | expected A/B | expected new A/B (tier A/B before caps) |");
P("|---|---|---|---|---|---|---|");
for (const n of [300, 500, 1000, 1500]) { const c = costFor(Math.min(n, nAll), 0.13); P(`| top ${n} | ${$(c.exa)} | ${Math.round(c.rapid)} (${$(c.rapidUsd)}) | ${$(c.llm)} | ${$(c.total)} | ${Math.round(c.R)} | ${expAt(n).toFixed(0)} (range ${(expAt(n) * 0.6).toFixed(0)}-${(expAt(n) * 1.4).toFixed(0)}) |`); }
P();
const c15 = costFor(Math.min(1500, nAll), 0.13);
const arca = parseCsv(fs.readFileSync((process.env.HOME ?? "") + "/Desktop/arca-final.csv", "utf8"));
const ah = arca[0], ab = arca.slice(1);
const rawAB = ab.filter((r) => ["A", "B"].includes(r[ah.indexOf("tier_before_caps")])).length;
const mainAB = ab.filter((r) => r[ah.indexOf("list")] === "main" && ["A", "B"].includes(r[ah.indexOf("tier")])).length;
P(`Expected A/B counts are tier A/B *before* the mobility and evidence caps; in arca-final ${mainAB} of ${rawAB} such people (${pct(mainAB / Math.max(1, rawAB))}) end up in the main list. New people are also deduped against arca-final, arca-xai, arca-quadrillion and arca-eng-candidates. Precision comes from the held-out calibration (precision by score band), not from the training fit; it assumes the queue behaves like the people scored so far, which is the main uncertainty (the highest-ranked new candidates have never been looked at by a human).`);
P();
const ask = { llm: Math.ceil(c15.llm * 1.2), exa: Math.ceil(c15.exa * 1.25), rapid: Math.ceil(c15.rapid * 1.5) };
P("### The ask (top 1,500)");
P();
P(`- **LLM ${$(ask.llm)}** (estimate ${$(c15.llm)} + 20% margin; the \$2 left under the old cap is used up after the deep crawl). Note: my earlier LLM tallies priced gpt-4o-mini like gpt-4o (about 16x too high; fixed Dec 1), so true spend on the \$30 cap is several dollars lower than reported: check before treating this as new money.`);
P(`- **Exa ${$(ask.exa)}** (estimate ${$(c15.exa)} + 25%): about \$5 is left of the balance Moritz confirmed (\$11 minus \$6.08 spent in this crawl), so roughly ${$(Math.max(0, ask.exa - 5))} would need a top-up (within his \$30 headroom).`);
P(`- **RapidAPI ${ask.rapid} credits, about ${$(ask.rapid * 0.012)}** (estimate ${Math.round(c15.rapid)} credits + 50%): the \$37 is used up, so this is a new approval.`);
P(`- **New money to approve for the top 1,500: about ${$(ask.llm + Math.max(0, ask.exa - 5) + ask.rapid * 0.012)}** (LLM ${$(ask.llm)} + Exa top-up ${$(Math.max(0, ask.exa - 5))} + RapidAPI ${$(ask.rapid * 0.012)}).`);
P(`- Cheaper option: top 500 for about ${$(costFor(500, 0.13).total)} total (${$(costFor(500, 0.13).llm)} LLM), expected ~${expAt(500).toFixed(0)} new A/B before caps.`);
P();
P("## 4. Top 300 predicted people (rank, probability, path)");
P();
const top = plan.ranked.slice(0, 300);
top.forEach((r: any, i: number) => {
  const f = feat[r.login.toLowerCase()];
  P(`${i + 1}. [${f?.name ?? r.login}](https://github.com/${r.login}) ${f?.location ? "(" + f.location + ")" : ""} p=${r.p.toFixed(2)}, expected A/B ${pct(r.pCal)}; ${r.source}; depth ${r.depth}, ${r.nParents} seed parent(s)${r.reciprocal ? ", mutual follow" : ""}; path: ${r.path}. ${(f?.bio ?? "").replace(/\s+/g, " ").slice(0, 110)}`);
});
P();
if (fs.existsSync("output/deep-status.txt")) { P("## 5. Deep crawl actually run (levels 1-3, quality-gated)"); P(); P("```text"); P(fs.readFileSync("output/deep-status.txt", "utf8").trim()); P("```"); }
fs.writeFileSync(OUT + ".md", lines.join("\n") + "\n");

const header = ["rank", "github_url", "name", "location", "region", "followers", "company", "bio", "predicted_p", "expected_ab_probability", "source", "edge_type", "depth", "seed_parents", "mutual_follow", "stream", "path"];
const csv = [header.join(",")].concat(plan.ranked.map((r: any, i: number) => { const f = feat[r.login.toLowerCase()]; return [i + 1, "https://github.com/" + r.login, f?.name ?? "", f?.location ?? "", regionOf(f?.location), f?.followers ?? "", f?.company ?? "", (f?.bio ?? "").replace(/\s+/g, " ").slice(0, 160), r.p.toFixed(4), r.pCal.toFixed(4), r.source, r.edgeName, r.depth, r.nParents, r.reciprocal ? "yes" : "", r.stream, r.path].map(csvCell).join(","); }));
fs.writeFileSync(OUT + ".csv", csv.join("\n") + "\n");
console.log("written", OUT, "ranked rows", plan.ranked.length);
console.log("top1500 est", JSON.stringify(c15), "ask", JSON.stringify(ask), "expAB", expAt(300).toFixed(1), expAt(500).toFixed(1), expAt(1500).toFixed(1));
