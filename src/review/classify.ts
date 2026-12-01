// Decides which review list a scored candidate belongs to, and the final (capped) tier.
export type Tier = "A" | "B" | "C";
export type ListName = "main" | "tier_c" | "revisit_later" | "unlikely_to_leave" | "thin_evidence";

export interface ClassifyInput {
  tierRaw: Tier | null; // tier from score + flags (title guard already applied)
  mobility: "high" | "medium" | "low";
  mobilityNote: string;
  mobilityStructural?: boolean; // low mobility from the company (growing/YC founder), not just a recent start
  monthsAtCompany: number | null;
  floorPasses: boolean;
  floorNote: string;
}

export interface Classified {
  tier: Tier | null;
  list: ListName | null;
  reason: string;
}

export const REVISIT_MONTHS = 12;

// YYYY-MM + 12 months, e.g. 2026-02 -> 2027-02
export function revisitAfter(startDate: string | null | undefined): string {
  const m = String(startDate ?? "").match(/^(\d{4})-(\d{2})$/);
  if (!m) return "";
  return `${Number(m[1]) + 1}-${m[2]}`;
}

export function classify(i: ClassifyInput): Classified {
  if (!i.tierRaw) return { tier: null, list: null, reason: "" };
  if (i.tierRaw === "C") return { tier: "C", list: "tier_c", reason: "" };
  // Just joined (under a year) is a flag, not a list: low mobility caps a person only when it comes from the company
  // itself (growing/YC founder, hot company), never from a recent start date alone.
  const justJoined = i.monthsAtCompany != null && i.monthsAtCompany < REVISIT_MONTHS;
  if (i.mobility === "low" && (!justJoined || i.mobilityStructural)) return { tier: "C", list: "unlikely_to_leave", reason: i.mobilityNote };
  if (!i.floorPasses) return { tier: "C", list: "thin_evidence", reason: i.floorNote };
  return { tier: i.tierRaw, list: "main", reason: "" };
}

export const LIST_LABEL: Record<ListName, string> = {
  main: "main list",
  tier_c: "tier C",
  revisit_later: "revisit later",
  unlikely_to_leave: "unlikely to leave",
  thin_evidence: "thin evidence",
};
