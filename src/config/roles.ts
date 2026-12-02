// Role classification for the hard filters: which LinkedIn entries are real engineering employment, which are
// marketplace contract / data-labeling gigs, and which are non-engineering or honorary roles.
// Pure functions on a LinkedIn experience entry (unit tested).

export interface Exp {
  company?: string | null;
  title?: string | null;
  description?: string | null;
  job_type?: string | null;
  start_year?: number | string | null;
  start_month?: number | string | null;
  end_year?: number | string | null;
  end_month?: number | string | null;
  is_current?: boolean;
}

// Expert-marketplace / data-labeling employers: work there is usually hourly contract work, not payroll employment.
export const MARKETPLACE_EMPLOYER = /\b(mercor|outlier|remotasks|scale ai|surge ai|dataannotation|data annotation|turing|invisible (technologies|agency)?|micro1|alignerr|labelbox|handshake ai|prolific|toloka|appen|telus (digital|international)|crowdgen|lionbridge|cloudfactory|welocalize|sama|centaur labs|snorkel (ai )?expert|deccan ai|uber ai solutions|braintrust|upwork|fiverr|toptal)\b/i;

const GIG_TITLE = /\b(ai (training|data) (specialist|expert)|ai trainer|ai tutor|training specialist|data (labeler|labeller|annotator|specialist)|annotator|labeler|labeller|\brater\b|search (quality )?rater|evaluator|expert reviewer|domain expert|subject matter expert|\bsme\b|rlhf|prompt (engineer )?contributor|ai (writer|reviewer)|(software engineering|swe|coding|code|engineering) expert|code (reviewer|evaluator)|generalist|ai (red[- ]?team|safety) contributor|contributor,? ai)\b/i;
const GIG_DESC = /(demonstrations|evaluation data|training and benchmarking|benchmarking (ai|llm)|rlhf|data labell?ing|annotat(e|ing|ion)|rubrics?|evaluat\w* (ai|llm) (models?|agents?|responses?)|human feedback|expert (human )?feedback|preference data|prompt\w* writing|red[- ]?team(ing)?)/i;
const GIG_JOB_TYPE = /(contract|freelance|part[- ]?time|temporary|per diem|self[- ]employed|casual)/i;
// real engineering titles: kept as employment even at a marketplace employer unless the description/job type says gig
const REAL_ENGINEER_TITLE = /\b(software engineer|swe|member of technical staff|mts|founding engineer|staff engineer|senior engineer|principal engineer|engineering manager|backend|frontend|front[- ]end|back[- ]end|full[- ]?stack|machine learning engineer|ml engineer|data scientist|research (engineer|scientist)|infrastructure engineer|platform engineer|sre|devops|product engineer|forward deployed engineer)\b/i;

export function isMarketplaceContract(e: Exp): boolean {
  const title = e.title ?? "", company = e.company ?? "", desc = e.description ?? "", jt = e.job_type ?? "";
  const gigTitle = GIG_TITLE.test(title), employer = MARKETPLACE_EMPLOYER.test(company), gigDesc = GIG_DESC.test(desc), gigJob = GIG_JOB_TYPE.test(jt);
  // an AI-training project/program as the "company" ("micro1: AI-Training") is gig work too
  if (/ai[- ]training|data (labell?ing|annotation)|annotation/i.test(company) && !/\b(founder|co-?founder|cto|chief)\b/i.test(title)) return true;
  // an unambiguous labeling/annotation/rating title is a gig wherever it is
  if (/\b(data (labeler|labeller|annotator)|annotator|labeler|labeller|\brater\b|search (quality )?rater|ai trainer|ai tutor|rlhf)\b/i.test(title)) return true;
  if (gigTitle && (employer || gigDesc || gigJob)) return true;
  if (employer && (gigDesc || gigJob) && !(REAL_ENGINEER_TITLE.test(title) && !gigDesc && !gigJob)) return true;
  // freelance / contract "AI tutor"-style roles anywhere
  if (gigJob && /\b(ai|llm|model)\b/i.test(title) && /(tutor|train|evaluat|annotat|label|review)/i.test(title)) return true;
  return false;
}

// Not engineering employment: ambassador, campus lead, devrel, community, scout, investor, board, advisor, mentor, volunteer...
const HONORARY = /\b(developer expert|\bgde\b|\bmvp\b|champion|board (member|of (directors|advisors))|director on the board|advis(or|ory)|mentor|volunteer|trustee|ambassador|campus (lead|ambassador|rep(resentative)?)|student (ambassador|leader)|scout|angel investor|investor|venture partner|judge|speaker|organizer|member$|fellow(ship)? \(non|alumn)\b/i;
const COMMUNITY = /\b(developer relations|devrel|developer advocate|advocate|evangelist|community (manager|lead|builder|ambassador|organizer|member)|\bcommunity\b)\b/i;
const NON_ENG_FUNCTION = /\b(product (manager|owner|lead|marketing|operations)|program(me)? manager|project manager|technical program manager|\btpm\b|scrum master|ux (researcher|designer)|designer|recruit(er|ing)|talent|sales|account (executive|manager)|business development|marketing|operations|chief of staff|office of the (ceo|president)|customer success|support specialist|biologist|researcher)\b/i;
const ENGINEERING_TITLE = /\b(engineer|engineering|developer|software|swe|mts|member of technical staff|programmer|architect|tech lead|cto|full[- ]?stack|machine learning|data scientist)\b/i;

export type RoleKind = "engineering" | "founder" | "contractor" | "honorary" | "community" | "non-engineering" | "other";

export function roleKind(e: Exp): RoleKind {
  if (isMarketplaceContract(e)) return "contractor";
  const t = e.title ?? "";
  if (/\b(developer expert|\bgde\b)\b/i.test(t)) return "honorary";
  if (COMMUNITY.test(t) && !/\b(engineer|engineering)\b/i.test(t)) return "community";
  if (HONORARY.test(t) && !/\b(engineer|developer|cto|founder|founding)\b/i.test(t)) return "honorary";
  const eng = ENGINEERING_TITLE.test(t) || /\bfounding\b/i.test(t);
  if (/\b(founder|co-?founder|ceo|owner|chief|president)\b/i.test(t) && !/\boffice of the\b|chief of staff/i.test(t)) return /\b(cto|engineer)\b/i.test(t) || eng ? "engineering" : "founder";
  if (eng && !/\b(product (manager|owner)|program manager|sales engineer|solutions engineer|support engineer)\b/i.test(t)) return "engineering";
  if (NON_ENG_FUNCTION.test(t)) return "non-engineering";
  return "other";
}

// Current (or open-ended) entries ranked by how well they represent the person's real job:
// engineering / founder first, then other; contractor, honorary, community and non-engineering roles never win
// when a real role exists. Ties keep LinkedIn's order (newest first).
export function primaryCurrent<T extends Exp>(currents: T[]): { primary: T | null; ignored: Array<{ exp: T; kind: RoleKind }> } {
  const ignored: Array<{ exp: T; kind: RoleKind }> = [];
  const rank = (k: RoleKind) => (k === "engineering" ? 4 : k === "founder" ? 3 : k === "other" ? 2 : k === "non-engineering" || k === "community" ? 1 : 0);
  let best: { e: T; r: number } | null = null;
  for (const e of currents) {
    const kind = roleKind(e);
    const r = rank(kind);
    if (r === 0) { ignored.push({ exp: e, kind }); continue; }
    const partTime = GIG_JOB_TYPE.test(e.job_type ?? "");
    const score = r * 10 - (partTime ? 3 : 0);
    if (!best || score > best.r * 10) best = { e, r: score / 10 };
  }
  return { primary: best?.e ?? null, ignored };
}
