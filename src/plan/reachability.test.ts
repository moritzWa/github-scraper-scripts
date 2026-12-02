import { describe, expect, it } from "vitest";
import fs from "fs";
import { classifyReach, parseMoney, sanityFlags, ReachInput } from "./reachability.js";
import { gradeLifeSci } from "./comparable-score.js";
import { isNonTechHealthRole } from "../review/signals.js";

const NOW = new Date("2026-12-02");
interface Fx { id: string; name: string; expect: "R3" | "eligible" | "anchor"; input: ReachInput; lifeSci: { profileGrade: string; llmGrade: string; evidence: string } | null }
const fixtures: Fx[] = JSON.parse(fs.readFileSync(new URL("./fixtures/reach-people.json", import.meta.url), "utf8"));
const byName = (n: string) => fixtures.find((f) => f.name.startsWith(n) || f.id === n)!;
const classify = (n: string) => classifyReach(byName(n).input, NOW);
// the ranked list only contains R1/R2 people
const topList = fixtures.filter((f) => f.expect !== "anchor" && classifyReach(f.input, NOW).cls !== "R3").map((f) => f.name);

describe("hireability gate: must classify R3 and be absent from the top list", () => {
  const r3 = ["Tuomas Artman", "Dmytro Dzhulgakov", "Garry Tan", "Martin Shkreli", "Kyunghyun Cho", "Pete Warden", "Suhaas Yerramreddy", "Ian Webster", "Max Stoiber", "Anthony Krivonos", "Will Manning", "Cosmin Nicolaescu", "Ishaan Jaff", "Manu Ebert", "Prabhat Sharma", "Lingjie"];
  it.each(r3)("%s is R3 with a reason and is not in the top list", (n) => {
    const f = byName(n);
    expect(f, "fixture exists").toBeTruthy();
    const r = classify(n);
    expect(r.cls).toBe("R3");
    expect(r.reason.length).toBeGreaterThan(10);
    expect(topList).not.toContain(f.name);
  });
});

describe("hireability gate: must be R1/R2 and eligible", () => {
  const ok = ["Thomas Karatzas", "Qasim Wani", "Manish R Jain", "Ethan He", "Sanjaya Wijeratne", "Shawn Vo", "Edwin Zhang", "Isaac Brodsky", "Keith Horwood", "Alan Szternberg", "Timo Denk", "Zain Hasan", "Malachi Willey", "Matthew McAteer", "ShiHan Wan", "Dan Vanderkam", "Anthony Corletti", "Bar"];
  it.each(ok)("%s is R1 or R2 and eligible", (n) => {
    const f = byName(n);
    expect(f, "fixture exists").toBeTruthy();
    const r = classify(n);
    expect(["R1", "R2"]).toContain(r.cls);
    expect(topList).toContain(f.name);
  });
  it("people between roles, stealth or independent are R1", () => {
    for (const n of ["Qasim Wani", "Ethan He", "Sanjaya Wijeratne", "Shawn Vo", "Dan Vanderkam", "Bar"]) expect(classify(n).cls, n).toBe("R1");
  });
  it("seed-stage founders under $5M (Karatzas class) stay R2", () => {
    expect(classify("Thomas Karatzas").cls).toBe("R2");
  });
});

describe("calibration row: Moritz", () => {
  it("is classified by the same rules as everyone else (early-stage co-founder, no $5M+ raise found) and ranks like a candidate", () => {
    const m = fixtures.find((f) => f.id === "moritzWa")!;
    const r = classifyReach(m.input, NOW);
    expect(m.input.primary?.company).toBe("Arca");
    expect(["R1", "R2"]).toContain(r.cls);
  });
});

describe("gate rules in isolation", () => {
  const base: ReachInput = { name: "X", currents: [], primary: { title: "Software Engineer", company: "Acme" }, tenureStart: "2024-01" };
  it("no current role is R1; an investor, a public figure and a non-engineering role are R3", () => {
    expect(classifyReach({ ...base, primary: null }, NOW).cls).toBe("R1");
    expect(classifyReach({ ...base, primary: { title: "General Partner", company: "Foo Ventures" } }, NOW).cls).toBe("R3");
    expect(classifyReach({ ...base, web: { publicFigure: true } }, NOW).cls).toBe("R3");
    expect(classifyReach({ ...base, primary: { title: "Senior Product Manager", company: "Acme" } }, NOW).cls).toBe("R3");
  });
  it("joining a frontier lab or hot company within 12 months is R3, a normal company is not", () => {
    expect(classifyReach({ ...base, primary: { title: "Software Engineer", company: "OpenAI" }, tenureStart: "2026-06" }, NOW).cls).toBe("R3");
    expect(classifyReach({ ...base, primary: { title: "Software Engineer", company: "Databricks" }, tenureStart: "2026-08" }, NOW).cls).toBe("R3");
    expect(classifyReach({ ...base, primary: { title: "Software Engineer", company: "Acme" }, tenureStart: "2026-08" }, NOW).cls).toBe("R2");
  });
  it("senior at a hot company under the threshold is R3, an MTS title is not 'staff'", () => {
    expect(classifyReach({ ...base, primary: { title: "Senior Software Engineer", company: "Stripe" }, tenureStart: "2025-06" }, NOW).cls).toBe("R3");
    expect(classifyReach({ ...base, primary: { title: "Member of Technical Staff", company: "Modal" }, tenureStart: "2024-01" }, NOW).cls).toBe("R2");
  });
  it("founders: $5M+ raise, 50+ employees, 100k+ users, >$1M ARR or growth is R3; tiny or seed is R2; stalled tiny is R1", () => {
    const f = { ...base, primary: { title: "Co-Founder & CTO", company: "Foo" }, tenureStart: "2025-01" };
    expect(classifyReach({ ...f, web: { raisedUsd: 6e6 } }, NOW).cls).toBe("R3");
    expect(classifyReach({ ...f, web: { employees: 60 } }, NOW).cls).toBe("R3");
    expect(classifyReach({ ...f, web: { users: 150000 } }, NOW).cls).toBe("R3");
    expect(classifyReach({ ...f, web: { arrUsd: 2e6 } }, NOW).cls).toBe("R3");
    expect(classifyReach({ ...f, web: { raisedUsd: 5e5, lastRoundStage: "seed" } }, NOW).cls).toBe("R2");
    expect(classifyReach({ ...f, tenureStart: "2023-01", web: { raisedUsd: 0, employees: 2 } }, NOW).cls).toBe("R1");
    expect(classifyReach({ ...f, web: { raisedUsd: 5e5 }, priorText: "Foo: raised \$30M Series B" }, NOW).cls).toBe("R3");
  });
  it("a founding engineer is not judged as a founder", () => {
    expect(classifyReach({ ...base, primary: { title: "Founding Engineer", company: "Crosby" }, tenureStart: "2025-03", priorText: "raised \$40M" }, NOW).cls).toBe("R2");
  });
});

describe("money parsing", () => {
  it("separates funding, valuation, ARR and users", () => {
    const m = parseMoney("Raised \$82M Series C at \$1.25B valuation; surpassed \$1B ARR, \$17.5B valuation; 300,000+ users in 8 months");
    expect(m.raisedUsd).toBe(82e6);
    expect(m.valuationUsd).toBe(17.5e9);
    expect(m.arrUsd).toBe(1e9);
    expect(m.users).toBe(300000);
    expect(parseMoney("YC Fall 2026, \$500K funding confirmed").raisedUsd).toBe(5e5);
  });
});

describe("data quality", () => {
  it("business/admin/sales roles at a health organization are weak life-science, not strong", () => {
    expect(isNonTechHealthRole("Business Specialist")).toBe(true);
    expect(isNonTechHealthRole("Clinical Software Engineering")).toBe(false);
    expect(isNonTechHealthRole("Staff ML Scientist")).toBe(false);
    const f = byName("Shawn Vo").lifeSci;
    if (f) expect(gradeLifeSci(f.profileGrade, f.llmGrade, f.evidence)).toBe("weak");
    expect(gradeLifeSci("strong", "strong", "Business Specialist at University of Virginia Health System; enterprise health environment")).toBe("weak");
    expect(gradeLifeSci("strong", "strong", "R&D Engineer, Bioinformatics at Totient (biotech)")).toBe("strong");
  });
  it("sanity check flags celebrity-scale followers, implausible tenure and single-claim founder scores", () => {
    expect(sanityFlags({ followers: 16375 }).join()).toMatch(/public figure/);
    expect(sanityFlags({ tenureMonths: 300 }).join()).toMatch(/implausible tenure/);
    expect(sanityFlags({ founderScore: 70, founderOutcomes: 1, verified: false }).join()).toMatch(/single unverified claim/);
    expect(sanityFlags({ founderScore: 70, founderOutcomes: 1, verified: true })).toEqual([]);
    expect(sanityFlags({ headline: "General Partner at X Capital, angel investor" }).join()).toMatch(/investor or public figure/);
  });
});
