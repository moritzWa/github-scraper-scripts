// How gettable is this person? Derived from stored data (no API calls).
import { computeStagnationBonus } from "./company.js";

export type Mobility = "high" | "medium" | "low";
export const MOBILITY_RANK: Record<Mobility, number> = { high: 0, medium: 1, low: 2 };

const STEALTH = /\b(stealth|independent|self[- ]employed|freelance|consultant|sabbatical|building something)\b/i;

export interface MobilityInput {
  hireability?: number; // LLM tier 0-3 (3 = gettable)
  role?: string | null;
  company?: string | null;
  isFounder?: boolean;
  startYear?: number | null;
  insights?: { foundedYear?: number | null; employeeCount?: number | null; headcountGrowth6m?: number | null; headcountGrowth1y?: number | null } | null;
}

export function mobility(i: MobilityInput): { level: Mobility; note: string } {
  if (!i.company && !i.role) return { level: "high", note: "no current role listed (between roles / stealth?)" };
  if (STEALTH.test(`${i.company ?? ""} ${i.role ?? ""}`)) return { level: "high", note: "stealth / independent" };
  const stagnation = computeStagnationBonus(i.insights, i.startYear ?? null, !!i.isFounder);
  if (stagnation >= 3) return { level: "high", note: "small or stagnant company" };
  const g1 = i.insights?.headcountGrowth1y ?? null;
  const g6 = i.insights?.headcountGrowth6m ?? null;
  const growing = (g1 != null && g1 > 10) || (g6 != null && g6 > 5) || ((i.insights?.employeeCount ?? 0) > 15 && (g1 ?? 0) >= 0);
  if (i.isFounder && growing) return { level: "low", note: "founder of a growing startup" };
  const h = i.hireability;
  if (h == null) return { level: "medium", note: "no mobility data" };
  if (h <= 1) return { level: "low", note: "hot company, honeymoon or senior founder" };
  if (h >= 3) return { level: "high", note: "employee at a stable company, not a rocket ship" };
  return { level: "medium", note: "founder of a small company or mixed signals" };
}
