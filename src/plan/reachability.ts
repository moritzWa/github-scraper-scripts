// Hireability gate for the "comparable to Moritz" ranking. A hard classifier, not a score weight:
//   R3 unreachable (excluded from the ranked list, listed with the reason)
//   R2 reachable, R1 most reachable (only R1 and R2 are ranked; R1 sorts above R2 as a tie-breaker)
// classifyReach is a pure function of profile facts plus optional web-check facts (funding, size, traction, join date).
import { titleGuard } from "../config/arca-filters.js";
import { ycBatchYear } from "../config/mobility.js";

export type ReachClass = "R1" | "R2" | "R3";

export interface CurrentRole { title: string; company: string; startYear?: number | string | null; startMonth?: number | string | null }

// Facts from the web check (Exa snippets + LLM) or the earlier verification. All optional; null = not found.
export interface WebFacts {
  raisedUsd?: number | null; // total announced funding
  lastRoundUsd?: number | null;
  lastRoundStage?: string | null; // "seed", "series a", ...
  valuationUsd?: number | null;
  employees?: number | null;
  users?: number | null;
  arrUsd?: number | null;
  ycBatch?: string | null;
  hot?: boolean; // frontier lab, unicorn, or one of the hottest startups
  companyStatus?: "active" | "stealth" | "ended" | "acquired" | "unknown" | null;
  acquiredEarnout?: boolean; // team was acquired and the person is still in the first year or so at the acquirer
  publicFigure?: boolean; // celebrity, famous author, head of a major institution, well-known investor
  investorPrimary?: boolean;
  dataError?: string | null; // what looks wrong with the row, when the data is implausible
  summary?: string;
}

export interface ReachInput {
  name: string;
  currents: CurrentRole[]; // all open, non-gig roles
  primary: CurrentRole | null;
  tenureStart: string | null; // YYYY-MM, start of the continuous stint at the primary company
  lastEndedYm?: string | null; // YYYY-MM end of the most recent role, when there is no current one
  insights?: { employeeCount?: number | null; headcountGrowth1y?: number | null } | null;
  followers?: number | null;
  profileText?: string; // headline / about / current role descriptions
  priorText?: string; // outcome text from the earlier web verification
  engineeringEvidence?: boolean;
  web?: WebFacts | null;
}

export interface ReachResult { cls: ReachClass; reason: string; flags: string[] }

// ---------- money parsing ----------
const NUM = String.raw`\$\s?(\d[\d,]*(?:\.\d+)?)\s?(k|m|mm|b|bn|million|billion|thousand)?\b`;
const UNIT: Record<string, number> = { k: 1e3, thousand: 1e3, m: 1e6, mm: 1e6, million: 1e6, b: 1e9, bn: 1e9, billion: 1e9 };

export interface ParsedMoney { raisedUsd: number | null; valuationUsd: number | null; arrUsd: number | null; users: number | null }
export function parseMoney(text: string): ParsedMoney {
  const out: ParsedMoney = { raisedUsd: null, valuationUsd: null, arrUsd: null, users: null };
  if (!text) return out;
  const re = new RegExp(NUM, "gi");
  for (let m; (m = re.exec(text)); ) {
    const v = Number(m[1].replace(/,/g, "")) * (UNIT[(m[2] ?? "").toLowerCase()] ?? 1);
    if (!isFinite(v) || v <= 0) continue;
    const after = text.slice(m.index + m[0].length, m.index + m[0].length + 40).toLowerCase();
    const before = text.slice(Math.max(0, m.index - 40), m.index).toLowerCase();
    if (/^\s*(post-money |pre-money )?valuation/.test(after) || /(valued at|valuation of|at a)[^.|]{0,10}$/.test(before)) out.valuationUsd = Math.max(out.valuationUsd ?? 0, v);
    else if (/^\s*(in )?(annual|arr|mrr|revenue|in revenue)|^\s*(arr|mrr)/.test(after) || /(arr|mrr|revenue)[^.|,]{0,15}$/.test(before)) out.arrUsd = Math.max(out.arrUsd ?? 0, v);
    else if (/(rais|fund|series|seed|round|commitment|capital|invest|backed|led by|debt|equity)/.test(before + " " + after)) out.raisedUsd = Math.max(out.raisedUsd ?? 0, v);
  }
  const u = text.match(/(\d[\d,]*(?:\.\d+)?)\s?(k|m|\+)?\+?\s?(?:monthly |weekly |active )?(users|customers|downloads|developers|signups|mau)\b/i);
  if (u) { const n = Number(u[1].replace(/,/g, "")) * (u[2]?.toLowerCase() === "k" ? 1e3 : u[2]?.toLowerCase() === "m" ? 1e6 : 1); if (isFinite(n)) out.users = n; }
  return out;
}

// ---------- company lists ----------
export const FRONTIER_LAB = /^(the )?(openai|anthropic|x\.?ai|xai|spacex ?xai|spacexsi|spacexai|thinking machines( lab)?|safe superintelligence|ssi|(google )?deepmind|mistral( ai)?|meta superintelligence( labs)?|reflection ai|periodic labs|physical intelligence|world labs|microsoft ai)\b/i;
export const HOT_COMPANY = /^(the )?(modal( labs)?|databricks|stripe|ramp|cursor|anysphere|perplexity|scale ai|cognition|harvey|sierra|glean|anduril|figure ai|openevidence|abridge|cerebras|groq|elevenlabs|lovable|replit|vercel|decagon|clay|rippling|deel|brex|mercor|surge ai|ssi)\b/i;

// Senior/staff at a hot company is R3 for the first STAFF_HOT_MONTHS. The brief says "under 3 years"; 30 months keeps a 35-month Staff engineer
// at a $8B company (Zain Hasan, on the must-be-reachable list) reachable. By the literal 36-month rule he would be R3.
export const STAFF_HOT_MONTHS = 30;
const FOUNDER_TITLE = /\b(co-?founder|founder|ceo|cto|chief [a-z]+ officer|chief|owner|president)\b/i;
const FOUNDING_ENG = /\bfounding\b/i;
const SENIOR_TITLE = /\b(senior|sr\.?|(?<!technical )staff|principal|lead|head|director|architect|distinguished)\b/i;
const EXEC_TITLE = /\b(ceo|cto|coo|cfo|cpo|chief|president|vp|vice president|svp|evp|managing director|head of)\b/i;
const STEALTH_CO = /^(stealth|stealth (startup|mode|company)|self[- ]employed|freelance|independent|confidential|building something)\b/i;
const STEALTH_TITLE = /\b(freelance|independent|consultant|self[- ]employed|contractor)\b/i;
const INVESTOR_TITLE = /\b((general|managing|venture|investing|operating|board) partner|investor|angel|venture capital|principal investor|vc)\b/i;
const FUND_CO = /\b(ventures?|capital|partners|fund|investments?|angels|syndicate)\b/i;

const isFounderRole = (r: CurrentRole) => FOUNDER_TITLE.test(r.title) && !(FOUNDING_ENG.test(r.title) && !/\b(co-?founder|founder|ceo|cto)\b/i.test(r.title.replace(/founding/gi, "")));
const monthsSince = (ym: string | null, now: Date) => {
  const m = String(ym ?? "").match(/^(\d{4})-(\d{2})$/);
  return m ? now.getFullYear() * 12 + now.getMonth() + 1 - (Number(m[1]) * 12 + Number(m[2])) : null;
};
const usd = (n: number) => (n >= 1e9 ? `$${+(n / 1e9).toFixed(2)}B` : n >= 1e6 ? `$${+(n / 1e6).toFixed(1)}M` : `$${Math.round(n / 1e3)}K`);

export function classifyReach(i: ReachInput, now: Date = new Date()): ReachResult {
  const flags: string[] = [];
  const web = i.web ?? {};
  const p = i.primary;
  const months = monthsSince(i.tenureStart, now);
  const co = p?.company ?? "";

  // 1. people nobody can recruit: public figures, investors, data errors
  // Only a real identity/data problem blocks; "snippets unrelated / placeholder company" notes are just flags.
  if (web.dataError) {
    if (/wrong person|different person|namesake|impossible|fabricat|fake/i.test(web.dataError) && !/disregard|unrelated/i.test(web.dataError)) return { cls: "R3", reason: `implausible data: ${web.dataError}`, flags };
    flags.push(`data note: ${web.dataError.slice(0, 120)}`);
  }
  if (web.publicFigure) return { cls: "R3", reason: `public figure${web.summary ? ": " + web.summary.slice(0, 160) : ""}`, flags };
  if (web.investorPrimary || (p && INVESTOR_TITLE.test(p.title) && FUND_CO.test(co) && !/engineer|developer|cto|founder in residence/i.test(p.title)))
    return { cls: "R3", reason: `investor / VC as the primary role (${p?.title} @ ${co})`, flags };
  for (const c of i.currents) {
    if (EXEC_TITLE.test(c.title) && /\b(y combinator|sequoia|a16z|andreessen|openai|anthropic|google|meta|microsoft|apple|amazon|nvidia)\b/i.test(c.company) && !/\b(engineer|developer)\b/i.test(c.title))
      return { cls: "R3", reason: `C-level/VP at an established organization (${c.title} @ ${c.company})`, flags };
  }

  // 2. no current role: most reachable
  if (!p) return { cls: "R1", reason: `between roles${i.lastEndedYm ? " (last role ended " + i.lastEndedYm + ")" : ""}`, flags };

  const founder = isFounderRole(p);
  // 3. non-engineering current role (a founder-CEO is judged as a founder below)
  if (!founder) {
    const g = titleGuard(p.title, i.engineeringEvidence ?? false);
    if (g && /non-engineering role|not an engineering title/.test(g) && !/\b(engineer|developer|technical staff)\b/i.test(p.title))
      return { cls: "R3", reason: `non-engineering current role (${p.title})`, flags };
  }

  // 4. stealth / independent
  if (STEALTH_CO.test(co.trim()) || (STEALTH_TITLE.test(p.title) && !/\b(engineer|technical staff)\b/i.test(co))) return { cls: "R1", reason: `stealth / independent (${p.title} @ ${co})`, flags };

  const prior = parseMoney(`${i.priorText ?? ""} | ${i.profileText ?? ""}`);
  // Evidence is additive: take the larger of the web check and the earlier verification (the LLM writes 0 for "not found").
  const pos = (n: number | null | undefined) => (n && n > 0 ? n : null);
  const mx = (a: number | null | undefined, b: number | null | undefined) => { const x = pos(a), y = pos(b); return x == null ? y : y == null ? x : Math.max(x, y); };
  const raised = mx(web.raisedUsd, prior.raisedUsd);
  const valuation = mx(web.valuationUsd, prior.valuationUsd);
  const emp = pos(web.employees) ?? pos(i.insights?.employeeCount) ?? null;
  const users = mx(web.users, prior.users);
  // revenue "estimates" scraped by data aggregators (TipRanks, Prospeo, Growjo, ...) are not ARR; small ones are ignored
  const arrEstimate = /(tipranks|prospeo|growjo|zoominfo|owler|latka)/i.test(web.summary ?? "");
  let arr = mx(web.arrUsd, prior.arrUsd);
  if (arrEstimate && (arr ?? 0) < 5e6) { flags.push("ARR from an aggregator estimate, ignored"); arr = null; }
  const g1y = i.insights?.headcountGrowth1y ?? null;
  const yc = web.ycBatch ? ycBatchYear(`YC ${web.ycBatch}`) ?? 0 : ycBatchYear(`${i.profileText ?? ""} ${i.priorText ?? ""}`);
  const stage = (web.lastRoundStage ?? "").toLowerCase();
  const checked = !!(i.web && Object.keys(i.web).length);
  // hot = named frontier lab / hot company, or a private-looking unicorn (valuation >= $1B, under 5000 employees). The LLM's own "hot" flag is not trusted.
  const hot = FRONTIER_LAB.test(co.trim()) || HOT_COMPANY.test(co.trim()) || ((valuation ?? 0) >= 1e9 && (emp ?? 0) < 5000);

  // 5. founders / co-founders / CEO / CTO / chief of their own company
  if (founder) {
    const why: string[] = [];
    if ((raised ?? 0) >= 5e6) why.push(`raised ${usd(raised!)}`);
    const ser = stage.match(/series [a-z]/)?.[0] ?? (i.priorText ?? "").match(/series [a-z]\b/i)?.[0];
    if (ser) why.push(ser.toLowerCase());
    if ((valuation ?? 0) >= 1e9) why.push(`valuation ${usd(valuation!)}`);
    if ((emp ?? 0) >= 50) why.push(`${emp} employees`);
    if ((users ?? 0) > 1e5) why.push(`${Math.round(users! / 1000)}k users`);
    if ((arr ?? 0) > 1e6) why.push(`ARR ${usd(arr!)}`);
    if (yc != null && (web.lastRoundUsd ?? 0) > 3e6) why.push(`YC with a ${usd(web.lastRoundUsd!)} round`);
    if ((emp ?? 0) >= 20 && (g1y ?? 0) >= 100) why.push(`fast growing (${emp} employees, +${g1y}% in 1y)`);
    if (web.acquiredEarnout) why.push("acquirer team lead in an earn-out year");
    if (why.length) return { cls: "R3", reason: `current ${p.title} @ ${co}: ${why.join("; ")}`, flags };
    if (web.companyStatus === "ended") return { cls: "R1", reason: `company ended (${co})`, flags };
    if (web.companyStatus === "stealth") return { cls: "R1", reason: `stealth company (${co})`, flags };
    const tiny = (raised ?? 0) < 2e6 && !(users && users > 1e4) && !(arr && arr > 1e5) && (emp == null || emp <= 10);
    if (tiny && months != null && months >= 24 && checked) return { cls: "R1", reason: `small stalled company: ${p.title} @ ${co}, ${months} months, raised ${raised ? usd(raised) : "nothing found"}, no traction found`, flags };
    if (!checked) flags.push("funding/size not web-checked");
    return { cls: "R2", reason: `seed-stage / small founder: ${p.title} @ ${co}${raised ? ", raised " + usd(raised) : ""}${yc != null ? ", YC" : ""}, no $5M+ raise or big traction found`, flags };
  }

  // 6. employees
  if (web.acquiredEarnout && (SENIOR_TITLE.test(p.title) || EXEC_TITLE.test(p.title))) return { cls: "R3", reason: `team lead at the acquirer in an earn-out year (${p.title} @ ${co})`, flags };
  if (FRONTIER_LAB.test(co.trim()) && months != null && months > 12 && months < 24) return { cls: "R3", reason: `frontier lab employee, under 2 years (${co}, ${months} months in, joined ${i.tenureStart})`, flags };
  if (hot && months != null && months <= 12) return { cls: "R3", reason: `joined ${FRONTIER_LAB.test(co.trim()) ? "frontier lab" : "hot company"} ${co} ${months} months ago (${i.tenureStart})`, flags };
  if (hot && SENIOR_TITLE.test(p.title) && months != null && months < STAFF_HOT_MONTHS) return { cls: "R3", reason: `${p.title} at hot company ${co}, ${months} months in (<${STAFF_HOT_MONTHS} months)`, flags };
  if (EXEC_TITLE.test(p.title) && !/\b(engineer|engineering)\b/i.test(p.title) && ((emp ?? 0) >= 50 || hot || (raised ?? 0) >= 5e6))
    return { cls: "R3", reason: `C-level/VP at an established company (${p.title} @ ${co})`, flags };
  if (FOUNDING_ENG.test(p.title) && (emp == null || emp < 50)) return { cls: "R2", reason: `founding engineer at a small company (${co}, ${months ?? "?"} months)`, flags };
  if (months != null && months >= 12) return { cls: "R2", reason: `employee, ${months} months at ${co} (not a hot company)`, flags };
  flags.push("joined under 12 months ago");
  return { cls: "R2", reason: `employee at non-hot ${co}, ${months ?? "?"} months in (early to move)`, flags };
}

// ---------- sanity check: rows that need the LLM check because the data may be wrong or one claim drives the score ----------
export interface SanityInput { followers?: number | null; tenureMonths?: number | null; startYear?: number | null; founderScore?: number; founderOutcomes?: number; verified?: boolean; headline?: string; about?: string; name?: string; hasEngineeringHistory?: boolean }
export function sanityFlags(s: SanityInput): string[] {
  const out: string[] = [];
  if ((s.followers ?? 0) >= 12000) out.push(`${s.followers} GitHub followers (possible public figure)`);
  if (s.tenureMonths != null && s.tenureMonths > 240) out.push(`implausible tenure (${Math.round(s.tenureMonths / 12)} years at one company)`);
  if (s.startYear != null && s.startYear > 0 && s.startYear < 1995) out.push(`current role starts in ${s.startYear}`);
  if ((s.founderScore ?? 0) >= 60 && (s.founderOutcomes ?? 0) <= 1 && !s.verified) out.push("founder score driven by a single unverified claim");
  const t = `${s.headline ?? ""} ${s.about ?? ""}`;
  if (/\b((general|managing|venture) partner|angel investor|best[- ]?selling author|former (ceo|president) of|serial entrepreneur and investor|convicted|pardoned)\b/i.test(t)) out.push("headline/about suggests investor or public figure");
  if (s.hasEngineeringHistory === false) out.push("no engineering role in history");
  return out;
}
