import { describe, expect, it } from "vitest";
import { isMarketplaceContract, primaryCurrent, roleKind } from "./roles.js";

const thejas = { company: "Mercor", title: "AI Training Specialist, Software Engineering", job_type: "", description: "Expert software engineering demonstrations and evaluation data for training and benchmarking AI agents", start_year: 2026, start_month: 10, is_current: true };

describe("marketplace contractors", () => {
  it("flags Thejas (Mercor AI Training Specialist, demonstrations and evaluation data) as a contractor, not employment", () => {
    expect(isMarketplaceContract(thejas)).toBe(true);
    expect(roleKind(thejas)).toBe("contractor");
  });
  it("keeps a real Mercor Software Engineer on the payroll as an employee", () => {
    const eng = { company: "Mercor", title: "Software Engineer", job_type: "Full-time", description: "Building the matching platform and recruiting pipeline in TypeScript and Postgres", is_current: true };
    expect(isMarketplaceContract(eng)).toBe(false);
    expect(roleKind(eng)).toBe("engineering");
    expect(roleKind({ company: "Mercor", title: "Member of Technical Staff", is_current: true })).toBe("engineering");
    expect(roleKind({ company: "Mercor", title: "Founding Engineer", is_current: true })).toBe("engineering");
  });
  it("catches other marketplaces, titles and contract types", () => {
    expect(isMarketplaceContract({ company: "Outlier", title: "AI Trainer" })).toBe(true);
    expect(isMarketplaceContract({ company: "Scale AI", title: "Data Annotator" })).toBe(true);
    expect(isMarketplaceContract({ company: "Surge AI", title: "Domain Expert", description: "RLHF data" })).toBe(true);
    expect(isMarketplaceContract({ company: "Handshake AI", title: "Software Engineer", job_type: "Contract", description: "Evaluate AI model responses" })).toBe(true);
    expect(isMarketplaceContract({ company: "Acme", title: "Freelance AI Tutor", job_type: "Freelance" })).toBe(true);
  });
  it("catches AI-training programs and SWE Expert titles", () => {
    expect(isMarketplaceContract({ company: "micro1: AI-Training", title: "Full Stack Engineer" })).toBe(true);
    expect(isMarketplaceContract({ company: "Mercor Intelligence", title: "SWE Expert" })).toBe(true);
    expect(isMarketplaceContract({ company: "Egma AI (Outlier Humans Inc)", title: "Co-Founder, CTO" })).toBe(false);
  });
  it("does not flag normal engineering at Scale AI or Turing employees", () => {
    expect(isMarketplaceContract({ company: "Scale AI", title: "Software Engineer", description: "Built the labeling platform backend" })).toBe(false);
    expect(isMarketplaceContract({ company: "Turing", title: "Senior Software Engineer", job_type: "Full-time" })).toBe(false);
  });
});

describe("role kinds and primary role", () => {
  it("non-engineering and honorary roles", () => {
    for (const t of ["Senior Product Manager", "Technical Program Manager", "Board Member", "GMI Cloud Ambassador", "Campus Lead", "Developer Relations", "Community Lead", "Scout", "Advisor", "Mentor", "Investor"]) expect(["non-engineering", "honorary", "community"], t).toContain(roleKind({ title: t, company: "X" }));
    expect(roleKind({ title: "Developer Advocate", company: "X" })).toBe("community");
    expect(roleKind({ title: "Google Developer Expert, Pytorch", company: "Google Developer Experts" })).toBe("honorary");
    expect(roleKind({ title: "Product Engineer", company: "X" })).toBe("engineering");
    expect(roleKind({ title: "Founding Engineer", company: "X" })).toBe("engineering");
    expect(roleKind({ title: "Co-Founder & CTO", company: "X" })).toBe("engineering");
    expect(roleKind({ title: "Founder", company: "X" })).toBe("founder");
  });
  it("Dhruv Gupta: engineering job beats a board seat; Isayah: founding engineer beats ambassador/biologist", () => {
    const dhruv = [{ company: "Pepper NYC", title: "Board Member", start_year: 2026, start_month: 1 }, { company: "Sparx", title: "Software Engineer", start_year: 2024, start_month: 1 }];
    expect(primaryCurrent(dhruv).primary?.company).toBe("Sparx");
    const isayah = [{ company: "GMI Cloud", title: "GMI Cloud Ambassador", start_year: 2026, start_month: 6 }, { company: "Mapped-Assembly", title: "Founding Engineer", start_year: 2026, start_month: 1 }, { company: "Genspace", title: "Biologist", start_year: 2023, start_month: 1 }];
    expect(primaryCurrent(isayah).primary?.company).toBe("Mapped-Assembly");
  });
  it("a contractor role never becomes the primary when a real role exists, and is the only current role -> none", () => {
    const real = primaryCurrent([thejas, { company: "Everroam", title: "Founder & Software Engineer", start_year: 2026, start_month: 8 }]);
    expect(real.primary?.company).toBe("Everroam");
    expect(real.ignored.map((i) => i.kind)).toEqual(["contractor"]);
    expect(primaryCurrent([thejas]).primary).toBeNull();
  });
});
