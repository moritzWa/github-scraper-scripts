import { describe, expect, it } from "vitest";
import { mobility } from "./mobility.js";

describe("mobility", () => {
  it("is high for stealth or no current role", () => {
    expect(mobility({ company: "Stealth", role: "Founding Eng", hireability: 1 }).level).toBe("high");
    expect(mobility({ company: null, role: null }).level).toBe("high");
  });
  it("is low for a founder of a growing startup", () => {
    expect(mobility({ company: "Acme", role: "CTO", isFounder: true, hireability: 1, insights: { employeeCount: 40, headcountGrowth1y: 80, headcountGrowth6m: 30, foundedYear: 2025 } }).level).toBe("low");
  });
  it("is high for a tiny stagnant founder company and follows hireability otherwise", () => {
    expect(mobility({ company: "Tiny", role: "Founder", isFounder: true, startYear: 2022, hireability: 2, insights: { employeeCount: 3, headcountGrowth1y: 0, headcountGrowth6m: 0, foundedYear: 2022 } }).level).toBe("high");
    expect(mobility({ company: "BigCo", role: "SWE", hireability: 3 }).level).toBe("high");
    expect(mobility({ company: "Rogo", role: "SWE", hireability: 0 }).level).toBe("low");
    expect(mobility({ company: "X", role: "SWE", hireability: 2 }).level).toBe("medium");
  });
});
