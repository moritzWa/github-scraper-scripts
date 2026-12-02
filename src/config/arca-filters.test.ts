import { describe, expect, it } from "vitest";
import { assignTier, evaluateHardFilters, MAX_SCHOOL_BONUS, MASTERS_ONLY_SCHOOL_BONUS, isNonUniversity, targetSchool, titleGuard } from "./arca-filters.js";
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
    const rr = evaluateHardFilters(recent, NOW);
    expect(rr.skipReasons.join()).not.toMatch(/under 11 months/);
    expect(rr.flags.join()).toMatch(/joined 2026-06, 5 months at current company \(just joined\)/);
    expect(evaluateHardFilters(profile({ location: "Austin, Texas", city: "Austin", experiences: [{ ...profile().experiences[0], location: "Austin, TX" }] }), NOW).skipReasons.join()).toMatch(/location outside/);
    const intern = profile(); intern.experiences[0].title = "Software Engineer Intern";
    expect(evaluateHardFilters(intern, NOW).skipReasons).toContain("internship, not full-time");
  });
  it("never treats a high school or bootcamp as the undergrad, even when it is the only school", () => {
    const only = profile({ educations: [{ school: "Stuyvesant High School", degree: "", field_of_study: "", date_range: "", start_year: "2003", end_year: "2007" }] });
    const r = evaluateHardFilters(only, NOW);
    expect(r.school).toBeNull();
    expect(r.flags.join()).toMatch(/School: none on LinkedIn/);
    const boot = profile({ educations: [{ school: "Hack Reactor", degree: "", field_of_study: "", date_range: "", start_year: "2021", end_year: "2021" }, { school: "Ohio State", degree: "BS", field_of_study: "", date_range: "", start_year: "2018", end_year: "2022" }] });
    expect(evaluateHardFilters(boot, NOW).school).toBe("Ohio State");
  });
  it("skips an estimated grad year more than 10 years back but only flags 7-10", () => {
    const old = profile({ educations: [{ school: "Rutgers University", degree: "BS", field_of_study: "", date_range: "", start_year: "2009", end_year: "" }] });
    expect(evaluateHardFilters(old, NOW).skipReasons.join()).toMatch(/too senior \(~/);
    const mid = profile({ educations: [{ school: "Rutgers University", degree: "BS", field_of_study: "", date_range: "", start_year: "2013", end_year: "" }] });
    const r = evaluateHardFilters(mid, NOW);
    expect(r.skipReasons).toEqual([]);
    expect(r.flags.join()).toMatch(/check career history/);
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
    const jr = evaluateHardFilters(p, NOW);
    expect(jr.skipReasons.join()).not.toMatch(/under 11 months/);
    expect(jr.flags.join()).toMatch(/just joined/);
  });
  it("counts tenure from the start of the stint at the same company (promotions are not new jobs)", () => {
    const exp = (title: string, sm: number, sy: number, em: number | string, ey: number | string, cur: boolean) => ({ company: "Owner.com", title, location: "New York, NY", description: "", date_range: "", duration: "", start_month: sm, start_year: sy, end_month: em, end_year: ey, is_current: cur, job_type: "" });
    const promoted = profile({ experiences: [exp("Senior Software Engineer", 9, 2026, "", "", true), exp("Software Engineer", 2, 2025, 9, 2026, false)] });
    const r = evaluateHardFilters(promoted, NOW);
    expect(r.startDate).toBe("2025-02");
    expect(r.monthsAtCompany).toBe(21);
    expect(r.skipReasons.join()).not.toMatch(/under 11 months/);
  });
  it("treats a zero-length recent role as the current one (promotion artifact) and reports the stint tenure", () => {
    const exp = (title: string, sm: number, sy: number, em: number, ey: number) => ({ company: "Owner.com", title, location: "New York, NY", description: "", date_range: "", duration: "", start_month: sm, start_year: sy, end_month: em, end_year: ey, is_current: false, job_type: "" });
    const p = profile({ experiences: [exp("Senior Software Engineer", 9, 2026, 9, 2026), exp("Software Engineer", 2, 2026, 9, 2026)] });
    const r = evaluateHardFilters(p, NOW);
    expect(r.company).toBe("Owner.com");
    expect(r.startDate).toBe("2026-02");
    expect(r.monthsAtCompany).toBe(9);
    expect(r.skipReasons.join()).not.toMatch(/under 11 months/);
    expect(r.flags.join()).toMatch(/joined 2026-02, 9 months at current company/);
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
    for (const t of ["Operations Solutions Coordinator", "Business Technology Solutions Associate", "AI Engineer (Pre-Sales)", "Scout", "Senior Engineering Manager", "Chief Executive Officer", "IT Specialist", "GMI Cloud Ambassador", "Office of the President", "Chief of Staff", "AI Deployment Strategist", "AI Training Specialist, Software Engineering"])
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

describe("location fallback", () => {
  it("treats a bare country as unknown and falls back to the GitHub location", () => {
    const p = profile({ location: "United States", city: "", experiences: [{ ...profile().experiences[0], location: "United States" }] });
    expect(regionOf("United States")).toBe("UNKNOWN");
    const none = evaluateHardFilters(p, NOW);
    expect(none.skipReasons.join()).not.toMatch(/location outside/);
    expect(none.region).toBe("UNKNOWN");
    const sf = evaluateHardFilters(p, NOW, "SF");
    expect(sf.region).toBe("SF");
    expect(sf.flags.join()).toMatch(/location from GitHub profile/);
    expect(evaluateHardFilters(p, NOW, "Berlin, Germany").skipReasons.join()).toMatch(/location outside/);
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

const exp = (company: string, title: string, over: any = {}) => ({ company, title, location: "New York, NY", description: "", date_range: "", duration: "", start_month: 3, start_year: 2024, end_month: "", end_year: "", is_current: true, job_type: "", ...over });

describe("marketplace contractors in hard filters", () => {
  const thejasExps = [
    exp("Mercor", "AI Training Specialist, Software Engineering", { start_month: 10, start_year: 2026, description: "Expert software engineering demonstrations and evaluation data for training and benchmarking AI agents" }),
    exp("Everroam", "Founder & Software Engineer", { start_month: 8, start_year: 2026 }),
    exp("SOMETHINGS", "AI Software Engineer Intern", { start_month: 5, start_year: 2025, end_month: 8, end_year: 2025, is_current: false }),
  ];
  it("Thejas: contractor role is not the current role, flagged and capped at C; Everroam is primary", () => {
    const r = evaluateHardFilters(profile({ experiences: thejasExps }), NOW);
    expect(r.company).toBe("Everroam");
    expect(r.marketplaceContractor).toBe(true);
    expect(r.flags.join()).toMatch(/marketplace contractor \(not employment\)/);
    expect(r.monthsAtCompany).toBe(3);
    expect(assignTier(80, 100, r.flags)).toBe("C");
  });
  it("a Mercor Software Engineer on payroll is a normal employee (no flag, own tenure clock)", () => {
    const r = evaluateHardFilters(profile({ experiences: [exp("Mercor", "Software Engineer", { job_type: "Full-time", description: "Building the matching platform in TypeScript" })] }), NOW);
    expect(r.marketplaceContractor).toBe(false);
    expect(r.company).toBe("Mercor");
    expect(r.flags.join()).not.toMatch(/contractor/);
    expect(assignTier(80, 100, r.flags)).toBe("A");
  });
  it("contract gig as the only current role: no tenure, no company signals, capped", () => {
    const r = evaluateHardFilters(profile({ experiences: [thejasExps[0], exp("Stripe", "Software Engineer", { start_year: 2022, end_year: 2026, end_month: 9, is_current: false })] }), NOW);
    expect(r.monthsAtCompany).toBeNull();
    expect(r.startDate).toBeNull();
    expect(r.flags.join()).toMatch(/last real role shown: Software Engineer @ Stripe/);
    expect(assignTier(80, 100, r.flags)).toBe("C");
  });
  it("a long real job keeps its tier even with a side contract gig", () => {
    const r = evaluateHardFilters(profile({ experiences: [exp("Outlier", "AI Trainer", { start_year: 2026, start_month: 5 }), exp("Acme", "Software Engineer", { start_year: 2023 })] }), NOW);
    expect(r.company).toBe("Acme");
    expect(r.marketplaceContractor).toBe(true);
    expect(assignTier(80, 100, r.flags)).toBe("A");
  });
});

describe("primary current role", () => {
  it("Dhruv: founding/engineering role beats a board seat", () => {
    const r = evaluateHardFilters(profile({ experiences: [exp("Pepper NYC", "Board Member", { start_year: 2026, start_month: 2 }), exp("Sparx", "Software Engineer", { start_year: 2024 })] }), NOW);
    expect(r.company).toBe("Sparx");
    expect(r.role).toBe("Software Engineer");
  });
});

describe("non-engineering titles", () => {
  it("product managers, ambassadors, devrel, community, scouts are capped at C; engineer titles pass", () => {
    for (const t of ["Senior Product Manager", "Technical Program Manager", "GMI Cloud Ambassador", "Campus Lead", "Developer Relations", "Community Lead", "Scout", "Board Member"])
      expect(titleGuard(t), t).toMatch(/tier C/);
    for (const t of ["Product Engineer", "Developer Relations Engineer", "Engineering Manager, Platform"]) expect(titleGuard(t, true) ?? "", t).not.toMatch(/tier C/);
    for (const t of ["Office of the President", "Chief of Staff", "Business Operations", "Operations Manager"]) expect(titleGuard(t), t).toMatch(/tier B/);
    expect(assignTier(80, 100, [titleGuard("Senior Product Manager")!])).toBe("C");
    expect(assignTier(80, 100, [titleGuard("Office of the President")!])).toBe("B");
  });
});

describe("non-university schools", () => {
  const no = ["Dwight-Englewood School", "Phillips Exeter Academy", "Stuyvesant High School", "Flatiron School", "Y Combinator", "Hack Reactor", "App Academy", "General Assembly", "Lambda School", "Springboard", "Level Up in Tech", "Collegiate School", "Toronto Collegiate Institute", "Lycee Francais de New York", "Horace Mann Preparatory"];
  const yes = ["Stanford Graduate School of Business", "The Wharton School", "NYU Stern School of Business", "Harvard Kennedy School", "Harvard Business School", "Colorado School of Mines", "Rhode Island School of Design", "London School of Economics", "United States Naval Academy", "Cornell University", "Georgia Institute of Technology", "Santa Monica College", "The Juilliard School", "Columbia Business School"];
  it.each(no)("%s is not a university", (s) => expect(isNonUniversity(s)).toBe(true));
  it.each(yes)("%s is a university", (s) => expect(isNonUniversity(s)).toBe(false));
  it("uses degree and dates: high-school diploma and an earlier no-degree entry are skipped; unknown school stays flagged", () => {
    const edu = (school: string, degree: string, s: string, e: string) => ({ school, degree, field_of_study: "", date_range: "", start_year: s, end_year: e });
    const p = profile({ educations: [edu("Santa Monica College", "", "2023", "2024"), edu("The George Washington University", "", "2021", "2023"), edu("Dwight-Englewood School", "High School Diploma", "2018", "2021")] });
    const r = evaluateHardFilters(p, NOW);
    expect(r.school).toBe("The George Washington University");
    const hs = evaluateHardFilters(profile({ educations: [edu("Dwight-Englewood School", "High School Diploma", "2018", "2021")] }), NOW);
    expect(hs.school).toBeNull();
    expect(hs.flags.join()).toMatch(/School: none/);
    const nodeg = evaluateHardFilters(profile({ educations: [edu("Some Town Sixth Form", "", "2015", "2017"), edu("Ohio State", "BS", "2018", "2022")] }), NOW);
    expect(nodeg.school).toBe("Ohio State");
  });
});
