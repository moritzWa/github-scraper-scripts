// Exa people search: LinkedIn URL + structured work/education history in one call (~$0.007 per search).
// Replaces the Serper LinkedIn lookup once Serper runs out of credits, and finds alumni of a given company.
import fs from "fs";

export interface ExaWork {
  title: string | null;
  company: string | null;
  from: string | null; // YYYY-MM-DD
  to: string | null; // null = current
  location: string | null;
}
export interface ExaPerson {
  url: string;
  name: string;
  location: string | null;
  work: ExaWork[];
  education: Array<{ school: string; degree: string | null }>;
}

const SPEND_FILE = "output/exa-spend.json";
export const exaSpend = { searches: 0, usd: 0 };
try {
  Object.assign(exaSpend, JSON.parse(fs.readFileSync(SPEND_FILE, "utf8")));
} catch {}

// Hard stop so a runaway loop cannot overspend the stream budget.
export class ExaBudgetError extends Error {}
const budget = () => Number(process.env.EXA_BUDGET_USD ?? 10);

export function parseExaResults(json: any): ExaPerson[] {
  return (json?.results ?? [])
    .filter((r: any) => /linkedin\.com\/in\//i.test(r.url ?? ""))
    .map((r: any) => {
      const p = r.entities?.[0]?.properties ?? {};
      return {
        url: String(r.url).replace(/\?.*$/, "").replace(/\/$/, ""),
        name: p.name ?? r.title ?? "",
        location: p.location ?? null,
        work: (p.workHistory ?? []).map((w: any) => ({
          title: w.title ?? null,
          company: w.company?.name ?? null,
          from: w.dates?.from ?? null,
          to: w.dates?.to ?? null,
          location: w.location ?? null,
        })),
        education: (p.educationHistory ?? []).map((e: any) => ({ school: e.institution?.name ?? "", degree: e.degree ?? null })),
      } as ExaPerson;
    });
}

// Every people result seen in this process, by LinkedIn slug: a profile found by name search is not searched again by URL
const seenBySlug = new Map<string, ExaPerson>();
const slugOf = (url: string) => url.match(/linkedin\.com\/in\/([^/?#]+)/i)?.[1]?.toLowerCase() ?? "";

export async function exaPeople(query: string, numResults = 10): Promise<ExaPerson[]> {
  if (exaSpend.usd >= budget()) throw new ExaBudgetError(`Exa budget $${budget()} reached (spent $${exaSpend.usd.toFixed(2)})`);
  const key = process.env.EXA_API_KEY;
  if (!key) throw new Error("EXA_API_KEY is not set");
  let lastErr: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch("https://api.exa.ai/search", {
        method: "POST",
        headers: { "x-api-key": key, "Content-Type": "application/json" },
        body: JSON.stringify({ query, category: "people", numResults }),
        signal: AbortSignal.timeout(45000),
      });
      if (res.status === 402 || res.status === 401 || res.status === 403) throw new ExaBudgetError(`Exa ${res.status}: ${(await res.text()).slice(0, 200)}`);
      if (res.status === 429 || res.status >= 500) {
        await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
        continue;
      }
      const json: any = await res.json();
      exaSpend.searches++;
      exaSpend.usd += json?.costDollars?.total ?? 0.007;
      fs.mkdirSync("output", { recursive: true });
      fs.writeFileSync(SPEND_FILE, JSON.stringify(exaSpend));
      const parsed = parseExaResults(json);
      for (const p of parsed) seenBySlug.set(slugOf(p.url), p);
      return parsed;
    } catch (e) {
      if (e instanceof ExaBudgetError) throw e;
      lastErr = e;
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
    }
  }
  throw lastErr;
}

// xAI is listed under several names after the SpaceX merger.
export const XAI_COMPANY = /^(x\.?ai( corp(oration)?)?|x ai|xai holdings?|spacex super ?intelligence|spacex ?ai|spacexsi|spacex xai)$/i;

// xAI was founded in March 2023; the older x.ai (a scheduling-assistant startup, 2014-2021) is a different company.
export const XAI_FOUNDED = "2023-03-01";

export function xaiStints(p: ExaPerson): ExaWork[] {
  return p.work.filter((w) => w.company && XAI_COMPANY.test(w.company.trim()) && (w.from ? w.from >= XAI_FOUNDED : !!w.to && w.to >= XAI_FOUNDED));
}

// Current when any xAI stint is open (to === null), ex when all stints have ended.
export function xaiStatus(p: ExaPerson): "current" | "ex" | null {
  const s = xaiStints(p);
  if (!s.length) return null;
  return s.some((w) => !w.to) ? "current" : "ex";
}

// A synthetic snippet in the LinkedIn search-result format, so the existing snippet parser and
// location prefilter work on Exa results.
export function exaSnippet(p: ExaPerson): string {
  const cur = p.work.find((w) => !w.to) ?? p.work[0];
  const parts = [
    cur?.title ? `${cur.title}` : "",
    cur?.company ? `Experience: ${cur.company}` : "",
    p.education[0]?.school ? `Education: ${p.education[0].school}` : "",
    p.location ? `Location: ${p.location}` : "",
  ].filter(Boolean);
  return parts.join(" · ");
}

const norm = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z ]/g, " ").replace(/\s+/g, " ").trim();

// The top people result counts only when its name agrees with the person we are looking up.
export function nameAgrees(resultName: string, wanted: string): boolean {
  const a = norm(resultName).split(" ").filter(Boolean);
  const b = norm(wanted).split(" ").filter(Boolean);
  if (a.length < 2 || b.length < 2) return false;
  const first = (x: string, y: string) => x === y || x.startsWith(y) || y.startsWith(x);
  return first(a[0], b[0]) && a[a.length - 1] === b[b.length - 1];
}

const monthParts = (d: string | null) => {
  const m = String(d ?? "").match(/^(\d{4})-(\d{2})/);
  return m ? { y: Number(m[1]), m: Number(m[2]) } : { y: 0, m: 0 };
};

// Shape of the RapidAPI LinkedIn profile used by the pipeline (src/graph-scraper/core/scraper-helpers/linkedin-research.ts).
// Exa has no job descriptions or education dates, so the hard filters fall back to estimates and flags.
export function exaToLinkedInProfile(p: ExaPerson): any {
  const cur = p.work.find((w) => !w.to);
  return {
    full_name: p.name,
    headline: cur ? `${cur.title ?? ""} at ${cur.company ?? ""}` : "",
    about: null,
    city: (p.location ?? "").split(",")[0],
    country: (p.location ?? "").split(",").pop()?.trim() ?? "",
    location: p.location ?? "",
    company: cur?.company ?? "",
    company_industry: "",
    experiences: p.work.map((w) => {
      const s = monthParts(w.from), e = monthParts(w.to);
      return {
        company: w.company ?? "", title: w.title ?? "", location: w.location ?? "", description: "",
        date_range: `${w.from?.slice(0, 7) ?? ""} - ${w.to?.slice(0, 7) ?? "Present"}`, duration: "",
        start_month: s.m, start_year: s.y, end_month: w.to ? e.m : "", end_year: w.to ? e.y : "", is_current: !w.to, job_type: "", company_linkedin_url: undefined,
      };
    }),
    educations: p.education.map((x) => ({ school: x.school, degree: x.degree ?? "", field_of_study: "", date_range: "", start_year: "", end_year: "" })),
  };
}

// Looks one LinkedIn profile up by name + URL slug (fallback when the RapidAPI enrich call fails).
export async function exaProfileByUrl(name: string, url: string): Promise<ExaPerson | null> {
  const slug = url.match(/linkedin\.com\/in\/([^/?#]+)/i)?.[1]?.toLowerCase();
  if (!slug) return null;
  const cached = seenBySlug.get(slug);
  if (cached) return cached;
  const people = await exaPeople(`${name} ${slug.replace(/-/g, " ")}`, 8);
  return people.find((p) => p.url.toLowerCase().includes("/in/" + slug)) ?? null;
}

export interface ExaWebResult {
  url: string;
  title: string;
}

// Plain web search (no people category), optionally restricted to domains. Same budget guard as exaPeople.
export async function exaWeb(query: string, opts: { includeDomains?: string[]; excludeDomains?: string[]; numResults?: number } = {}): Promise<ExaWebResult[]> {
  if (exaSpend.usd >= budget()) throw new ExaBudgetError(`Exa budget $${budget()} reached (spent $${exaSpend.usd.toFixed(2)})`);
  const key = process.env.EXA_API_KEY;
  if (!key) throw new Error("EXA_API_KEY is not set");
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch("https://api.exa.ai/search", {
        method: "POST",
        headers: { "x-api-key": key, "Content-Type": "application/json" },
        body: JSON.stringify({ query, numResults: opts.numResults ?? 5, ...(opts.includeDomains ? { includeDomains: opts.includeDomains } : {}), ...(opts.excludeDomains ? { excludeDomains: opts.excludeDomains } : {}) }),
        signal: AbortSignal.timeout(45000),
      });
      if (res.status === 402 || res.status === 401 || res.status === 403) throw new ExaBudgetError(`Exa ${res.status}: ${(await res.text()).slice(0, 200)}`);
      if (res.status === 429 || res.status >= 500) { await new Promise((r) => setTimeout(r, 2000 * (attempt + 1))); continue; }
      const json: any = await res.json();
      exaSpend.searches++;
      exaSpend.usd += json?.costDollars?.total ?? 0.007;
      fs.mkdirSync("output", { recursive: true });
      fs.writeFileSync(SPEND_FILE, JSON.stringify(exaSpend));
      return (json?.results ?? []).map((r: any) => ({ url: r.url, title: r.title ?? "" }));
    } catch (err) {
      if (err instanceof ExaBudgetError) throw err;
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
    }
  }
  return [];
}
