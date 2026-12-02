// Deeper check of the top comparable candidates: Exa web search for founder outcomes and life-science work, then an LLM
// that may use ONLY the profile data and the search snippets. Resumable: output/comparable-verified.json.
//   npx tsx src/plan/comparable-verify.ts [--top 60] [--life 30] [--exa-budget 2.5] [--llm-budget 2]
import dotenv from "dotenv";
import fs from "fs";
import { z } from "zod";
import { zodResponseFormat } from "openai/helpers/zod";
import openai from "../graph-scraper/core/openai.js";
import { usage } from "../utils/usage.js";
import type { Ranked } from "./comparable.js";

dotenv.config();
const arg = (n: string, d: number) => { const i = process.argv.indexOf("--" + n); return i > 0 ? Number(process.argv[i + 1]) : d; };
const TOP = arg("top", 60), LIFE = arg("life", 30), EXA_BUDGET = arg("exa-budget", 2.5), LLM_BUDGET = arg("llm-budget", 2);
const OUT = "output/comparable-verified.json";

const Schema = z.object({
  tier1_verdict: z.string().describe("Which of the listed roles are genuine engineering roles at top-tier employers, with dates; say if brand only"),
  founder_companies: z.array(z.object({ company: z.string(), role: z.string(), dates: z.string(), outcome: z.string().describe("funding / accelerator / acquisition / users / revenue with numbers, or 'none found'"), source: z.string().describe("URL from the snippets or 'LinkedIn'") })),
  funding_confirmed: z.boolean(), accelerator_confirmed: z.boolean(), exit_confirmed: z.boolean(), traction_confirmed: z.boolean(),
  life_sci_grade: z.enum(["strong", "moderate", "weak", "none"]).describe("strong = real employer/role/product/degree in bio-pharma-health-clinical; moderate = substantial project or research work; weak = a short student stint or a hobby repo"),
  life_sci_evidence: z.string(),
  location_note: z.string().describe("Where the person actually is, if the sources disagree"),
  availability_note: z.string(),
  why_comparable: z.string().describe("ONE line on why the person resembles a strong engineer-founder with tier-1 experience. Do not mention graduation year or recency."),
  unverified: z.string().describe("What could not be verified"),
  red_flags: z.string(),
});
type Out = z.infer<typeof Schema> & { exaUrls: string[]; costUsd: number };

let exaUsd = 0;
async function exaSnippets(query: string): Promise<{ text: string; urls: string[] }> {
  if (exaUsd >= EXA_BUDGET) throw new Error(`Exa budget ${EXA_BUDGET} reached`);
  const res = await fetch("https://api.exa.ai/search", {
    method: "POST", headers: { "x-api-key": process.env.EXA_API_KEY!, "Content-Type": "application/json" },
    body: JSON.stringify({ query, numResults: 4, contents: { text: { maxCharacters: 900 } } }), signal: AbortSignal.timeout(45000),
  });
  if (!res.ok) throw new Error(`Exa ${res.status}`);
  const j: any = await res.json();
  exaUsd += j?.costDollars?.total ?? 0.012;
  const rs = (j.results ?? []) as any[];
  return { text: rs.map((r) => `[${r.url}] ${r.title ?? ""}\n${String(r.text ?? "").replace(/\s+/g, " ").slice(0, 800)}`).join("\n\n"), urls: rs.map((r) => r.url) };
}

function dossier(r: Ranked): string {
  const f = r.f;
  return [
    `Name: ${r.name}   LinkedIn: ${r.linkedin}   GitHub: ${r.github}`,
    `Current: ${f.current}   Region: ${f.location}   School: ${f.school}   Grad year: ${f.gradYear ?? "?"} (${f.gradVerified}, informational only)`,
    `Work history: ${f.rolesSummary}`,
    `Tier-1 engineering evidence (automatic): ${f.tier1.lines.join("; ") || "none"}`,
    `Founder roles (automatic): ${f.founder.lines.join("; ") || "none"}; outcomes seen in profile: ${f.founder.outcome.join("; ") || "none"}`,
    `Life-science signal (automatic, ${f.life.grade}): ${f.life.evidence}`,
    `GitHub: ${f.tech.github}`, `Second pass: ${f.tech.secondPass}`,
    `Availability (automatic): ${f.avail.evidence}`,
  ].join("\n");
}

async function verify(r: Ranked, life: boolean): Promise<Out> {
  const f = r.f;
  const company = f.founder.lines[0]?.split(" @ ")[1]?.split(" (")[0] ?? f.current.split(" @ ")[1] ?? "";
  const q1 = await exaSnippets(`${r.name} ${company} founder co-founder funding raised acquired users`);
  const q2 = life ? await exaSnippets(`${r.name} engineer biotech healthcare life sciences ${company}`) : { text: "", urls: [] as string[] };
  const before = usage.llm.usd;
  const res = await openai.beta.chat.completions.parse({
    model: "gpt-4.1",
    messages: [
      { role: "system", content: "You verify a candidate profile against web snippets. Use ONLY the profile data and snippets given. Never guess: if a fact is not in them, say it is unverified. Make sure snippets are about THIS person (same name AND company/role) and ignore namesakes. Quote numbers and URLs when you cite outcomes." },
      { role: "user", content: `${dossier(r)}\n\nWeb snippets:\n${q1.text}\n\n${q2.text}` },
    ],
    response_format: zodResponseFormat(Schema, "verification"),
  });
  const p = res.choices[0]?.message?.parsed;
  if (!p) throw new Error("no parse");
  return { ...p, exaUrls: [...q1.urls, ...q2.urls], costUsd: usage.llm.usd - before };
}

async function main() {
  const d = JSON.parse(fs.readFileSync("output/comparable-ranked.json", "utf8"));
  const ranked: Ranked[] = d.ranked;
  const pool = new Map<string, { r: Ranked; life: boolean }>();
  ranked.slice(0, TOP).forEach((r) => pool.set(r.id, { r, life: r.f.life.grade !== "none" }));
  const lifeCands = ranked.filter((r) => r.f.life.grade === "strong" || r.f.life.grade === "moderate").sort((a, b) => (b.f.life.score - a.f.life.score) || b.f.total - a.f.total).slice(0, LIFE);
  lifeCands.forEach((r) => pool.set(r.id, { r, life: true }));
  pool.set("moritzWa", { r: d.anchor, life: true });
  const done: Record<string, Out> = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, "utf8")) : {};
  const todo = [...pool.values()].filter((x) => !done[x.r.id]);
  console.log("pool", pool.size, "todo", todo.length);
  const start = usage.llm.usd;
  let n = 0;
  for (const x of todo) {
    if (usage.llm.usd - start >= LLM_BUDGET) { console.log("LLM budget reached"); break; }
    try { done[x.r.id] = await verify(x.r, x.life); } catch (e: any) { console.log("fail", x.r.name, e.message); if (/budget/.test(e.message)) break; continue; }
    if (++n % 5 === 0) { fs.writeFileSync(OUT, JSON.stringify(done, null, 1)); console.log(n + "/" + todo.length, "exa $" + exaUsd.toFixed(2), "llm $" + (usage.llm.usd - start).toFixed(2)); }
  }
  fs.writeFileSync(OUT, JSON.stringify(done, null, 1));
  console.log("done", Object.keys(done).length, "exa $" + exaUsd.toFixed(2), "llm $" + (usage.llm.usd - start).toFixed(2));
}
main().catch((e) => { console.error(e); process.exit(1); });
