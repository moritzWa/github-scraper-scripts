// LinkedIn search results usually carry a free snippet such as
//   "Experience: Modal · Education: Stanford University · Location: New York · 500+ connections on LinkedIn."
// It gives school / company / location without spending a RapidAPI credit.
import { regionOf } from "../../../discovery/geo.js";

export interface LinkedInSnippet {
  raw: string;
  title?: string;
  education?: string;
  company?: string;
  location?: string;
}

export function parseLinkedInSnippet(snippet?: string | null, title?: string | null): LinkedInSnippet | null {
  const raw = (snippet ?? "").replace(/\s+/g, " ").trim();
  if (!raw && !title) return null;
  const field = (label: string) => {
    const m = raw.match(new RegExp(label + ":\\s*(.+?)(?=\\s+[·|•]\\s+|\\s+\\d+\\+? connections|\\.\\s|$)", "i"));
    return m ? m[1].trim() : undefined;
  };
  // Second Google format: "Name. Title. San Francisco, California, United States. 2K followers 500+ connections."
  const place = raw.match(/\.\s+([^.]{2,60}?,\s[^.]{2,60}?)\.\s+[\d.,]+K?\+?\s+(?:followers|connections)/i)?.[1]?.trim();
  const out: LinkedInSnippet = { raw, title: title ?? undefined, education: field("Education"), company: field("Experience"), location: field("Location") ?? place };
  return out.education || out.company || out.location || raw ? out : null;
}

// True only when the snippet names a specific place that is neither NYC nor SF.
// Country-only or vague text ("United States", "Remote") is not enough to skip anyone.
export function snippetLocationMismatch(location?: string | null): boolean {
  if (!location) return false;
  if (regionOf(location) !== "OTHER") return false;
  const specific = /,|\barea\b|\bmetropolitan\b|\bregion\b|\bbay\b/i.test(location);
  const countryOnly = /^(united states|usa|us|canada|united kingdom|uk|india|germany|france|australia|remote|worldwide)$/i.test(location.trim());
  return specific && !countryOnly;
}
