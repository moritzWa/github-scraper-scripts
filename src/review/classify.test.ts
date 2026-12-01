import { describe, expect, it } from "vitest";
import { classify, revisitAfter } from "./classify.js";

const base = { tierRaw: "A" as const, mobility: "high" as const, mobilityNote: "", monthsAtCompany: 24, floorPasses: true, floorNote: "" };

describe("classify", () => {
  it("keeps healthy A/B in the main list", () => {
    expect(classify(base)).toMatchObject({ tier: "A", list: "main" });
    expect(classify({ ...base, tierRaw: "B", mobility: "medium" })).toMatchObject({ tier: "B", list: "main" });
  });
  it("moves low-mobility founders to 'unlikely to leave' capped at C", () => {
    expect(classify({ ...base, mobility: "low", mobilityNote: "founder of a fast-growing startup (headcount +1000% in 1y)" })).toMatchObject({ tier: "C", list: "unlikely_to_leave" });
  });
  it("just-joined people stay in the main list by quality (flag, not a list)", () => {
    expect(classify({ ...base, monthsAtCompany: 8, mobility: "low" })).toMatchObject({ tier: "A", list: "main" });
    expect(classify({ ...base, monthsAtCompany: 8, mobility: "medium" })).toMatchObject({ tier: "A", list: "main" });
    expect(classify({ ...base, monthsAtCompany: 1, mobility: "medium", floorPasses: false, floorNote: "thin" })).toMatchObject({ tier: "C", list: "thin_evidence" });
  });
  it("a founder of a growing//YC company is 'unlikely to leave' even when new", () => {
    expect(classify({ ...base, monthsAtCompany: 2, mobility: "low", mobilityStructural: true, mobilityNote: "founder at a recently funded YC company" })).toMatchObject({ tier: "C", list: "unlikely_to_leave" });
  });
  it("caps thin GitHub evidence at C", () => {
    expect(classify({ ...base, floorPasses: false, floorNote: "thin public GitHub" })).toMatchObject({ tier: "C", list: "thin_evidence" });
  });
  it("leaves tier C alone", () => {
    expect(classify({ ...base, tierRaw: "C", mobility: "low" })).toMatchObject({ tier: "C", list: "tier_c" });
  });
  it("computes the revisit date one year after the start", () => {
    expect(revisitAfter("2026-02")).toBe("2027-02");
    expect(revisitAfter(null)).toBe("");
  });
});
