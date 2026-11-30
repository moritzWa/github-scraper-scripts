import { describe, expect, it } from "vitest";
import { parseLinkedInSnippet, snippetLocationMismatch } from "./linkedin-snippet.js";

describe("parseLinkedInSnippet", () => {
  it("parses the Experience / Education / Location format", () => {
    const s = parseLinkedInSnippet("Software Engineer · I like to write code. · Experience: Modal Labs · Education: University of Pennsylvania · Location: New York · 500+ ...");
    expect(s?.company).toBe("Modal Labs");
    expect(s?.education).toBe("University of Pennsylvania");
    expect(s?.location).toBe("New York");
  });
  it("parses the plain 'City, State, Country. N followers' format", () => {
    const s = parseLinkedInSnippet("Deven Navani. Member of Technical Staff @ Modal. San Francisco, California, United States. 2K followers 500+ connections. See your mutual connections ...");
    expect(s?.location).toBe("San Francisco, California, United States");
  });
});

describe("snippetLocationMismatch", () => {
  it("flags specific places outside NYC/SF only", () => {
    expect(snippetLocationMismatch("Austin, Texas, United States")).toBe(true);
    expect(snippetLocationMismatch("Greater Seattle Area")).toBe(true);
    expect(snippetLocationMismatch("New York")).toBe(false);
    expect(snippetLocationMismatch("San Francisco Bay Area")).toBe(false);
    expect(snippetLocationMismatch("United States")).toBe(false);
    expect(snippetLocationMismatch(undefined)).toBe(false);
  });
});
