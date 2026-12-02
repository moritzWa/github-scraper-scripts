// Reachability web check: current company funding / size / traction, join date, public figure / investor status.
// Exa company + person snippets, then an LLM that may use ONLY the profile and the snippets. Resumable: output/reach-checks.json.
// Checks the top-N eligible people after the gate (and rechecks the ranking after each round, since a check can turn a
// person into R3 and pull the next one in), every sanity-flagged row in the top 300, and the named test people.
//   npx tsx src/plan/reach-check.ts [--top 150] [--exa-budget 2] [--llm-budget 3] [--rounds 3]
import dotenv from "dotenv";
import fs from "fs";
import { z } from "zod";
import { zodResponseFormat } from "openai/helpers/zod";
import openai from "../graph-scraper/core/openai.js";
import { usage } from "../utils/usage.js";
import { createLimiter } from "../utils/limiter.js";
import type { Ranked } from "./comparable.js";
import { rankEligible, ReachCheck, scoreOne, Scored, Verified } from "./comparable-score.js";

dotenv.config();
const arg = (n: string, d: number) => { const i = process.argv.indexOf("--" + n); return i > 0 ? Number(process.argv[i + 1]) : d; };
const TOP = arg("top", 150), EXA_BUDGET = arg("exa-budget", 2), LLM_BUDGET = arg("llm-budget", 3), ROUNDS = arg("rounds", 3);
const OUT = "output/reach-checks.json";
export const NAMED_IDS = ["artman", "dzhulgakov", "garrytan", "martinshkreli", "kyunghyuncho", "petewarden", "ysuhaas", "typpo", "mxstbr", "anthonykrivonos", "lwwmanning", "cosn", "ishaan-jaff", "maebert", "prabhatsharma", "lingjiekong",
  "tekaratzas", "QasimWani", "manishrjain", "ethanhe42", "skwijeratne", "voshawn", "ehzhang", "isaacbrodsky", "keithwhor", "alan345", "Simsso", "zainhas", "malwilley", "matthew-mcateer", "shihanwan", "danvk", "anthonycorletti", "barisozmen", "moritzWa"];

const N = z.number().nullable();
const Schema = z.object({
  company: z.string().describe("the current company the person works at or runs (as found)"),
  company_status: z.enum(["active", "stealth", "ended", "acquired", "unknown"]),
  raised_total_usd: N.describe("total announced funding of the current company in USD (e.g. 17000000), null if not found"),
  last_round_usd: N, last_round_stage: z.string().nullable().describe("seed, series a, ... or null"), last_round_date: z.string().nullable(),
  valuation_usd: N, employees: N, users: N.describe("users/customers/downloads if stated"), arr_usd: N.describe("annual revenue / ARR in USD only if reported by the company or credible press/analysts (Sacra, TechCrunch, Reuters). IGNORE revenue estimates from data aggregators (Growjo, Prospeo, ZoomInfo, Owler, TipRanks, Latka); use null for those"),
  yc_batch: z.string().nullable().describe("e.g. W23, F25"),
  hot_company: z.boolean().describe("true only for frontier AI labs, unicorns (valuation >= $1B) or startups widely described as among the hottest"),
  joined_current_role: z.string().nullable().describe("YYYY-MM when the person started the current role, from the snippets or the profile"),
  is_own_company_exec: z.boolean().describe("founder, co-founder, CEO, CTO or chief of the company"),
  acquired_earnout: z.boolean().describe("the person's team/company was acquired and the person is still at the acquirer within about 1-2 years"),
  public_figure: z.boolean().describe("a household name or covered in mainstream news: celebrity, controversial public figure, head of a major institution (e.g. YC, a university lab chair), famous investor. NOT merely well known inside the developer community (open-source maintainers, book authors, bloggers)"),
  investor_primary: z.boolean().describe("their main current job is investing (VC partner, angel, fund)"),
  data_error: z.string().describe("empty string, or a real problem with this row: the profile is a different person/namesake, or the tenure/role is impossible. Do NOT use this for missing or unrelated snippets"),
  summary: z.string().describe("one line with the key facts and which URL they come from"),
});

let exaUsd = 0;
async function exa(query: string): Promise<{ text: string; urls: string[] }> {
  if (exaUsd >= EXA_BUDGET) throw new Error("Exa budget reached");
  const res = await fetch("https://api.exa.ai/search", {
    method: "POST", headers: { "x-api-key": process.env.EXA_API_KEY!, "Content-Type": "application/json" },
    body: JSON.stringify({ query, numResults: 5, contents: { text: { maxCharacters: 700 } } }), signal: AbortSignal.timeout(45000),
  });
  if (!res.ok) throw new Error(`Exa ${res.status}`);
  const j: any = await res.json();
  exaUsd += j?.costDollars?.total ?? 0.012;
  const rs = (j.results ?? []) as any[];
  return { text: rs.map((r) => `[${r.url}] ${r.title ?? ""}\n${String(r.text ?? "").replace(/\s+/g, " ").slice(0, 650)}`).join("\n\n"), urls: rs.map((r) => r.url) };
}

async function check(s: Scored, named: boolean): Promise<ReachCheck> {
  const r = s.r, f = r.f, p = f.reach.primary;
  const co = p?.company ?? "";
  const execish = !!p && /\b(founder|ceo|cto|chief|president|owner|head of|vp|director)\b/i.test(p.title);
  const parts: string[] = [];
  const urls: string[] = [];
  if (co && !/^(stealth|self[- ]employed|freelance|independent)/i.test(co)) { const q = await exa(`${co} company funding raised valuation employees users revenue`); parts.push("COMPANY SNIPPETS\n" + q.text); urls.push(...q.urls); }
  if (!co || execish || named || s.sanity.length) { const q = await exa(`${r.name} ${co || f.rolesSummary.split(";")[0]} ${p?.title ?? ""}`); parts.push("PERSON SNIPPETS\n" + q.text); urls.push(...q.urls); }
  const before = usage.llm.usd;
  const profile = [
    `Name: ${r.name}   LinkedIn: ${r.linkedin}`,
    `Open roles on LinkedIn: ${f.reach.currents.map((c) => `${c.title} @ ${c.company} (since ${c.startYear ?? "?"}-${c.startMonth ?? "?"})`).join("; ") || "none"}`,
    `Primary role: ${p ? `${p.title} @ ${p.company}, tenure start ${f.reach.tenureStart}` : "none (between roles)"}`,
    `Career: ${f.rolesSummary}`, `GitHub followers: ${f.reach.followers ?? "?"}`,
    `LinkedIn company headcount: ${f.reach.insights?.employeeCount ?? "?"}, 1y growth ${f.reach.insights?.headcountGrowth1y ?? "?"}%`,
    s.sanity.length ? `Sanity flags to resolve: ${s.sanity.join("; ")}` : "",
    `Profile text: ${(f.reach.profileText ?? "").slice(0, 700)}`,
  ].filter(Boolean).join("\n");
  const res = await openai.beta.chat.completions.parse({
    model: "gpt-4.1",
    messages: [
      { role: "system", content: "You assess whether a candidate could be recruited by a small AI startup. Use ONLY the profile and the web snippets. Never guess: use null when a number is not in them. Make sure snippets are about THIS person/company (same name and role), not a namesake. Amounts in plain USD numbers; use null (never 0) when a figure is not stated. 'hot_company' is true only for frontier AI labs, unicorns or the very hottest startups. If the person has no current company, describe the most recent one only in the summary and leave numbers null." },
      { role: "user", content: `${profile}\n\n${parts.join("\n\n") || "(no snippets: no current company to search)"}` },
    ],
    response_format: zodResponseFormat(Schema, "reach_check"),
  });
  const o = res.choices[0]?.message?.parsed;
  if (!o) throw new Error("no parse");
  return {
    company: o.company, companyStatus: o.company_status, raisedUsd: o.raised_total_usd, lastRoundUsd: o.last_round_usd, lastRoundStage: o.last_round_stage, valuationUsd: o.valuation_usd,
    employees: o.employees, users: o.users, arrUsd: o.arr_usd, ycBatch: o.yc_batch, hot: o.hot_company, joinedRole: o.joined_current_role, acquiredEarnout: o.acquired_earnout,
    publicFigure: o.public_figure, investorPrimary: o.investor_primary, dataError: o.data_error || null, summary: o.summary, urls: [...new Set(urls)], costUsd: usage.llm.usd - before, checkedAt: new Date().toISOString(),
  };
}

async function main() {
  const d = JSON.parse(fs.readFileSync("output/comparable-ranked.json", "utf8"));
  const ranked: Ranked[] = [...d.ranked, d.anchor];
  const ver: Verified = JSON.parse(fs.readFileSync("output/comparable-verified.json", "utf8"));
  const checks: Record<string, ReachCheck> = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, "utf8")) : {};
  const save = () => fs.writeFileSync(OUT, JSON.stringify(checks, null, 1));
  const startLlm = usage.llm.usd;
  const limit = createLimiter(4, 150);
  for (let round = 1; round <= ROUNDS; round++) {
    const scored = ranked.map((r) => scoreOne(r, ver, checks));
    const elig = rankEligible(scored);
    const want = new Map<string, { s: Scored; named: boolean }>();
    elig.slice(0, TOP).forEach((s) => want.set(s.r.id, { s, named: false }));
    elig.slice(0, 300).filter((s) => s.sanity.length).forEach((s) => want.set(s.r.id, { s, named: false }));
    if (round === 1) for (const s of scored) if (NAMED_IDS.includes(s.r.id)) want.set(s.r.id, { s, named: true });
    const todo = [...want.values()].filter((x) => !checks[x.s.r.id]);
    console.log(`round ${round}: eligible ${elig.length}, wanted ${want.size}, to check ${todo.length}`);
    if (!todo.length) break;
    let n = 0, stop = false;
    await Promise.all(todo.map((x) => limit(async () => {
      if (stop) return;
      if (usage.llm.usd - startLlm >= LLM_BUDGET) { stop = true; console.log("LLM budget reached"); return; }
      try { checks[x.s.r.id] = await check(x.s, x.named); } catch (e: any) { console.log("fail", x.s.r.name, e.message); if (/budget/i.test(e.message)) stop = true; return; }
      if (++n % 10 === 0) { save(); console.log(`  ${n}/${todo.length} exa $${exaUsd.toFixed(2)} llm $${(usage.llm.usd - startLlm).toFixed(2)}`); }
    })));
    save();
    if (stop) break;
  }
  save();
  console.log(`done: ${Object.keys(checks).length} checks, exa $${exaUsd.toFixed(2)}, llm $${(usage.llm.usd - startLlm).toFixed(2)}`);
}
if (process.argv[1]?.endsWith("reach-check.ts")) main().catch((e) => { console.error(e); process.exit(1); });
