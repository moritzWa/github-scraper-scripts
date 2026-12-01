// Builds one scored, classified export row from a stored user document (shared by the Arca and xAI exports).
import { assignTier, titleGuard } from "../config/arca-filters.js";
import { companyConfig } from "../config/company.js";
import { mobility } from "../config/mobility.js";
import { linkedinSlug } from "../discovery/dedupe.js";
import { classify, revisitAfter } from "./classify.js";
import { Connection, connectionsAtCompany, evidenceFloor, lifeSciSignal, mlTag } from "./signals.js";

export const MAX_SCORE = Number(process.env.TIER_MAX ?? companyConfig.maxTierSum);
export const finalScore = (u: any): number => u.secondPass?.rating2 ?? u.rating;

export interface Row {
  u: any;
  hf: any;
  score: number;
  tierRaw: ReturnType<typeof assignTier>;
  tier: "A" | "B" | "C";
  list: string;
  listReason: string;
  mob: ReturnType<typeof mobility>;
  life: ReturnType<typeof lifeSciSignal>;
  ml: ReturnType<typeof mlTag>;
  revisit: string; // earliest sensible date to reach out for someone who just joined a company (extra column, not a list)
  conn: string;
  sharedAtCompany: string; // Moritz's 1st-degree connections at the candidate's current company
  justJoined: boolean;
}

// Returns null when the document has no rating / filter data, or its score is below tier C.
export function buildRow(u: any, opts: { connections?: Map<string, Connection>; exXai?: boolean } = {}): Row | null {
  const hf = u.arcaFilter;
  if (u.rating == null || !hf) return null;
  const sp = u.secondPass?.review;
  const guard = titleGuard(hf.role, !!sp && sp.shipped_fullstack === "yes" && (sp.builder_signal?.score ?? 0) >= 2);
  const flags: string[] = guard ? [...hf.flags, guard] : hf.flags;
  const life = lifeSciSignal(u);
  const score = Math.round((finalScore(u) + life.bonus) * 10) / 10;
  let tierRaw = assignTier(score, MAX_SCORE, flags);
  if (!tierRaw) return null;
  // LinkedIn-only people (no public code at all) are never tier A
  if (u.linkedinOnly && tierRaw === "A") tierRaw = "B";

  const li = u.linkedinExperience;
  const ycText = [hf.company, hf.role, li?.headline, (li?.about ?? "").slice(0, 400), u.bio, u.company, ...(li?.experiences ?? []).slice(0, 2).flatMap((e: any) => [e.company, e.title, (e.description ?? "").slice(0, 300)])].filter(Boolean).join(" | ");
  const mob0 = mobility({
    hireability: u.criteriaScores?.hireability, role: hf.role, company: hf.company, isFounder: hf.isFounder,
    startYear: Number(String(hf.startDate ?? "").slice(0, 4)) || null, insights: u.currentCompanyInsights, ycText, exXai: opts.exXai,
  });
  const justJoined = hf.monthsAtCompany != null && hf.monthsAtCompany < 12;
  const mob = justJoined ? { ...mob0, note: `${mob0.note}; just joined (${hf.monthsAtCompany} month${hf.monthsAtCompany === 1 ? "" : "s"}): early to move, revisit after ${revisitAfter(hf.startDate)}` } : mob0;
  // LinkedIn-only people have no public code at all (capped at B elsewhere); everyone else needs public evidence
  const floor = u.linkedinOnly ? { passes: true, note: "linkedin_only", signals: [] as string[] } : evidenceFloor(u);
  const cls = classify({ tierRaw, mobility: mob.level, mobilityNote: mob.note, mobilityStructural: mob.structural, monthsAtCompany: hf.monthsAtCompany ?? null, floorPasses: floor.passes, floorNote: floor.note });
  const conn = opts.connections?.get(linkedinSlug(u.linkedinUrl) ?? "");
  return {
    u, hf: { ...hf, flags }, score, tierRaw, tier: cls.tier!, list: cls.list!, listReason: cls.reason, mob, life, ml: mlTag(u),
    revisit: justJoined ? revisitAfter(hf.startDate) : "",
    conn: conn ? `1st-degree (connected ${conn.connectedOn})` : "",
    sharedAtCompany: opts.connections ? connectionsAtCompany(opts.connections, hf.company, linkedinSlug(u.linkedinUrl) ?? "").slice(0, 4).join("; ") : "",
    justJoined,
  };
}
