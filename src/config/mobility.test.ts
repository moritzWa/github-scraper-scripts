import { describe, expect, it } from "vitest";
import { announcedFunding, mobility, ycBatchYear } from "./mobility.js";

describe("mobility", () => {
  it("is high for stealth or no current role", () => {
    expect(mobility({ company: "Stealth", role: "Founding Eng", hireability: 1 }).level).toBe("high");
    expect(mobility({ company: null, role: null }).level).toBe("high");
  });
  it("is low for a founder of a growing startup", () => {
    expect(mobility({ company: "o1.exchange", role: "Cofounder / CEO", isFounder: true, hireability: 3, ycText: "Cofounder/CEO at o1.exchange | backed by Coinbase Ventures, a16z sr, AllianceDAO", insights: { employeeCount: 4, headcountGrowth1y: 0, foundedYear: 2024 } }).level).toBe("low");
    expect(mobility({ company: "Acme", role: "CTO", isFounder: true, hireability: 1, insights: { employeeCount: 40, headcountGrowth1y: 80, headcountGrowth6m: 30, foundedYear: 2025 } }).level).toBe("low");
  });
  it("is high for a tiny stagnant founder company and follows hireability otherwise", () => {
    expect(mobility({ company: "Tiny", role: "Founder", isFounder: true, startYear: 2022, hireability: 2, insights: { employeeCount: 3, headcountGrowth1y: 0, headcountGrowth6m: 0, foundedYear: 2022 } }).level).toBe("high");
    expect(mobility({ company: "BigCo", role: "SWE", hireability: 3 }).level).toBe("high");
    expect(mobility({ company: "Rogo", role: "SWE", hireability: 0 }).level).toBe("low");
    expect(mobility({ company: "X", role: "SWE", hireability: 2 }).level).toBe("medium");
  });
  it("detects YC batches and treats recent YC founders as low mobility", () => {
    expect(ycBatchYear("Co-founder @ Epsilab (YC S26)")).toBe(2026);
    expect(ycBatchYear("backed by Y Combinator")).toBe(0);
    expect(ycBatchYear("Vespin (YC P26)")).toBe(2026);
    expect(ycBatchYear("Building tools")).toBeNull();
    expect(mobility({ company: "Epsilab", role: "Co-Founder", isFounder: true, hireability: 2, ycText: "Epsilab (YC S26)", now: new Date("2026-11-30") }).level).toBe("low");
    expect(mobility({ company: "OldCo", role: "Co-Founder", isFounder: true, hireability: 3, ycText: "YC W19", now: new Date("2026-11-30") }).note).not.toMatch(/YC/);
  });
  it("does not call a flat-headcount 20-person founder company growing", () => {
    expect(mobility({ company: "Fari", role: "Co-Founder and CTO", isFounder: true, hireability: 2, startYear: 2025, insights: { employeeCount: 20, headcountGrowth1y: 0, headcountGrowth6m: 0, foundedYear: 2025 } }).level).toBe("medium");
  });
  it("does not treat a founding engineer at a growing startup as a tied-down founder", () => {
    expect(mobility({ company: "Rubie", role: "Founding Engineer", isFounder: true, hireability: 2, insights: { employeeCount: 40, headcountGrowth1y: 150, headcountGrowth6m: 40, foundedYear: 2024 } }).level).toBe("medium");
  });
  it("labels explosive growth", () => {
    const m = mobility({ company: "Cardboard", role: "Co-Founder & CTO", isFounder: true, hireability: 0, insights: { employeeCount: 33, headcountGrowth1y: 1000, headcountGrowth6m: 267, foundedYear: 2025 } });
    expect(m.level).toBe("low");
    expect(m.note).toMatch(/\+1000%/);
  });
  it("ignores growth percentages of tiny companies for ex-xAI founders", () => {
    const tiny = { company: "Introspection", role: "Co-Founder", isFounder: true, hireability: 0, exXai: true, insights: { employeeCount: 10, headcountGrowth1y: 67, headcountGrowth6m: 0, foundedYear: 2026 } } as const;
    expect(mobility(tiny).level).toBe("medium");
    expect(mobility({ ...tiny, insights: { ...tiny.insights, employeeCount: 33 } }).level).toBe("low");
    expect(mobility({ ...tiny, exXai: false }).level).toBe("low");
  });
  it("detects announced funding rounds", () => {
    expect(announcedFunding("We raised a $4M seed round led by Founders Fund")).toBe(true);
    expect(announcedFunding("Announced $20M Series A")).toBe(true);
    expect(announcedFunding("Building a stealth startup")).toBe(false);
  });
  it("ex-xAI founders are not low mobility without growth, YC or funding", () => {
    const base = { company: "Introspection", role: "Co-Founder", isFounder: true, hireability: 0, exXai: true } as const;
    expect(mobility({ ...base }).level).toBe("medium");
    expect(mobility({ ...base, company: "Stealth Startup" }).level).toBe("high");
    expect(mobility({ ...base, ycText: "Introspection, raised a $5M seed round" }).level).toBe("low");
    expect(mobility({ ...base, insights: { employeeCount: 20, headcountGrowth1y: 200, headcountGrowth6m: 80, foundedYear: 2026 } }).level).toBe("low");
    expect(mobility({ ...base, ycText: "Introspection (YC S26)", now: new Date("2026-11-30") }).level).toBe("low");
  });
});
