import { describe, expect, it } from "vitest";
import { exaSnippet, exaToLinkedInProfile, nameAgrees, parseExaResults, xaiStatus, xaiStints } from "./exa.js";

const sample = {
  results: [
    {
      url: "https://linkedin.com/in/roland-gavrilescu",
      title: "Roland Gavrilescu",
      entities: [{ properties: { name: "Roland Gavrilescu", location: "United States", workHistory: [
        { title: "Co-Founder", dates: { from: "2026-01-01", to: null }, company: { name: "Introspection" }, location: null },
        { title: "Member of Technical Staff", dates: { from: "2025-01-01", to: "2025-06-01" }, company: { name: "SpaceX Super Intelligence" }, location: "Palo Alto, California, United States" },
      ], educationHistory: [{ degree: "BE, EECS", institution: { name: "UCL" } }] } }],
    },
    { url: "https://exa.ai/library/person/x", title: "not linkedin", entities: [] },
  ],
};

describe("exa", () => {
  it("parses people results and drops non-LinkedIn urls", () => {
    const p = parseExaResults(sample);
    expect(p).toHaveLength(1);
    expect(p[0].work[1]).toMatchObject({ company: "SpaceX Super Intelligence", from: "2025-01-01", to: "2025-06-01" });
    expect(p[0].education[0].school).toBe("UCL");
  });
  it("detects ex vs current xAI stints under every company name", () => {
    const p = parseExaResults(sample)[0];
    expect(xaiStints(p)).toHaveLength(1);
    expect(xaiStatus(p)).toBe("ex");
    expect(xaiStatus({ ...p, work: [{ title: "MTS", company: "xAI", from: "2025-01-01", to: null, location: null }] })).toBe("current");
    expect(xaiStatus({ ...p, work: [{ title: "SWE", company: "X", from: "2023-01-01", to: null, location: null }] })).toBeNull();
  });
  it("ignores the older x.ai scheduling startup (before xAI existed)", () => {
    const p = parseExaResults(sample)[0];
    expect(xaiStatus({ ...p, work: [{ title: "Data Scientist", company: "X.AI", from: "2016-02-01", to: "2019-08-01", location: null }] })).toBeNull();
  });
  it("requires first and last name to agree", () => {
    expect(nameAgrees("Roland Gavrilescu", "Roland Gavrilescu")).toBe(true);
    expect(nameAgrees("Sandeep Pani", "Sandeep K. Pani")).toBe(true);
    expect(nameAgrees("Peter Shen", "Peter Ray Shen")).toBe(true);
    expect(nameAgrees("Alex Smith", "Alexander Smith")).toBe(true);
    expect(nameAgrees("Roland Smith", "Roland Gavrilescu")).toBe(false);
    expect(nameAgrees("Rolando", "Roland Gavrilescu")).toBe(false);
  });
  it("converts an Exa person to the pipeline's LinkedIn profile shape", () => {
    const li = exaToLinkedInProfile(parseExaResults(sample)[0]);
    expect(li.experiences[0]).toMatchObject({ company: "Introspection", start_year: 2026, is_current: true, end_year: "" });
    expect(li.experiences[1]).toMatchObject({ start_year: 2025, start_month: 1, end_year: 2025, end_month: 6, is_current: false });
    expect(li.educations[0].school).toBe("UCL");
    expect(li.location).toBe("United States");
  });
  it("builds a LinkedIn-style snippet", () => {
    const s = exaSnippet(parseExaResults(sample)[0]);
    expect(s).toMatch(/Experience: Introspection/);
    expect(s).toMatch(/Education: UCL/);
  });
});
