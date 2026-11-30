import { describe, expect, it } from "vitest";
import { assignTier, evaluateHardFilters, MAX_SCHOOL_BONUS, MASTERS_ONLY_SCHOOL_BONUS, targetSchool, titleGuard } from "./arca-filters.js";
import { regionOf } from "../discovery/geo.js";
import { linkedinSlug, normalizeName, parseCsv } from "../discovery/dedupe.js";
import { createLimiter } from "../utils/limiter.js";
import { computePriority } from "../graph-scraper/core/scraper-helpers/discover-connections.js";

const NOW = new Date("2026-11-30");

function profile(over: any = {}): any {
  return {
    full_name: "A B", headline: "Founding Engineer", about: null, city: "New York", country: "US",
    location: "New York, New York, United States", company: "Acme", company_industry: "",
    experiences: [{ company: "Acme", title: "Founding Engineer", location: "New York, NY", description: "", date_range: "", duration: "",
      start_month: 3, start_year: 2025, end_month: "", end_year: "", is_current: true, job_type: "Full-time" }],
    educations: [{ school: "Cornell University", degree: "Bachelor of Science", field_of_study: "CS", date_range: "", start_year: "2019", end_year: "2023" }],
    ...over,
  };
}

describe("evaluateHardFilters", () => {
  it("passes a strong NYC profile", () => {
    const r = evaluateHardFilters(profile(), NOW);
    expect(r.skipReasons).toEqual([]);
    expect(r.schoolLabel).toBe("Cornell");
    expect(r.yoe).toBe(3);
    expect(r.region).toBe("NYC");
    expect(r.monthsAtCompany).toBe(20);
  });
  it("treats school as a bonus: non-target is kept with a flag, master's-only gets a smaller bonus", () => {
    const weak = profile({ educations: [{ school: "Ohio State", degree: "BS", field_of_study: "", date_range: "", start_year: "2018", end_year: "2022" }] });
    const w = evaluateHardFilters(weak, NOW);
    expect(w.skipReasons).toEqual([]);
    expect(w.schoolBonus).toBe(0);
    expect(w.flags.join()).toMatch(/School: Ohio State \(non-target\)/);
    expect(evaluateHardFilters(profile(), NOW).schoolBonus).toBe(MAX_SCHOOL_BONUS);
    const withMs = profile({ educations: [...weak.educations, { school: "Stanford University", degree: "Master of Science", field_of_study: "", date_range: "", start_year: "2022", end_year: "2023" }] });
    const r = evaluateHardFilters(withMs, NOW);
    expect(r.skipReasons).toEqual([]);
    expect(r.schoolBonus).toBe(MASTERS_ONLY_SCHOOL_BONUS);
    expect(r.flags.join()).toMatch(/master's at Stanford/);
  });
  it("keeps a profile with no school as a flag and estimates years from the first job", () => {
    const r = evaluateHardFilters(profile({ educations: [] }), NOW);
    expect(r.skipReasons).toEqual([]);
    expect(r.flags.join()).toMatch(/School: none on LinkedIn/);
    expect(r.gradYear).toBe(2025);
  });
  it("skips new grads, long tenure shortfall, other cities and interns", () => {
    expect(evaluateHardFilters(profile({ educations: [{ school: "MIT", degree: "BS", field_of_study: "", date_range: "", start_year: "2022", end_year: "2026" }] }), NOW).skipReasons).toContain("student / new grad");
    const recent = profile(); recent.experiences[0].title = "Software Engineer"; recent.experiences[0].start_year = 2026; recent.experiences[0].start_month = 6;
    expect(evaluateHardFilters(recent, NOW).skipReasons.join()).toMatch(/under 11 months/);
    expect(evaluateHardFilters(profile({ location: "Austin, Texas", city: "Austin", experiences: [{ ...profile().experiences[0], location: "Austin, TX" }] }), NOW).skipReasons.join()).toMatch(/location outside/);
    const intern = profile(); intern.experiences[0].title = "Software Engineer Intern";
    expect(evaluateHardFilters(intern, NOW).skipReasons).toContain("internship, not full-time");
  });
  it("ignores high schools and bootcamps when finding the undergrad", () => {
    const p = profile({ educations: [
      { school: "Stuyvesant High School", degree: "", field_of_study: "", date_range: "", start_year: "2015", end_year: "2019" },
      { school: "Brown University", degree: "Bachelor of Arts", field_of_study: "", date_range: "", start_year: "2019", end_year: "2023" },
      { school: "General Assembly", degree: "", field_of_study: "", date_range: "", start_year: "2023", end_year: "2023" },
    ] });
    const r = evaluateHardFilters(p, NOW);
    expect(r.schoolLabel).toBe("Brown");
    expect(r.gradYear).toBe(2023);
    expect(r.skipReasons).toEqual([]);
  });
  it("estimates a missing grad year and prefers the real degree over coursework", () => {
    const p = profile({ educations: [
      { school: "University at Buffalo", degree: "Bachelor of Science", field_of_study: "", date_range: "", start_year: "2018", end_year: "" },
      { school: "University of Pennsylvania", degree: "", field_of_study: "Coursework", date_range: "", start_year: "2022", end_year: "2022" },
    ] });
    const r = evaluateHardFilters(p, NOW);
    expect(r.skipReasons).toEqual([]);
    expect(r.schoolBonus).toBe(0);
    const q = profile(); q.educations[0].end_year = ""; q.educations[0].start_year = "2019";
    const rq = evaluateHardFilters(q, NOW);
    expect(rq.gradYear).toBe(2023);
    expect(rq.flags.join()).toMatch(/estimated/);
  });
  it("treats an open-ended role as current and skips students without a job", () => {
    const p = profile(); p.experiences[0].is_current = false; p.experiences[0].end_year = ""; p.experiences[0].end_month = "";
    expect(evaluateHardFilters(p, NOW).company).toBe("Acme");
    const s = profile({ headline: "CS student @ NYU", experiences: [{ ...profile().experiences[0], is_current: false, end_year: 2024 }] });
    expect(evaluateHardFilters(s, NOW).skipReasons.join()).toMatch(/student/);
  });
  it("only skips 'too senior' on an explicit grad year; an estimated one is a flag", () => {
    const explicit = profile({ educations: [{ school: "Ohio State", degree: "BS", field_of_study: "", date_range: "", start_year: "2013", end_year: "2017" }] });
    expect(evaluateHardFilters(explicit, NOW).skipReasons.join()).toMatch(/too senior \(9 years/);
    const estimated = profile({ educations: [{ school: "CODE University", degree: "BS", field_of_study: "", date_range: "", start_year: "2013", end_year: "" }] });
    const r = evaluateHardFilters(estimated, NOW);
    expect(r.skipReasons.join()).not.toMatch(/too senior/);
    expect(r.gradYearEstimated).toBe(true);
    expect(r.flags.join()).toMatch(/years since undergrad \(grad year estimated\)/);
  });
  it("regression: a Moritz-like profile (estimated grad year, 3 months as Founding Eng at Stealth) is not skipped", () => {
    const p = profile({
      educations: [{ school: "CODE University of Applied Sciences", degree: "", field_of_study: "", date_range: "", start_year: "2013", end_year: "" }],
      experiences: [{ company: "Stealth", title: "Founding Eng", location: "New York, NY", description: "", date_range: "", duration: "", start_month: 9, start_year: 2026, end_month: "", end_year: "", is_current: true, job_type: "" }],
    });
    const r = evaluateHardFilters(p, NOW);
    expect(r.skipReasons).toEqual([]);
    expect(r.flags.join()).toMatch(/founder\/founding role/);
    expect(r.flags.join()).not.toMatch(/title may not be engineering/);
  });
  it("still applies the 11-month rule to non-founders", () => {
    const p = profile(); p.experiences[0].title = "Software Engineer"; p.experiences[0].start_year = 2026; p.experiences[0].start_month = 8;
    expect(evaluateHardFilters(p, NOW).skipReasons.join()).toMatch(/under 11 months/);
  });
  it("exempts founders from tenure and flags January starts", () => {
    const f = profile(); f.experiences[0].title = "Co-founder & CTO"; f.experiences[0].start_year = 2026; f.experiences[0].start_month = 1;
    const r = evaluateHardFilters(f, NOW);
    expect(r.skipReasons).toEqual([]);
    expect(r.flags.join()).toMatch(/January/);
  });
  it("drops non-software roles and missing LinkedIn", () => {
    const m = profile(); m.experiences[0].title = "Mechanical Engineer";
    expect(evaluateHardFilters(m, NOW).skipReasons.join()).toMatch(/not a software role/);
    expect(evaluateHardFilters(null, NOW).skipReasons).toContain("no LinkedIn profile found");
  });
});

describe("titleGuard", () => {
  it("flags non-engineering titles", () => {
    for (const t of ["Operations Solutions Coordinator", "Business Technology Solutions Associate", "AI Engineer (Pre-Sales)", "Scout", "Senior Engineering Manager", "Chief Executive Officer", "IT Specialist"])
      expect(titleGuard(t), t).toMatch(/title guard/);
  });
  it("keeps engineering and technical-founder titles", () => {
    for (const t of ["Founding Eng", "Founding Engineer", "CTO and Co-founder", "Co-Founder & CTO", "Member of Technical Staff", "Software Engineer", "Founder", "Co-Founder @ Epsilab", "Head of Machine Learning"])
      expect(titleGuard(t), t).toBeNull();
  });
  it("lets a CEO through only with engineering evidence", () => {
    expect(titleGuard("Founder and CEO", false)).toMatch(/title guard/);
    expect(titleGuard("Founder and CEO", true)).toBeNull();
  });
  it("caps guarded profiles at tier B", () => {
    expect(assignTier(80, 100, ['title guard: "Scout" is not an engineering title (capped at tier B)'])).toBe("B");
  });
});

describe("helpers", () => {
  it("matches target schools", () => {
    expect(targetSchool("Massachusetts Institute of Technology")).toBe("MIT");
    expect(targetSchool("University of California, Berkeley")).toBe("Berkeley");
    expect(targetSchool("Columbia University")).toBe("Columbia");
    expect(targetSchool("Brown University")).toBe("Brown");
    expect(targetSchool("Ohio State")).toBeNull();
  });
  it("classifies regions", () => {
    expect(regionOf("Brooklyn, NY")).toBe("NYC");
    expect(regionOf("SF Bay Area")).toBe("SF");
    expect(regionOf("Berlin")).toBe("OTHER");
    expect(regionOf("")).toBe("UNKNOWN");
  });
  it("tiers by score fraction and demotes risky flags from A", () => {
    expect(assignTier(70, 100, [])).toBe("A");
    expect(assignTier(70, 100, ["location unknown: check manually"])).toBe("B");
    expect(assignTier(70, 100, ["~9 years since undergrad (grad year estimated): check career history"])).toBe("B");
    expect(assignTier(45, 100, [])).toBe("C");
    expect(assignTier(20, 100, [])).toBeNull();
  });
  it("parses csv, names and linkedin slugs", () => {
    expect(parseCsv('a,b\n1,"x, y"\n')).toEqual([["a", "b"], ["1", "x, y"]]);
    expect(normalizeName("José  O'Neil")).toBe("jose o neil");
    expect(linkedinSlug("https://www.linkedin.com/in/Raghav-Puri-68413713a/")).toBe("raghav-puri-68413713a");
  });
  it("limits concurrency", async () => {
    const run = createLimiter(2);
    let active = 0, max = 0;
    await Promise.all(Array.from({ length: 6 }, () => run(async () => { active++; max = Math.max(max, active); await new Promise((r) => setTimeout(r, 10)); active--; })));
    expect(max).toBe(2);
  });
  it("computes priority with lineage blending", () => {
    expect(computePriority(50, "following", 1)).toBe(40);
    expect(computePriority(50, "following", 2, 100)).toBeCloseTo(((50 * 0.7 + 100 * 0.3) * 0.8) / Math.sqrt(2), 1);
  });
});
