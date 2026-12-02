// Final score + reachability for the "comparable to Moritz" ranking. Shared by the web check (which picks who to check)
// and the exporter. Order: gate (R3 out) -> score (30 eng / 15 tier-1 / 35 founder / 10 life-science) -> R1 above R2 on ties.
import { WEIGHTS } from "./comparable-features.js";
import { classifyReach, ReachResult, WebFacts } from "./reachability.js";
import { isNonTechHealthRole } from "../review/signals.js";
import type { Ranked } from "./comparable.js";

export interface ReachCheck extends WebFacts { company?: string; urls?: string[]; costUsd?: number; joinedRole?: string | null; checkedAt?: string }
export type Verified = Record<string, any>;

export interface Scored {
  r: Ranked;
  total: number; founder: number; life: number; lifeGrade: string; lifeEv: string;
  reach: ReachResult; reachChecked: boolean; sanity: string[];
  eligible: boolean; excluded: string;
}

// Life-science grade: an LLM-checked grade is capped at weak when the evidence is a business/admin/sales role at a health org.
const REAL_BIO = /(degree|b\.?s\.?c?\b|m\.?s\.?c?\b|ph\.?d|bachelor|master|doctor|publication|paper|genom|bioinformatic|drug|clinical software|medical imaging|histopath|oncology|biotech|pharma)/i;
export function gradeLifeSci(profileGrade: string, llmGrade: string | null, evidence: string): string {
  const g = llmGrade ?? profileGrade;
  if ((g === "strong" || g === "moderate") && isNonTechHealthRole(evidence.split(/[;(]/)[0] ?? "") && !REAL_BIO.test(evidence)) return "weak";
  if ((g === "strong" || g === "moderate") && /\b(business|sales|account|operations|administrat\w*|recruit\w*|marketing|specialist|coordinator)\b/i.test(evidence) && !/(engineer|developer|scientist|software|bioinformatic|degree|ph\.?d|research)/i.test(evidence)) return "weak";
  return g;
}

export function currentOutcomeText(v: any, company: string): string {
  if (!v) return "";
  const norm = (s: string) => String(s ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const c = norm(company);
  return (v.founder_companies ?? [])
    .filter((x: any) => (c && (norm(x.company).includes(c) || c.includes(norm(x.company)))) || /present|now|current/i.test(x.dates ?? ""))
    .map((x: any) => `${x.company}: ${x.outcome}`).join(" | ");
}

export function scoreOne(r: Ranked, ver: Verified, checks: Record<string, ReachCheck>, now: Date = new Date()): Scored {
  const f = r.f, v = ver[r.id], chk = checks[r.id];
  let founder = f.founder.score, lifeGrade: string = f.life.grade, lifeEv = f.life.evidence;
  if (v) {
    const years = Math.min(f.founder.years, 5) / 5 * 40;
    const o = (v.funding_confirmed ? 22 : 0) + (v.accelerator_confirmed ? 14 : 0) + (v.exit_confirmed ? 24 : 0) + (v.traction_confirmed ? 16 : 0);
    founder = years + Math.min(o, 60);
    lifeEv = v.life_sci_evidence ?? lifeEv;
  }
  lifeGrade = gradeLifeSci(f.life.grade, v?.life_sci_grade ?? null, lifeEv);
  const life = lifeGrade === "strong" ? 100 : lifeGrade === "moderate" ? 60 : lifeGrade === "weak" ? 20 : 0;
  const total = f.tech.score * WEIGHTS.tech + f.tier1.score * WEIGHTS.tier1 + founder * WEIGHTS.founder + life * WEIGHTS.life;
  const input = { ...f.reach, priorText: currentOutcomeText(v, f.reach.primary?.company ?? ""), web: chk ?? null };
  const reach = classifyReach(input, now);
  const sanity = [...f.sanity.filter((s) => !(v && /unverified/.test(s)))];
  if (chk?.dataError) sanity.push(`data error: ${chk.dataError}`);
  const excluded = f.excluded;
  return { r, total, founder, life, lifeGrade, lifeEv, reach, reachChecked: !!chk, sanity, eligible: reach.cls !== "R3" && !excluded, excluded };
}

// R1 above R2 only as a tie-breaker: scores are bucketed in 2-point steps, then class, then the exact score.
export const bucket = (s: Scored) => Math.floor(s.total / 2);
export function rankEligible(all: Scored[]): Scored[] {
  return all.filter((s) => s.eligible).sort((a, b) => bucket(b) - bucket(a) || a.reach.cls.localeCompare(b.reach.cls) || b.total - a.total);
}
