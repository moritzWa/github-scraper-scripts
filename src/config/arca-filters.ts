// Deterministic hard filters for the Arca Founding MTS search (Shivam's sourcing prompt),
// applied to LinkedIn data BEFORE any LLM call so skipped profiles cost nothing more.
import type { LinkedInProfile } from "../graph-scraper/core/scraper-helpers/linkedin-research.js";
import { regionOf, Region } from "../discovery/geo.js";
import { primaryCurrent, roleKind, isMarketplaceContract } from "./roles.js";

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
const NOT_UNDERGRAD_SCHOOL = /\b(high school|secondary school|prep school|preparatory school|preparatory|prep|gymnasium|lyceum|lyc[eé]e|collegiate institute|bootcamp|boot camp|general assembly|flatiron school|hack reactor|app academy|lambda school|codesmith|fullstack academy|springboard|le wagon|coursera|udacity|udemy|edx|level up in tech|y combinator|techstars|thiel fellowship|entrepreneur first|south park commons|escola t[eé]cnica|colegio|liceo)\b/i;
// A name ending in "School" / "Academy" is a high school or program unless it is clearly a university unit.
const UNIVERSITY_UNIT = /(universit|universid|universit[eéä]|\bcollege\b|institute of|institut\b|polytechni|school of |graduate school|business school|law school|medical school|kennedy school|wharton|juilliard|\b(naval|military|air force|coast guard|merchant marine) academy|\bmit\b|caltech|\bepfl\b|\beth\b|\biit\b|hochschule)/i;
const SCHOOLISH_NAME = /(\bschool|\bacademy|\bseminary|\bfellowship|\bprogram)\s*$/i;
export function isNonUniversity(school: string | null | undefined): boolean {
  const s = (school ?? "").trim();
  if (!s) return false;
  if (NOT_UNDERGRAD_SCHOOL.test(s)) return true;
  return SCHOOLISH_NAME.test(s) && !UNIVERSITY_UNIT.test(s);
}
const NON_SOFTWARE = /\b(mechanical|structural|civil|energy|chemical|electrical|hardware|manufacturing|process engineer|field engineer|sales engineer|solutions engineer|support engineer|quality engineer)\b/i;
const SOFTWARE_TITLE = /\b(software|full[- ]?stack|front[- ]?end|back[- ]?end|swe|developer|member of technical staff|mts|founding eng(ineer)?|founder|co-?founder|cto|engineer|eng|ai engineer|ml engineer|machine learning|data engineer|technical|tech lead)\b/i;
// "Founding Eng", "Founding Engineer", "Founding Software Engineer"... count like founders for the tenure rule.
const FOUNDER_TITLE = /\b(founder|co-?founder|cto|ceo|chief|founding)\b/i;
const STUDENT_HEADLINE = /\b(student|undergrad|candidate|intern)\b/i;

// School is a bonus, not a filter: stellar engineers without a famous logo are still great.
export const MAX_ESTIMATED_YOE = 10;
export const MAX_SCHOOL_BONUS = 9;
export const MASTERS_ONLY_SCHOOL_BONUS = 4;

// --- title guard: non-engineering titles are flagged and capped at tier B (they never reach A) ---
const NON_ENGINEERING_TITLE = /\b(operations?|business (technology|development|analyst|operations)|solutions? (coordinator|associate|consultant|specialist)|coordinator|associate|pre-?sales|sales|account (executive|manager)|scouts?|advisor|marketing|recruit(er|ing)|analyst|consultant|specialist|designer|investor|partner|it specialist|information technology)\b/i;
const MANAGER_TITLE = /\b(manager|director|vp|vice president)\b/i;
const CEO_TITLE = /\b(ceo|chief executive|president)\b/i;
const ENGINEERING_WORD = /\b(engineers?|engineering|developer|software|swe|mts|member of technical staff|cto|chief technology|technical|founding eng|full[- ]?stack|programmer|architect|tech lead|machine learning)\b/i;

// Returns the flag text when the current title is not an engineering title. Founding Eng / CTO / technical
// founders count as engineering; a CEO-only title needs repo evidence of engineering work (hasEngineeringEvidence).
const HARD_NON_ENGINEERING = /product (manager|owner|lead|marketing|operations)|program(me)? manager|project manager|\btpm\b|ambassador|campus|developer relations|devrel|community|board member|\bscouts?\b|evangelist|advocate|recruit(er|ing)|\bsales\b|account (executive|manager)|marketing|designer|training specialist|\btrainer\b/i;

export function titleGuard(role: string | null | undefined, hasEngineeringEvidence = false): string | null {
  if (!role) return null;
  const guard = `title guard: "${role}" is not an engineering title (capped at tier B)`;
  const hardGuard = `title guard: "${role}" is a non-engineering role (capped at tier C)`;
  // Clearly non-engineering functions: tier C unless the title also says engineer/developer/founder.
  if (/training specialist|\btrainer\b/i.test(role)) return hardGuard;
  if (HARD_NON_ENGINEERING.test(role) && !/\b(engineer|engineering|developer|founder|co-?founder|cto|founding)\b/i.test(role.replace(/developer (relations|advocate)/i, ""))) return hardGuard;
  if (/pre-?sales|strategist|deployment specialist|office of the|chief of staff|business operations/i.test(role)) return guard;
  if (MANAGER_TITLE.test(role) && !/\b(founder|co-?founder|cto|founding)\b/i.test(role)) return guard;
  if (ENGINEERING_WORD.test(role) || /\bfounding\b/i.test(role)) return null;
  if (CEO_TITLE.test(role) || /\b(founder|co-?founder)\b/i.test(role)) {
    // "Founder" alone is a founder title; CEO-only needs engineering evidence
    return CEO_TITLE.test(role) && !hasEngineeringEvidence ? guard : null;
  }
  return NON_ENGINEERING_TITLE.test(role) ? guard : null;
}

export interface HardFilterResult {
  skipReasons: string[]; // non-empty: drop the profile
  flags: string[]; // keep, but show to the reviewer
  school: string | null; // undergrad school (as on LinkedIn)
  schoolLabel: string | null;
  schoolBonus: number; // MAX_SCHOOL_BONUS for a target undergrad, MASTERS_ONLY_SCHOOL_BONUS for a master's only, else 0
  gradYear: number | null;
  gradYearEstimated: boolean; // LinkedIn omitted the year, so it was inferred (start year + 4 or first job)
  yoe: number | null;
  region: Region;
  role: string | null;
  company: string | null;
  startDate: string | null; // YYYY-MM
  monthsAtCompany: number | null;
  isFounder: boolean;
  marketplaceContractor?: boolean; // a current role is marketplace/data-labeling contract work (ignored as the current role)
}

export function evaluateHardFilters(
  li: LinkedInProfile | null | undefined,
  now: Date = new Date(),
  githubLocation?: string | null
): HardFilterResult {
  const res: HardFilterResult = {
    skipReasons: [], flags: [], school: null, schoolLabel: null, schoolBonus: 0, gradYear: null, gradYearEstimated: false, yoe: null,
    region: "UNKNOWN", role: null, company: null, startDate: null, monthsAtCompany: null, isFounder: false,
  };
  if (!li) { res.skipReasons.push("no LinkedIn profile found"); return res; }

  const year = now.getFullYear();
  const edus = li.educations ?? [];
  const exps = li.experiences ?? [];
  if (!exps.length) res.skipReasons.push("thin LinkedIn profile (no experience listed)");

  // --- education
  const endYear = (e: { end_year: string }) => Number(e.end_year) || null;
  // High schools and bootcamps are not the undergrad; among degrees prefer a target school, else the earliest.
  // Also by degree/field: a high-school diploma, or an entry with no degree that ended before the first university started.
  const firstUniStart = Math.min(...edus.filter((e) => !isNonUniversity(e.school) && !/high school|diploma|secondary/i.test(e.degree ?? "")).map((e) => Number(e.start_year) || 9999));
  const preUniversity = (e: (typeof edus)[number]) =>
    (/high school|secondary|\bged\b|diploma/i.test(e.degree ?? "") && !/associate|bachelor|master|post|graduate/i.test(e.degree ?? "")) ||
    (!(e.degree ?? "").trim() && !!endYear(e) && firstUniStart < 9999 && endYear(e)! <= firstUniStart);
  const real = edus.filter((e) => !isNonUniversity(e.school) && !preUniversity(e));
  const undergrads = real.filter((e) => !GRAD_DEGREE.test(e.degree ?? "") || UNDERGRAD_DEGREE.test(e.degree ?? ""));
  const pool = undergrads.length ? undergrads : real;
  // Coursework/certificates at a target school (no degree) must not outrank the real undergrad degree.
  const explicit = pool.filter((e) => UNDERGRAD_DEGREE.test(e.degree ?? ""));
  const byEnd = [...(explicit.length ? explicit : pool)].sort((a, b) => (endYear(a) ?? 9999) - (endYear(b) ?? 9999));
  const undergrad = byEnd.find((e) => targetSchool(e.school)) ?? byEnd[0];
  const mastersAtTarget = edus.find((e) => GRAD_DEGREE.test(e.degree ?? "") && !UNDERGRAD_DEGREE.test(e.degree ?? "") && targetSchool(e.school));
  if (undergrad) {
    res.school = undergrad.school || null;
    res.gradYear = endYear(undergrad);
    if (!res.gradYear) {
      // LinkedIn often omits the end year: estimate from the start year, else from the first job.
      const start = Number(undergrad.start_year) || null;
      const firstJob = Math.min(...exps.map((e) => e.start_year || 9999));
      res.gradYear = start ? start + 4 : firstJob < 9999 ? firstJob : null;
      if (res.gradYear) {
        res.gradYearEstimated = true;
        res.flags.push(`grad year estimated as ${res.gradYear}`);
      }
    }
    res.schoolLabel = targetSchool(undergrad.school);
  }
  if (res.schoolLabel) {
    res.schoolBonus = MAX_SCHOOL_BONUS;
    res.flags.push(`School: ${res.school} (target: ${res.schoolLabel})`);
  } else if (mastersAtTarget) {
    res.schoolBonus = MASTERS_ONLY_SCHOOL_BONUS;
    res.flags.push(`School: undergrad ${res.school ?? "unknown"}; master's at ${mastersAtTarget.school} (target: ${targetSchool(mastersAtTarget.school)})`);
  } else if (res.school) {
    res.flags.push(`School: ${res.school} (non-target)`);
  } else {
    res.flags.push("School: none on LinkedIn");
  }
  if (!res.gradYear && exps.length) {
    // No undergrad found: the first real job approximates graduation.
    const firstJob = Math.min(...exps.filter((e) => !/intern/i.test(e.title ?? "")).map((e) => e.start_year || 9999));
    if (firstJob < 9999) {
      res.gradYear = firstJob;
      res.gradYearEstimated = true;
      res.flags.push(`grad year estimated as ${firstJob} (first job)`);
    }
  }

  // --- experience since undergrad
  if (res.gradYear) {
    res.yoe = year - res.gradYear;
    if (res.yoe <= 0) res.skipReasons.push("student / new grad");
    else if (res.yoe > 6) {
      // Only an explicit LinkedIn graduation year is trusted for a hard skip; an inferred one is a flag
      // and the second-pass review judges the career history instead.
      // A first-job estimate is a lower bound, and anything past 10 years is too senior whatever the career history says.
      if (res.gradYearEstimated && res.yoe > MAX_ESTIMATED_YOE) res.skipReasons.push(`too senior (~${res.yoe} years since first job/degree start, year estimated)`);
      else if (res.gradYearEstimated) res.flags.push(`~${res.yoe} years since undergrad (grad year estimated): check career history`);
      else res.skipReasons.push(`too senior (${res.yoe} years since undergrad)`);
    }
    else if (res.yoe === 6) res.flags.push("6 years since undergrad (edge of range)");
  } else res.flags.push("no graduation year: check YOE manually");

  const studentHeadline = STUDENT_HEADLINE.test(li.headline ?? "") && !/(founder|engineer at|engineer @)/i.test(li.headline ?? "");
  if (studentHeadline && !exps.some((e) => e.is_current))
    res.skipReasons.push("student (headline) with no current role");
  else if (studentHeadline) res.flags.push(`headline mentions student/intern: "${li.headline}" (possibly outdated)`);

  // --- current role
  // is_current is sometimes unset on the live role: fall back to the newest role with no end date.
  const monthIdx = (y: number | string, m: number | string) => (Number(y) || 0) * 12 + (Number(m) || 1);
  const nowIdx = monthIdx(year, now.getMonth() + 1);
  // LinkedIn data sometimes marks a freshly promoted role as ended in the month it started
  // ("Sep 2026 - Sep 2026", is_current false): treat a zero-length role that ended within 3 months as ongoing.
  const promotionArtifact = () =>
    exps.find((e) => e.start_year && e.end_year && monthIdx(e.start_year, e.start_month) === monthIdx(e.end_year, e.end_month) && nowIdx - monthIdx(e.end_year, e.end_month) <= 3) ?? null;
  const open = exps.filter((e) => e.is_current);
  const openEnded = open.length ? open : exps.filter((e) => !e.end_year && !e.end_month && e.start_year);
  const pa = promotionArtifact();
  const currents = openEnded.length ? openEnded : pa ? [pa] : [];
  // Several current roles: engineering employment / founder beats board seats, advising, ambassador and marketplace-contract gigs.
  const { primary: cur, ignored } = primaryCurrent(currents);
  const contractors = ignored.filter((i) => i.kind === "contractor").map((i) => i.exp);
  res.marketplaceContractor = contractors.length > 0;
  for (const c of contractors) res.flags.push(`marketplace contractor (not employment): "${c.title}" @ ${c.company} ignored as current role`);
  if (!cur) {
    res.flags.push("no current role listed (between roles / stealth?)");
    if (contractors.length) {
      const last = exps.find((e) => !isMarketplaceContract(e) && ["engineering", "founder"].includes(roleKind(e)));
      if (last) { res.role = last.title || null; res.company = last.company || null; res.flags.push(`last real role shown: ${last.title} @ ${last.company}`); }
      res.flags.push("contractor cap: only current role is marketplace contract work");
    }
  } else {
    res.role = cur.title || null;
    res.company = cur.company || null;
    res.isFounder = FOUNDER_TITLE.test(cur.title ?? "");
    if (cur.start_year) {
      // Tenure counts from the first role of the continuous stint at the same company (promotions are not new jobs).
      const same = (e: typeof cur) => (e.company ?? "").toLowerCase().replace(/[^a-z0-9]/g, "") === (cur.company ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
      let startIdx = monthIdx(cur.start_year, cur.start_month || 1);
      for (let moved = true; moved; ) {
        moved = false;
        for (const e of exps) {
          if (!e.start_year || !same(e)) continue;
          const s = monthIdx(e.start_year, e.start_month || 1);
          const end = e.end_year ? monthIdx(e.end_year, e.end_month) : nowIdx;
          if (s < startIdx && end >= startIdx - 3) { startIdx = s; moved = true; }
        }
      }
      const sy = Math.floor((startIdx - 1) / 12), sm = startIdx - sy * 12;
      res.startDate = `${sy}-${String(sm).padStart(2, "0")}`;
      res.monthsAtCompany = nowIdx - startIdx;
      const m = cur.start_month || 1;
      // Just joined is a visible flag (and a mobility note), not a skip: the person stays in the main list by quality.
      if (res.monthsAtCompany < 11) {
        const when = `joined ${res.startDate}, ${res.monthsAtCompany} month${res.monthsAtCompany === 1 ? "" : "s"}`;
        res.flags.push(res.isFounder ? `${when} in current founder/founding role` : `${when} at current company (just joined)`);
      }
      if (cur.start_month === 1 || !cur.start_month) res.flags.push("January/unknown start month: may be a placeholder");
      if (contractors.length && res.monthsAtCompany < 11) res.flags.push("contractor cap: real role is under 11 months, contract gig does not count");
    } else res.skipReasons.push("no start date for current role");

    if (/intern/i.test(cur.title ?? "") || /intern/i.test(cur.job_type ?? "")) res.skipReasons.push("internship, not full-time");
    if (NON_SOFTWARE.test(cur.title ?? "") && !/software/i.test(cur.title ?? "")) res.skipReasons.push(`not a software role (${cur.title})`);
    else if (!SOFTWARE_TITLE.test(cur.title ?? "")) res.flags.push(`title may not be engineering: "${cur.title}"`);
  }

  // --- location (LinkedIn is more current than the GitHub free-text field)
  const locText = [li.location, li.city, cur?.location].filter(Boolean).join(" | ");
  const regions = [li.location, li.city, cur?.location].map((l) => regionOf(l));
  res.region = regions.includes("NYC") ? "NYC" : regions.includes("SF") ? "SF" : regions.every((r) => r === "UNKNOWN") ? "UNKNOWN" : "OTHER";
  // LinkedIn showed no city (e.g. just "United States"): fall back to the GitHub profile's own location
  if (res.region === "UNKNOWN" && githubLocation) {
    const gr = regionOf(githubLocation);
    if (gr !== "UNKNOWN") {
      res.region = gr;
      if (gr !== "OTHER") res.flags.push(`location from GitHub profile: ${githubLocation}`);
    }
  }
  const profRegion = [regionOf(li.location), regionOf(li.city)].find((r) => r === "NYC" || r === "SF");
  const roleRegion = regionOf(cur?.location);
  if (profRegion && (roleRegion === "NYC" || roleRegion === "SF") && profRegion !== roleRegion)
    res.flags.push(`location conflict: LinkedIn profile says ${li.location || li.city}, current role says ${cur?.location}: verify`);
  if (res.region === "OTHER") res.skipReasons.push(`location outside NYC/SF (${locText})`);
  else if (res.region === "UNKNOWN") res.flags.push("location unknown: check manually");
  else if (res.region === "SF") res.flags.push("SF, ranked below NYC");

  return res;
}

// Tiering on the total score: thresholds are fractions of the maximum possible score.
export function assignTier(score: number, max: number, flags: string[]): "A" | "B" | "C" | null {
  const f = score / max;
  const hasMajorFlag = flags.some((x) => /placeholder|check manually|no current role|check career history|title guard/.test(x));
  if (flags.some((x) => /^contractor cap|capped at tier C/.test(x))) return f >= 0.4 ? "C" : null;
  if (f >= 0.62 && !hasMajorFlag) return "A";
  if (f >= 0.5) return "B";
  if (f >= 0.4) return "C";
  return null;
}
