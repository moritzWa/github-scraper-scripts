// Cheap GitHub-profile prefilter + ranking, applied before any paid lookup (LinkedIn, LLM).
import { DedupeIndex } from "./dedupe.js";
import { ProfileLite } from "./github.js";
import { Region, regionOf } from "./geo.js";

// GitHub-only proxy for "young product engineer at a startup" (the hard filters on LinkedIn data run later).
const ENGINEER_BIO = /\b(engineer|developer|founder|co-?founder|cto|swe|software|full[- ]?stack|startup|founding|building|product)\b/i;
const ACADEMIC_BIO = /\b(ph\.?d|professor|postdoc|post-doc|scientist|researcher|research (assistant|fellow|associate)|lecturer|faculty|lab\b|university|institute|hospital)\b/i;
const STUDENT = /\b(student|undergrad(uate)?|intern(ship)?|class of 20(2[5-9])|candidate for|ph\.?d\.? (student|candidate|@)|freshman|sophomore|junior at|senior at)\b/i;
const ORG_LIKE = /\b(inc|labs|team|official|org|bot)\b/i;

export function profileFit(p: ProfileLite): number {
  const text = `${p.bio ?? ""} ${p.company ?? ""}`;
  let s = 0;
  if (ENGINEER_BIO.test(text)) s += 4;
  if (ACADEMIC_BIO.test(text)) s -= 8;
  const y = new Date(p.createdAt).getFullYear();
  if (y >= 2016) s += 2;
  if (y < 2013) s -= 3;
  if (p.company) s += 1;
  return s;
}

export interface PrefilterResult {
  skip: string | null;
  region: Region;
  score: number;
}

// interest: life-science / peer-repo signal from ClickHouse (0 for users found via follow edges).
export function prefilter(p: ProfileLite, interest: number, dedupe: DedupeIndex): PrefilterResult {
  const region = regionOf(p.location);
  const res = (skip: string | null, score = 0): PrefilterResult => ({ skip, region, score });
  if (region === "OTHER") return res("location outside NYC/SF");
  if (region === "UNKNOWN" && interest < 3 && !p.linkedin) return res("no location, no LinkedIn link, weak signal");
  if (!p.name || !p.name.trim().includes(" ")) return res("no real name");
  if (ORG_LIKE.test(p.name)) return res("org-like account");
  if (STUDENT.test(`${p.bio ?? ""} ${p.company ?? ""}`)) return res("student/intern bio");
  if (p.publicRepos < 3) return res("fewer than 3 public repos");
  // Dormant accounts: 75% of the users the 500-profile checkpoint dropped for low activity had <20 contributions/yr.
  if (p.lastPush !== undefined && (!p.lastPush || Date.now() - new Date(p.lastPush).getTime() > 400 * 864e5)) return res("no public push in the last year");
  if (p.followers > 5000) return res("too famous (>5k followers)");
  if (/arca/i.test(p.company ?? "")) return res("current Arca employee");
  const known = dedupe.isKnown({ name: p.name, linkedin: p.linkedin });
  if (known) return res(`already sourced (${known})`);
  // Location dominates (Arca is NYC-first); interest is capped so heavy starrers do not drown out locals.
  const score =
    Math.min(interest, 10) + (region === "NYC" ? 10 : region === "SF" ? 5 : -2) +
    (p.linkedin ? 3 : 0) + (p.twitter ? 0.5 : 0) + (p.isHireable ? 1 : 0) + profileFit(p);
  return res(null, score);
}
