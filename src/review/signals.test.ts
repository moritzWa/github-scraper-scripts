import { describe, expect, it } from "vitest";
import { connectionsAtCompany, evidenceFloor, lifeSciSignal, mlTag } from "./signals.js";

const repo = (name: string, over: any = {}) => ({ name, description: null, stars: 0, commitsLast12m: 0, languages: {}, markers: [], deps: [], readme: "", ...over });

describe("life-science stints", () => {
  it("a visiting-student neuroscience stint is weak, a real bio employer is strong", () => {
    const stint = { linkedinExperience: { experiences: [{ company: "University of Cambridge", title: "Visiting Student, Researcher" }], educations: [{ school: "University of Cambridge", degree: "Visiting student, undergraduate researcher", field_of_study: "Behavioural and Clinical Neuroscience" }] } };
    expect(lifeSciSignal(stint).level).toBe(1);
    const real = { linkedinExperience: { experiences: [{ company: "Recursion Pharmaceuticals", title: "Software Engineer" }], educations: [] } };
    expect(lifeSciSignal(real).level).toBe(3);
  });
});

describe("lifeSciSignal", () => {
  it("counts plain 'health' in employer names", () => {
    expect(lifeSciSignal({ linkedinExperience: { experiences: [{ company: "Teladoc Health", title: "Software Engineer" }], educations: [] } }).level).toBe(3);
  });
  it("lights up for a life-science employer", () => {
    const s = lifeSciSignal({ linkedinExperience: { experiences: [{ company: "Retro Biosciences", title: "Programmer", description: "" }], educations: [] } });
    expect(s.level).toBe(3);
    expect(s.reason).toMatch(/Retro Biosciences/);
    expect(s.bonus).toBe(3);
  });
  it("reads bio, degrees and repos, but ignores 'health check' in READMEs", () => {
    expect(lifeSciSignal({ bio: "building clinical trial software", linkedinExperience: { experiences: [], educations: [] } }).level).toBe(2);
    expect(lifeSciSignal({ linkedinExperience: { experiences: [], educations: [{ school: "MIT", degree: "BS", field_of_study: "Computational Biology" }] } }).level).toBe(3);
    expect(lifeSciSignal({ dossier: { repos: [repo("api", { readme: "GET /health returns a health check" })] }, linkedinExperience: { experiences: [], educations: [] } }).level).toBe(0);
    expect(lifeSciSignal({ dossier: { repos: [repo("fhir-notes", { description: "RAG over FHIR records" })] }, linkedinExperience: { experiences: [], educations: [] } }).level).toBe(2);
  });
  it("is zero with no signal", () => {
    expect(lifeSciSignal({ bio: "full-stack engineer", linkedinExperience: { experiences: [{ company: "Fari", title: "CTO", description: "restaurant software" }], educations: [] } }).level).toBe(0);
  });
});

describe("mlTag", () => {
  it("flags notebook-heavy ML profiles", () => {
    const u = { dossier: { repos: [repo("CS229-Python", { stars: 200, languages: { "Jupyter Notebook": 90, Python: 10 } }), repo("MLFundamentals", { stars: 60, languages: { "Jupyter Notebook": 100 } }), repo("tutorials", { languages: { Swift: 100 }, stars: 140 })] }, linkedinExperience: { headline: "Automation @ Retro", experiences: [] } };
    expect(mlTag(u).tag).toBe("ml_leaning");
  });
  it("flags full-stack web profiles and infra profiles", () => {
    const web = { dossier: { repos: [repo("app", { commitsLast12m: 30, languages: { TypeScript: 90, CSS: 10 }, markers: ["frontend", "backend"], deps: ["next", "react", "prisma"] })] }, linkedinExperience: { headline: "Full Stack Engineer", experiences: [] } };
    expect(mlTag(web).tag).toBe("fullstack");
    const infra = { dossier: { repos: [repo("sched", { commitsLast12m: 30, languages: { Go: 80, Shell: 20 }, markers: ["docker", "ci"] })] }, linkedinExperience: { headline: "Platform engineer, infra", experiences: [] } };
    expect(mlTag(infra).tag).toBe("infra");
  });
  it("does not call a title-only profile ml_leaning", () => {
    expect(mlTag({ linkedinExperience: { headline: "Founding ML Engineer", experiences: [] } }).tag).toBe("mixed");
  });
  it("is mixed without evidence", () => {
    expect(mlTag({}).tag).toBe("mixed");
  });
});

describe("connectionsAtCompany", () => {
  it("lists Moritz's connections at the same company, ignoring tiny names and the person itself", () => {
    const m = new Map<string, any>([
      ["a", { name: "Ann A", company: "Quadrillion", connectedOn: "", position: "" }],
      ["b", { name: "Bob B", company: "Quadrillion Inc.", connectedOn: "", position: "" }],
      ["c", { name: "Cy C", company: "Acme", connectedOn: "", position: "" }],
    ]);
    expect(connectionsAtCompany(m, "Quadrillion").sort()).toEqual(["Ann A", "Bob B"]);
    expect(connectionsAtCompany(m, "Quadrillion", "a")).toEqual(["Bob B"]);
    expect(connectionsAtCompany(m, "AI")).toEqual([]);
  });
});

describe("evidenceFloor", () => {
  it("fails a thin profile (low contributions, 2-star top repo, one active repo)", () => {
    const u = { contributions: { totalSum: 459 }, dossier: { repos: [repo("21-DAYS-PROGRAMMING-CHALLENGE-ACES", { stars: 2 }), repo("portfolio", { commitsLast12m: 8 }), repo("axlyn", { commitsLast12m: 30 })], prs: { merged: 41 } } };
    expect(evidenceFloor(u).passes).toBe(false);
  });
  it("passes on volume, stars, active repos or merged PRs", () => {
    expect(evidenceFloor({ contributions: { totalSum: 7546 }, dossier: { repos: [], prs: { merged: 0 } } }).passes).toBe(true);
    expect(evidenceFloor({ contributions: { totalSum: 100 }, dossier: { repos: [repo("x", { stars: 12 })], prs: { merged: 0 } } }).passes).toBe(true);
    expect(evidenceFloor({ contributions: { totalSum: 100 }, dossier: { repos: [repo("a", { commitsLast12m: 12 }), repo("b", { commitsLast12m: 15 })], prs: { merged: 0 } } }).passes).toBe(true);
    expect(evidenceFloor({ contributions: { totalSum: 600 }, dossier: { repos: [], prs: { merged: 9 } } }).passes).toBe(true);
    // an UNKNOWN builder verdict needs two signals
    const unknown = { secondPass: { review: { builder_signal: { score: null } } }, contributions: { totalSum: 900 }, dossier: { repos: [], prs: { merged: 0 } } };
    expect(evidenceFloor(unknown).passes).toBe(false);
    expect(evidenceFloor({ ...unknown, dossier: { repos: [repo("x", { stars: 15 })], prs: { merged: 0 } } }).passes).toBe(true);
  });
});
