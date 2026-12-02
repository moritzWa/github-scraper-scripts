// How gettable is this person? Derived from stored data (no API calls).
import { computeStagnationBonus } from "./company.js";

export type Mobility = "high" | "medium" | "low";
export const MOBILITY_RANK: Record<Mobility, number> = { high: 0, medium: 1, low: 2 };

const STEALTH = /\b(stealth|independent|self[- ]employed|freelance|consultant|sabbatical|building something)\b/i;
// "Y Combinator", "YC W24", "(YC S26)", "YC '26"
const YC_RE = /\b(?:y\s?combinator|yc\s?([swxfp])\s?'?(\d{2})\b|\(yc\)|yc[- ]backed|yc\s?'(\d{2}))/i;

// Returns the YC batch year (e.g. 2026) when the text names a Y Combinator company, 0 when YC is named
// without a batch, null when it is not mentioned.
export function ycBatchYear(text: string): number | null {
  const m = text.match(YC_RE);
  if (!m) return null;
  const yy = m[2] ?? m[3];
  return yy ? 2000 + Number(yy) : 0;
}

export interface MobilityInput {
  hireability?: number; // LLM tier 0-3 (3 = gettable)
  role?: string | null;
  company?: string | null;
  isFounder?: boolean;
  startYear?: number | null;
  insights?: { foundedYear?: number | null; employeeCount?: number | null; headcountGrowth6m?: number | null; headcountGrowth1y?: number | null } | null;
  ycText?: string; // company/role/headline/bio text that may name a YC batch or a funding round
  // xAI alumni: a stealth/just-left founder is not 'unlikely to leave' unless the company has measured growth,
  // a recent YC batch or an announced funded round.
  exXai?: boolean;
  now?: Date;
}

// "raised $4M seed", "announced a $20M Series A", "seed round of $3M"
const FUNDING_RE = /\b(?:raised|closed|announced|secured)\b[^.|]{0,50}\$\s?\d+(?:\.\d+)?\s?(?:k|m|mm|b|million|billion)\b|\b(?:pre-?seed|seed|series [a-d])\b[^.|]{0,40}\$\s?\d+(?:\.\d+)?\s?(?:k|m|mm|b|million|billion)\b|\$\s?\d+(?:\.\d+)?\s?(?:m|mm|million|b|billion)\b[^.|]{0,30}\b(?:pre-?seed|seed|series [a-d]|round)\b/i;

// "backed by Coinbase Ventures, a16z", "funded by Sequoia", "a16z speedrun company"
const BACKED_RE = /\b(?:backed by|funded by|investors?:|portfolio company of)\b[^.|]{0,90}\b(?:ventures?|capital|a16z|andreessen|sequoia|accel|benchmark|greylock|founders fund|y combinator|speedrun|general catalyst|lightspeed|kleiner|khosla|tiger global|coatue|paradigm|multicoin|variant|pantera|alliancedao|techstars)\b/i;

export function announcedFunding(text: string): boolean {
  return FUNDING_RE.test(text) || BACKED_RE.test(text);
}

export interface MobilityResult {
  level: Mobility;
  note: string;
  // true when low mobility comes from the company itself (founder of a growing/YC startup), not from a recent start date
  structural?: boolean;
}

export function mobility(i: MobilityInput): MobilityResult {
  if (!i.company && !i.role) return { level: "high", note: "no current role listed (between roles / stealth?)" };
  if (STEALTH.test(`${i.company ?? ""} ${i.role ?? ""}`)) return { level: "high", note: "stealth / independent" };
  const year = (i.now ?? new Date()).getFullYear();
  // Real founders only: a "founding engineer" at a growing startup is not tied to it like a (co-)founder or CTO
  const founder = !!i.isFounder && /\b(founder|co-?founder|cto|ceo|chief|owner)\b/i.test(i.role ?? "");
  const yc = i.ycText ? ycBatchYear(i.ycText) : null;
  if (founder && yc != null && (yc === 0 || yc >= year - 2)) return { level: "low", structural: true, note: `founder at a recently funded YC company${yc ? ` (batch ${yc})` : ""}` };
  // Founders of VC-funded companies with an announced round are tied to them whatever LinkedIn's headcount says.
  if (founder && i.ycText && announcedFunding(i.ycText)) return { level: "low", structural: true, note: i.exXai ? "ex-xAI founder with an announced funded round" : "founder of a VC-funded company (announced round / institutional backers)" };
  const stagnation = computeStagnationBonus(i.insights, i.startYear ?? null, founder);
  if (stagnation >= 3) return { level: "high", note: "small or stagnant company" };
  const g1 = i.insights?.headcountGrowth1y ?? null;
  const g6 = i.insights?.headcountGrowth6m ?? null;
  // Growth must be measured: a 20-person company with flat headcount (0% / 0%) is not growing.
  const growing = (g1 != null && g1 > 10) || (g6 != null && g6 > 5);
  // xAI alumni: headcount growth of a company with fewer than 15 people is noise (6 -> 10 is +67%)
  const growthCounts = !i.exXai || (i.insights?.employeeCount ?? 0) >= 15;
  if (founder && growing && growthCounts) return { level: "low", structural: true, note: g1 != null && g1 > 100 ? `founder of a fast-growing startup (headcount +${g1}% in 1y)` : "founder of a growing startup" };
  const h = i.hireability;
  if (i.exXai) {
    // The LLM hireability tier punishes every founder; for xAI alumni only measured growth, YC or announced funding counts.
    const stealthish = /stealth|^$/i.test(i.company ?? "") || !i.company;
    if (h != null && h >= 3) return { level: "high", note: "ex-xAI, employee at a stable company" };
    return { level: stealthish ? "high" : "medium", note: stealthish ? "ex-xAI, in stealth / just left" : "ex-xAI founder or employee, no measured growth or announced round" };
  }
  if (h == null) return { level: "medium", note: "no mobility data" };
  if (h <= 1) return { level: "low", note: "hot company, honeymoon or senior founder" };
  if (h >= 3) return { level: "high", note: "employee at a stable company, not a rocket ship" };
  return { level: "medium", note: "founder of a small company or mixed signals" };
}
