import { describe, expect, it } from "vitest";
import { employerTokens, nameVariants, verifyHandle, verifyViaSite } from "./resolve.js";

const person = (over: any = {}) => ({
  url: "https://linkedin.com/in/roland-gavrilescu", name: "Roland Gavrilescu", location: "United States", education: [],
  work: [{ title: "Co-Founder", company: "Introspection", from: "2026-01-01", to: null, location: null }, { title: "MTS", company: "SpaceX Super Intelligence", from: "2025-01-01", to: "2025-06-01", location: null }],
  ...over,
});
const gh = (over: any = {}) => ({ login: "rolandgvc", name: "Roland Gavrilescu", bio: "introspection.dev", location: "SF", company: null, createdAt: "2017-01-01", followers: 19, twitter: "rolandgvc", websiteUrl: null, linkedin: null, publicRepos: 52, isHireable: false, lastPush: null, ...over });

describe("verifyHandle", () => {
  it("accepts name + employer evidence, a shared LinkedIn link, or xAI in the bio", () => {
    expect(verifyHandle(person(), gh())?.evidence.join()).toMatch(/employer "introspection"/);
    expect(verifyHandle(person(), gh({ name: "R", bio: null, linkedin: "https://www.linkedin.com/in/roland-gavrilescu/" }))?.evidence.join()).toMatch(/links the same LinkedIn/);
    expect(verifyHandle(person(), gh({ bio: "ex xAI" }))?.evidence.join()).toMatch(/xAI/);
  });
  it("never accepts a bare name match or a different person", () => {
    expect(verifyHandle(person(), gh({ bio: "I like cats" }))).toBeNull();
    expect(verifyHandle(person(), gh({ name: "Roland Smith", bio: "introspection.dev" }))).toBeNull();
  });
  it("ignores generic employer words", () => {
    expect(employerTokens(person({ work: [{ title: "x", company: "Georgia Institute of Technology", from: null, to: null, location: null }, { title: "x", company: "Stealth Startup", from: null, to: null, location: null }] }))).toEqual([]);
  });
  it("accepts name + school or differently written employer in the bio, never name alone", () => {
    const p = person({ name: "Jackson Romero", url: "https://linkedin.com/in/null-pointer-exception", work: [{ title: "Quant", company: "The D. E. Shaw Group", from: null, to: null, location: null }], education: [{ school: "Carnegie Mellon University", degree: "BS" }] });
    expect(verifyHandle(p, gh({ login: "jacksontromero", name: "Jackson Romero", bio: "D.E. Shaw | CMU", company: "Carnegie Mellon University" }))?.evidence.join()).toMatch(/employer "deshaw"|school/);
    expect(verifyHandle(p, gh({ login: "x", name: "Jackson Romero", bio: null, company: "Carnegie Mellon University" }))?.evidence.join()).toMatch(/school/);
    expect(verifyHandle(p, gh({ login: "y", name: "Jackson Romero", bio: "I like cats", company: null }))).toBeNull();
    expect(verifyHandle(p, gh({ login: "z", name: "Jackson Smith", bio: "D.E. Shaw | CMU" }))).toBeNull();
  });
  it("handles nicknames in LinkedIn names", () => {
    expect(nameVariants("Yuhuai(Tony) Wu")).toEqual(["Yuhuai Wu", "Tony Wu"]);
    expect(nameVariants("Kezhen (Kevin) Chen")).toEqual(["Kezhen Chen", "Kevin Chen"]);
  });
  it("verifies a handle through the person's own website", () => {
    const site = { url: "https://roland.dev/about", text: "Roland Gavrilescu builds agents, previously at xAI. GitHub: rolandgvc", githubLogins: ["rolandgvc"] };
    expect(verifyViaSite(person(), gh({ bio: null }), { ...site, url: "https://www.getprog.ai/profile/roland" })).toBeNull();
    expect(verifyViaSite(person(), gh({ bio: null }), { ...site, text: "Roland Gavrilescu. GitHub: rolandgvc" })).toBeNull();
    expect(verifyViaSite(person(), gh({ bio: null }), site)?.evidence[0]).toMatch(/personal site/);
    expect(verifyViaSite(person(), gh({ bio: null, name: "Someone Else" }), site)).toBeNull();
    expect(verifyViaSite(person(), gh({ bio: null, name: null, websiteUrl: "roland.dev" }), site)?.evidence[0]).toMatch(/same site/);
    expect(verifyViaSite(person(), gh(), { ...site, githubLogins: ["other"] })).toBeNull();
    expect(verifyViaSite(person(), gh(), { ...site, text: "Nobody here" })).toBeNull();
  });
});
