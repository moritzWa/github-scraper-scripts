import { describe, expect, it } from "vitest";
import { isSeniorXai, selfDeclaredXai, xaiConnection } from "./classify.js";

describe("selfDeclaredXai", () => {
  it("reads ex and current xAI from a bio", () => {
    expect(selfDeclaredXai("building agent harnesses @coreauto. ex xAI (Grok Build) · co-founded CodeStory", "xAI")).toBe("ex");
    expect(selfDeclaredXai("formerly xAI, now stealth", null)).toBe("ex");
    expect(selfDeclaredXai("Member of Technical Staff at xAI", null)).toBe("current");
    expect(selfDeclaredXai("engineer", "@xai")).toBe("current");
    expect(selfDeclaredXai("xAI (2024-2025), then founder", null)).toBe("ex");
  });
  it("ignores explainable AI and unrelated text", () => {
    expect(selfDeclaredXai("Research on XAI: explainable AI and SHAP", null)).toBeNull();
    expect(selfDeclaredXai("I love Xaiver and grok-ing code", null)).toBeNull();
  });
});

describe("isSeniorXai", () => {
  it("flags staff-plus, founders and long careers", () => {
    expect(isSeniorXai("Senior Staff Software Engineer", 2012)).toBe(true);
    expect(isSeniorXai("Co-Founder", 2018)).toBe(true);
    expect(isSeniorXai("Member of Technical Staff", 2019, new Date("2026-11-30"))).toBe(false);
    expect(isSeniorXai("Member of Technical Staff", 2008, new Date("2026-11-30"))).toBe(true);
    expect(isSeniorXai("Founding Engineer", 2020, new Date("2026-11-30"))).toBe(false);
  });
});

describe("xaiConnection", () => {
  it("prefers own status, then parent edges", () => {
    expect(xaiConnection({ xai: { status: "ex" } })).toBe("ex-xAI");
    expect(xaiConnection({ xai: { status: "current" } })).toBe("current xAI");
    expect(xaiConnection({ xaiParents: ["skcd42"] })).toBe("follows-xai-alum");
    expect(xaiConnection({})).toBe("none");
  });
});
