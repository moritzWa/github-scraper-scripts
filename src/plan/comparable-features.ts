// Feature evidence for the "comparable to Moritz" ranking: engineering depth, tier-1 engineering employers,
// founder track record with outcomes, life-science work, availability. Pure functions on a stored user document.
// Graduation year is shown for information only and never enters the score.
import { evaluateHardFilters, titleGuard } from "../config/arca-filters.js";
import { announcedFunding, mobility, ycBatchYear } from "../config/mobility.js";
import { isMarketplaceContract, roleKind } from "../config/roles.js";
import { lifeSciSignal } from "../review/signals.js";
import { ReachInput, sanityFlags } from "./reachability.js";

const NOW = new Date();
const nowIdx = NOW.getFullYear() * 12 + NOW.getMonth() + 1;
const idx = (y: unknown, m: unknown) => (Number(y) || 0) * 12 + (Number(m) || 1);

// Frontier labs, top big-tech engineering orgs and elite trading/infra firms (weight 1.0).
const T1 = /^(the )?(openai|anthropic|(google )?deepmind|google|alphabet|meta|facebook|apple|microsoft|amazon|aws|nvidia|x\.?ai|xai|mistral|cohere|stripe|databricks|palantir|ramp|jane street|hudson river trading|hrt|citadel|two sigma|d\.? ?e\.? shaw|jump trading|optiver|imc|susquehanna|sig|virtu|five rings|tower research|renaissance technologies|tesla|spacex|netflix|waymo|scale ai|figma|cursor|anysphere|perplexity|snowflake|uber|airbnb|linkedin|twitter|robinhood|coinbase|cloudflare|datadog|plaid|anduril|github|openai)\b/i;
// Strong startups / growth companies (weight 0.7).
const T2 = /^(the )?(notion|vercel|linear|supabase|retool|airtable|brex|rippling|deel|mercury|chime|affirm|square|block|doordash|instacart|lyft|pinterest|snap|dropbox|slack|salesforce|shopify|atlassian|hugging ?face|replit|modal|anyscale|weights ?(&|and) ?biases|pinecone|glean|harvey|decagon|sierra|abridge|ambience|tempus|flatiron health|recursion|benchmark|benchling|ginkgo|insitro|isomorphic|10x genomics|rogo|ramp|clickhouse|mongodb|confluent|hashicorp|elastic|twilio|segment|amplitude|sentry|temporal|dbt|fivetran|samsara|flexport|nuro|aurora|cruise|zoox|openai|character\.?ai|adept|runway|midjourney|elevenlabs|together ai|fireworks|baseten|groq|cerebras|sambanova|lambda|coreweave|crusoe|physical intelligence|skild|figure ai|covariant|applied intuition|relativity|rocket lab|stord|gusto|carta|navan|wiz|snyk|crowdstrike|okta|zscaler)\b/i;

export type Months = number;
export interface RoleLine { title: string; company: string; from: string; to: string; years: number; kind: string; tier: 0 | 0.7 | 1 }

const fmt = (y: unknown, m: unknown) => (y ? `${y}${m ? "-" + String(m).padStart(2, "0") : ""}` : "?");
const SENIOR = /\b(senior|sr\.?|lead|founding|architect|manager|head)\b/i;
const STAFF = /\b(staff|principal|distinguished|director|vp|head of|chief)\b/i;

function roleLines(exps: any[]): RoleLine[] {
  return exps
    .filter((e) => e.start_year && !isMarketplaceContract(e))
    .map((e) => {
      const s = idx(e.start_year, e.start_month || 1);
      const en = e.end_year ? idx(e.end_year, e.end_month || 12) : e.is_current || !e.end_year ? nowIdx : s;
      const kind = isEngRole(e) ? "engineering" : roleKind(e);
      const comp = String(e.company ?? "").replace(/\s*\(.*?\)\s*$/, "").trim();
      return { title: e.title ?? "", company: e.company ?? "", from: fmt(e.start_year, e.start_month), to: e.end_year ? fmt(e.end_year, e.end_month) : "now", years: Math.max(0, Math.min(15, (en - s) / 12)), kind, tier: (T1.test(comp) ? 1 : T2.test(comp) ? 0.7 : 0) as 0 | 0.7 | 1 };
    });
}

function isEngRole(e: any): boolean {
  const t = e.title ?? "";
  if (roleKind(e) === "engineering") return true;
  return /\b(research (scientist|engineer)|applied scientist|quant(itative)? (developer|researcher|engineer)|software|developer|machine learning|ml\b|data scientist)\b/i.test(t) && !/\b(sales|support|solutions|product manager|recruit)/i.test(t);
}
const isIntern = (e: RoleLine) => /intern|trainee|apprentice|fellow/i.test(e.title);
const mult = (title: string) => (STAFF.test(title) ? 1.4 : SENIOR.test(title) ? 1.2 : 1);

export interface Features {
  tech: { score: number; engYears: number; seniority: string; github: string; secondPass: string; evidence: string[] };
  tier1: { score: number; lines: string[] };
  founder: { score: number; years: number; lines: string[]; outcome: string[] };
  life: { grade: "strong" | "moderate" | "weak" | "none"; score: number; evidence: string };
  avail: { score: number; evidence: string; mobility: string };
  total: number;
  school: string; gradYear: number | null; gradVerified: string;
  current: string; location: string; rolesSummary: string;
  excluded: string;
  reach: ReachInput;
  sanity: string[];
}

// Availability is no longer a weight: the reachability gate (reachability.ts) decides eligibility and R1 > R2 breaks ties.
export const WEIGHTS = { tech: 0.3, tier1: 0.15, founder: 0.35, life: 0.1 };

export function features(u: any): Features {
  const li = u.linkedinExperience ?? {};
  const exps: any[] = li.experiences ?? [];
  const hf = u.arcaFilter ?? evaluateHardFilters(li, NOW, u.location);
  const lines = roleLines(exps);

  // ---- tech depth
  const eng = lines.filter((r) => r.kind === "engineering");
  const contribAll = Number(u.contributions?.totalSum ?? u.contributions?.total ?? 0);
  const techFounder = contribAll >= 500 || Number(u.secondPass?.review?.builder_signal?.score ?? 0) >= 2;
  // a founder with real public code did engineering work in that role: count it at 0.6
  const founderEngRoles = techFounder ? lines.filter((r) => r.kind === "founder" && !/^(stealth)/i.test(r.company)) : [];
  const engYears = eng.reduce((s, r) => s + r.years * (isIntern(r) ? 0.25 : 1), 0) + founderEngRoles.reduce((s, r) => s + r.years * 0.6, 0);
  const senior = eng.some((r) => STAFF.test(r.title)) ? "staff+" : eng.some((r) => SENIOR.test(r.title) && !isIntern(r)) ? "senior/founding" : eng.length ? "ic" : "none";
  const techParts: Array<[number, number]> = [];
  techParts.push([Math.min(engYears, 8) / 8 * 40, 40]);
  techParts.push([senior === "staff+" ? 10 : senior === "senior/founding" ? 6 : 2, 10]);
  const contrib = Number(u.contributions?.totalSum ?? u.contributions?.total ?? 0);
  const stars = (u.recentRepositories ?? []).reduce((s: number, r: any) => s + (Number(r.stargazers_count) || 0), 0);
  let github = "no GitHub data";
  if (u.contributions || (u.recentRepositories ?? []).length) {
    techParts.push([Math.min(contrib, 2500) / 2500 * 8 + Math.min(stars, 300) / 300 * 7, 15]);
    const top = (u.recentRepositories ?? []).slice().sort((a: any, b: any) => (b.stargazers_count || 0) - (a.stargazers_count || 0)).slice(0, 3).map((r: any) => `${r.name}${r.stargazers_count ? " (" + r.stargazers_count + "*)" : ""}`).join(", ");
    github = `${contrib} contributions/yr, ${stars} stars across recent repos${top ? "; " + top : ""}`;
  }
  const sp = u.secondPass?.review;
  let secondPass = "none";
  if (sp) {
    const b = Number(sp.builder_signal?.score ?? 0), ts = Number(sp.tech_stack_fit?.score ?? 0);
    techParts.push([b / 3 * 20 + ts / 3 * 5 + (sp.shipped_fullstack === "yes" ? 3 : 0) + (sp.real_users_or_deploy ? 2 : 0), 30]);
    secondPass = `builder ${b}/3, stack ${ts}/3, shipped full-stack ${sp.shipped_fullstack}, real users/deploy ${!!sp.real_users_or_deploy}${sp.verdict ? " | " + String(sp.verdict).slice(0, 220) : ""}`;
  } else if (u.rating != null) {
    techParts.push([Math.min(u.rating, 100) / 100 * 20, 20]);
    secondPass = `first-pass LLM rating ${u.rating}`;
  }
  const techScore = techParts.reduce((s, p) => s + p[0], 0) / techParts.reduce((s, p) => s + p[1], 0) * 100;
  const engLines = [...eng, ...founderEngRoles].filter((r) => r.years >= 0.5).slice(0, 5).map((r) => `${r.title} @ ${r.company} (${r.from}..${r.to}, ${r.years.toFixed(1)}y)`);

  // ---- tier-1 engineering
  let t1sum = 0;
  const t1Lines: string[] = [];
  for (const r of eng) {
    if (!r.tier) continue;
    const contrib = r.tier * Math.min(r.years, 4) * mult(r.title) * (isIntern(r) ? 0.25 : 1);
    if (contrib < 0.1) continue;
    t1sum += contrib;
    t1Lines.push(`${r.title} @ ${r.company} (${r.from}..${r.to}, ${r.years.toFixed(1)}y)${r.tier < 1 ? " [strong startup/growth]" : ""}${isIntern(r) ? " [intern]" : ""}`);
  }
  const t1Score = Math.min(t1sum / 6, 1) * 100;

  // ---- founder
  const founderRoles = lines.filter((r) => /\b(co-?founder|founder|ceo|cto|owner|co-?owner)\b/i.test(r.title) && !/\b(advisor|advisory|board)\b/i.test(r.title) && r.kind !== "honorary" && !/^(stealth|self[- ]employed|freelance)/i.test(r.company));
  const foundingEng = lines.filter((r) => /\bfounding\b/i.test(r.title) && !founderRoles.includes(r));
  const fYears = founderRoles.reduce((s, r) => s + r.years, 0) + foundingEng.reduce((s, r) => s + r.years * 0.4, 0);
  const founderText = [
    li.headline, (li.about ?? "").slice(0, 700), u.bio,
    ...exps.filter((e) => /founder|ceo|cto|owner|founding/i.test(e.title ?? "")).map((e) => `${e.company} ${e.title} ${e.description ?? ""}`),
  ].filter(Boolean).join(" | ");
  const outcome: string[] = [];
  let oPts = 0;
  const m1 = founderText.match(/[^.|]{0,60}\b(?:raised|closed|announced|secured|backed by|funded by|seed|pre-seed|series [a-d])\b[^.|]{0,90}/i);
  if (announcedFunding(founderText) && m1) { oPts += 22; outcome.push(`funding: "${m1[0].trim().slice(0, 140)}"`); }
  const yc = ycBatchYear(founderText);
  const acc = founderText.match(/speedrun|techstars|antler|entrepreneur first|south park commons|thiel fellow|z fellows|pioneer\.app|on deck|neo scholar|emergent ventures/i);
  if (yc != null || acc) { oPts += 14; outcome.push(yc != null ? `Y Combinator${yc ? " " + yc : ""}` : `accelerator/fellowship: ${acc![0]}`); }
  const ex = founderText.match(/[^.|]{0,50}\b(acquired by|acquisition|acqui-?hired?|exit(?:ed)?|sold (?:the )?company)\b[^.|]{0,60}/i);
  if (ex) { oPts += 24; outcome.push(`exit: "${ex[0].trim().slice(0, 120)}"`); }
  const tr = founderText.match(/[^.|]{0,40}(\b\d[\d,.]*\s?(?:k|m|\+)?\s?(?:users|customers|downloads|paying|mau|dau|developers|students)\b|\$\s?\d[\d.,]*\s?(?:k|m|mm|b)?\+?\s?(?:arr|mrr|revenue|in revenue)|\b(?:arr|mrr)\b)[^.|]{0,40}/i);
  if (tr) { oPts += 16; outcome.push(`traction: "${tr[0].trim().slice(0, 120)}"`); }
  const emp = u.currentCompanyInsights?.employeeCount;
  if (founderRoles.some((r) => r.to === "now") && emp && emp >= 15) { oPts += 8; outcome.push(`current company ~${emp} employees (LinkedIn)`); }
  const founderScore = Math.min(fYears, 5) / 5 * 40 + Math.min(oPts, 60);
  const fLines = founderRoles.slice(0, 4).map((r) => `${r.title} @ ${r.company} (${r.from}..${r.to}, ${r.years.toFixed(1)}y)`).concat(foundingEng.slice(0, 2).map((r) => `${r.title} @ ${r.company} (${r.from}..${r.to})`));

  // ---- life sciences (bonus)
  const ls = lifeSciSignal(u);
  const grade = ls.level === 3 ? "strong" : ls.level === 2 ? "moderate" : ls.level === 1 ? "weak" : "none";
  const lifeScore = ls.level === 3 ? 100 : ls.level === 2 ? 60 : ls.level === 1 ? 20 : 0;

  // ---- availability
  const ycText = [hf.company, hf.role, li.headline, (li.about ?? "").slice(0, 400), u.bio, u.company, ...exps.slice(0, 2).flatMap((e: any) => [e.company, e.title, (e.description ?? "").slice(0, 300)])].filter(Boolean).join(" | ");
  const mob = mobility({ hireability: u.criteriaScores?.hireability, role: hf.role, company: hf.company, isFounder: hf.isFounder, startYear: Number(String(hf.startDate ?? "").slice(0, 4)) || null, insights: u.currentCompanyInsights, ycText });
  let av = mob.level === "high" ? 90 : mob.level === "medium" ? 55 : 15;
  const tenure = hf.monthsAtCompany;
  let availEv = `${mob.level}: ${mob.note}`;
  if (tenure != null && tenure < 11) { av -= 15; availEv += `; joined ${hf.startDate} (${tenure} mo, just joined)`; }
  else if (tenure != null && tenure >= 36 && mob.level !== "low") { av += 5; availEv += `; ${Math.round(tenure / 12)}y at current company`; }
  // an established founder (large or well-known company, or announced funding) is tied to it
  const curFounder = founderRoles.find((r) => r.to === "now" && r.years >= 1);
  if (curFounder && mob.level !== "low" && (curFounder.tier > 0 || (emp ?? 0) >= 30)) { av = Math.min(av, 20); availEv += `; current founder/CEO/CTO of an established company (${curFounder.company})`; }
  if (!hf.company) { av = 95; availEv = "no current role listed (between roles / stealth?)"; }
  if (hf.marketplaceContractor) availEv += "; side marketplace-contract gig ignored";

  const total = techScore * WEIGHTS.tech + t1Score * WEIGHTS.tier1 + founderScore * WEIGHTS.founder + lifeScore * WEIGHTS.life;

  // exclusions: marketplace-contractor-only and non-engineering titles
  let excluded = "";
  const guard = titleGuard(hf.role, eng.length > 0 && engYears >= 2);
  if (hf.marketplaceContractor && !hf.company) excluded = "marketplace contractor only";
  else if (guard) excluded = guard.replace(/ \(capped.*\)/, "");
  else if (!eng.length && !founderRoles.length) excluded = "no engineering or founder role in history";

  // reachability inputs (all open roles that are not marketplace gigs) and sanity flags
  const isOpen = (e: any) => e.is_current || (!e.end_year && !e.end_month && e.start_year);
  const currents = exps.filter((e) => isOpen(e) && !isMarketplaceContract(e)).map((e) => ({ title: e.title ?? "", company: e.company ?? "", startYear: e.start_year, startMonth: e.start_month }));
  const endedE = exps.filter((e) => e.end_year).sort((a, b) => idx(b.end_year, b.end_month || 12) - idx(a.end_year, a.end_month || 12))[0];
  const lastEndedYm = endedE ? (endedE.end_month ? `${endedE.end_year}-${String(endedE.end_month).padStart(2, "0")}` : `${endedE.end_year}`) : null;
  const reach: ReachInput = {
    name: u.name ?? u._id, currents, primary: hf.role || hf.company ? { title: hf.role ?? "", company: hf.company ?? "", startYear: Number(String(hf.startDate ?? "").slice(0, 4)) || null, startMonth: Number(String(hf.startDate ?? "").slice(5, 7)) || null } : null,
    tenureStart: hf.startDate ?? null, lastEndedYm: hf.company ? null : lastEndedYm, insights: u.currentCompanyInsights ?? null, followers: u.followers ?? null,
    profileText: [li.headline, (li.about ?? "").slice(0, 600), u.bio, ...exps.filter((e) => isOpen(e)).slice(0, 3).map((e) => `${e.company} ${e.title} ${(e.description ?? "").slice(0, 400)}`)].filter(Boolean).join(" | "),
    engineeringEvidence: eng.length > 0 && engYears >= 2,
  };
  const sanity = sanityFlags({
    followers: u.followers, tenureMonths: hf.monthsAtCompany, startYear: Number(String(hf.startDate ?? "").slice(0, 4)) || null,
    founderScore, founderOutcomes: outcome.length, verified: false, headline: li.headline, about: li.about, hasEngineeringHistory: eng.length > 0 || founderEngRoles.length > 0,
  });
  const gradVerified = hf.gradYear ? (hf.gradYearEstimated ? "estimated" : "verified") : "unknown";
  const rolesSummary = lines.filter((r) => r.years >= 0.3 && r.kind !== "honorary").slice(0, 8).map((r) => `${r.title} @ ${r.company} (${r.from}..${r.to})`).join("; ");
  return {
    tech: { score: techScore, engYears, seniority: senior, github, secondPass, evidence: engLines },
    tier1: { score: t1Score, lines: t1Lines },
    founder: { score: founderScore, years: fYears, lines: fLines, outcome },
    life: { grade, score: lifeScore, evidence: ls.reason },
    avail: { score: av, evidence: availEv, mobility: mob.level },
    total, school: hf.school ?? "school unknown", gradYear: hf.gradYear, gradVerified,
    current: hf.role ? `${hf.role} @ ${hf.company}` : "no current role", location: hf.region, rolesSummary, excluded, reach, sanity,
  };
}
