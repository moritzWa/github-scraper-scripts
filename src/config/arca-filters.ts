// Deterministic hard filters for the Arca Founding MTS search (Shivam's sourcing prompt),
// applied to LinkedIn data BEFORE any LLM call so skipped profiles cost nothing more.
import type { LinkedInProfile } from "../graph-scraper/core/scraper-helpers/linkedin-research.js";
import { regionOf, Region } from "../discovery/geo.js";

export const TARGET_SCHOOL_PATTERNS: Array<[string, RegExp]> = [
  ["Harvard", /harvard/i],
  ["Yale", /\byale\b/i],
  ["Princeton", /princeton/i],
  ["Columbia", /columbia (university|college)|^columbia$|columbia engineering|columbia business/i],
  ["Penn", /university of pennsylvania|\bupenn\b|^penn$|wharton/i],
  ["Cornell", /cornell/i],
  ["Brown", /brown university|^brown$/i],
  ["Dartmouth", /dartmouth/i],
  ["Stanford", /stanford/i],
  ["MIT", /massachusetts institute of technology|\bmit\b/i],
  ["Berkeley", /berkeley|uc berkeley|university of california,? berkeley/i],
  ["CMU", /carnegie mellon|\bcmu\b/i],
];

export function targetSchool(name?: string | null): string | null {
  if (!name) return null;
  for (const [label, re] of TARGET_SCHOOL_PATTERNS) if (re.test(name)) return label;
  return null;
}

const GRAD_DEGREE = /\b(master|m\.?s\.?c?\b|m\.?eng|mba|ph\.?d|doctor|m\.?a\.?\b|mph|msc|ms\b)/i;
const UNDERGRAD_DEGREE = /\b(bachelor|b\.?s\.?c?\b|b\.?a\.?\b|a\.?b\.?\b|s\.?b\.?\b|b\.?eng|bsc|undergrad)/i;
const NON_SOFTWARE = /\b(mechanical|structural|civil|energy|chemical|electrical|hardware|manufacturing|process engineer|field engineer|sales engineer|solutions engineer|support engineer|quality engineer)\b/i;
const SOFTWARE_TITLE = /\b(software|full[- ]?stack|front[- ]?end|back[- ]?end|swe|developer|member of technical staff|mts|founding engineer|founder|co-?founder|cto|engineer|ai engineer|ml engineer|machine learning|data engineer|technical)\b/i;
const FOUNDER_TITLE = /\b(founder|co-?founder|cto|ceo|chief)\b/i;
const STUDENT_HEADLINE = /\b(student|undergrad|candidate|intern)\b/i;

export interface HardFilterResult {
  skipReasons: string[]; // non-empty: drop the profile
  flags: string[]; // keep, but show to the reviewer
  school: string | null; // undergrad school (as on LinkedIn)
  schoolLabel: string | null;
  gradYear: number | null;
  yoe: number | null;
  region: Region;
  role: string | null;
  company: string | null;
  startDate: string | null; // YYYY-MM
  monthsAtCompany: number | null;
  isFounder: boolean;
}

export function evaluateHardFilters(
  li: LinkedInProfile | null | undefined,
  now: Date = new Date()
): HardFilterResult {
  const res: HardFilterResult = {
    skipReasons: [], flags: [], school: null, schoolLabel: null, gradYear: null, yoe: null,
    region: "UNKNOWN", role: null, company: null, startDate: null, monthsAtCompany: null, isFounder: false,
  };
  if (!li) { res.skipReasons.push("no LinkedIn profile found"); return res; }

  const year = now.getFullYear();
  const edus = li.educations ?? [];
  const exps = li.experiences ?? [];
  if (!edus.length || !exps.length) res.skipReasons.push("thin LinkedIn profile (no education or experience)");

  // --- education
  const endYear = (e: { end_year: string }) => Number(e.end_year) || null;
  const undergrads = edus.filter((e) => !GRAD_DEGREE.test(e.degree ?? "") || UNDERGRAD_DEGREE.test(e.degree ?? ""));
  const undergrad = [...undergrads].sort((a, b) => (endYear(a) ?? 9999) - (endYear(b) ?? 9999))[0] ?? edus[0];
  const mastersAtTarget = edus.find((e) => GRAD_DEGREE.test(e.degree ?? "") && !UNDERGRAD_DEGREE.test(e.degree ?? "") && targetSchool(e.school));
  if (undergrad) {
    res.school = undergrad.school || null;
    res.gradYear = endYear(undergrad);
    res.schoolLabel = targetSchool(undergrad.school);
  }
  if (res.school && !res.schoolLabel) {
    if (mastersAtTarget) res.flags.push(`undergrad ${res.school}; master's at ${targetSchool(mastersAtTarget.school)}`);
    else res.skipReasons.push("school not in target list");
  } else if (!res.school && exps.length) res.skipReasons.push("no school on LinkedIn");

  // --- experience since undergrad
  if (res.gradYear) {
    res.yoe = year - res.gradYear;
    if (res.yoe <= 0) res.skipReasons.push("student / new grad");
    else if (res.yoe > 6) res.skipReasons.push(`too senior (${res.yoe} years since undergrad)`);
    else if (res.yoe === 6) res.flags.push("6 years since undergrad (edge of range)");
  } else if (res.school) res.flags.push("no graduation year: check YOE manually");

  if (STUDENT_HEADLINE.test(li.headline ?? "") && !/(founder|engineer at|engineer @)/i.test(li.headline ?? ""))
    res.flags.push(`headline mentions student/intern: "${li.headline}" (possibly outdated)`);

  // --- current role
  const cur = exps.find((e) => e.is_current) ?? null;
  if (!cur) {
    res.flags.push("no current role listed (between roles / stealth?)");
  } else {
    res.role = cur.title || null;
    res.company = cur.company || null;
    res.isFounder = FOUNDER_TITLE.test(cur.title ?? "");
    if (cur.start_year) {
      const m = cur.start_month || 1;
      res.startDate = `${cur.start_year}-${String(m).padStart(2, "0")}`;
      res.monthsAtCompany = (year - cur.start_year) * 12 + (now.getMonth() + 1 - m);
      if (res.monthsAtCompany < 11 && !res.isFounder) res.skipReasons.push(`under 11 months at current company (${res.monthsAtCompany})`);
      if (cur.start_month === 1 || !cur.start_month) res.flags.push("January/unknown start month: may be a placeholder");
    } else res.skipReasons.push("no start date for current role");

    if (/intern/i.test(cur.title ?? "") || /intern/i.test(cur.job_type ?? "")) res.skipReasons.push("internship, not full-time");
    if (NON_SOFTWARE.test(cur.title ?? "") && !/software/i.test(cur.title ?? "")) res.skipReasons.push(`not a software role (${cur.title})`);
    else if (!SOFTWARE_TITLE.test(cur.title ?? "")) res.flags.push(`title may not be engineering: "${cur.title}"`);
  }

  // --- location (LinkedIn is more current than the GitHub free-text field)
  const locText = [li.location, li.city, cur?.location].filter(Boolean).join(" | ");
  const regions = [li.location, li.city, cur?.location].map((l) => regionOf(l));
  res.region = regions.includes("NYC") ? "NYC" : regions.includes("SF") ? "SF" : regions.every((r) => r === "UNKNOWN") ? "UNKNOWN" : "OTHER";
  if (res.region === "OTHER") res.skipReasons.push(`location outside NYC/SF (${locText})`);
  else if (res.region === "UNKNOWN") res.flags.push("location unknown: check manually");
  else if (res.region === "SF") res.flags.push("SF, ranked below NYC");

  return res;
}

// Tiering on the total score: thresholds are fractions of the maximum possible score.
export function assignTier(score: number, max: number, flags: string[]): "A" | "B" | "C" | null {
  const f = score / max;
  const hasMajorFlag = flags.some((x) => /placeholder|check manually|no current role/.test(x));
  if (f >= 0.62 && !hasMajorFlag) return "A";
  if (f >= 0.5) return "B";
  if (f >= 0.4) return "C";
  return null;
}
