import dotenv from "dotenv"; // Corrected dotenv import
dotenv.config(); // Load environment variables at the very top

// It's a good practice to load environment variables from a .env file for local development
// The lines below can be removed or kept commented as dotenv is now configured above
// import *dotenv* from 'dotenv';
// dotenv.config();

import { Collection } from "mongodb";
import { UserData } from "../../../types.js";
import { isLinkedInDomain } from "../../../utils/prime-scraper-api-utils.js";
import { DbGraphUser, GraphUser } from "../../types.js";
import openai from "../openai.js";
import { createLimiter, fetchWithRetry } from "../../../utils/limiter.js";
import { parseLinkedInSnippet, snippetLocationMismatch } from "./linkedin-snippet.js";
import { ExaBudgetError, exaPeople, exaProfileByUrl, exaSnippet, exaToLinkedInProfile, nameAgrees } from "../../../utils/exa.js";
import { recordRapid, recordSerper } from "../../../utils/usage.js";

// If you are in an environment where fetch is not globally available (e.g., older Node.js versions),
// you might need to import it:
// import fetch from 'node-fetch';

// Types for the Fresh LinkedIn Profile Data API (rapidapi.com/freshdata-freshdata-default/api/fresh-linkedin-profile-data)
interface LinkedInEducation {
  school: string;
  degree: string;
  field_of_study: string;
  date_range: string;
  start_year: string;
  end_year: string;
}

interface LinkedInExperience {
  company: string;
  title: string;
  location: string;
  description: string;
  date_range: string;
  duration: string;
  start_month: number;
  start_year: number;
  end_month: number | string;
  end_year: number | string;
  is_current: boolean;
  job_type: string;
  company_linkedin_url?: string;
}

export interface CompanyInsights {
  companyName: string;
  employeeCount: number | null;
  headcountGrowth6m: number | null;
  headcountGrowth1y: number | null;
  foundedYear: number | null;
  linkedinUrl: string;
}

export interface LinkedInProfile {
  full_name: string;
  headline: string;
  about: string | null;
  city: string;
  country: string;
  location: string;
  company: string;
  company_industry: string;
  experiences: LinkedInExperience[];
  educations: LinkedInEducation[];
}

const RAPIDAPI_HOST = "fresh-linkedin-profile-data.p.rapidapi.com";

export class RapidAPICreditsExhaustedError extends Error {
  constructor(status: number, body: string) {
    super(`RapidAPI credits exhausted (HTTP ${status}): ${body}`);
    this.name = "RapidAPICreditsExhaustedError";
  }
}

export async function fetchLinkedInData(
  user: GraphUser,
  usersCol?: Collection<DbGraphUser>,
  options: { skipCompanyInsights?: boolean } = {}
) {
  console.log(`[${user.login}] Attempting to find LinkedIn URL...`);

  // First try to find LinkedIn URL in profile data
  const linkedinUrl = findLinkedInUrlInProfileData(user);
  console.log(`[${user.login}] linkedinUrl from profile data:`, linkedinUrl);

  // If not found in profile data, try Brave search with optimized query
  if (!linkedinUrl) {
    console.log(`[${user.login}] Generating optimized search query...`);
    const optimizedQuery = await generateOptimizedSearchQuery(user);
    console.log(`[${user.login}] Optimized query:`, optimizedQuery);

    if (!optimizedQuery || optimizedQuery.toUpperCase() === "SKIP") {
      console.log(
        `[${user.login}] Not enough identifying info to search for LinkedIn. Skipping.`
      );
    } else {
      const hit = await fetchLinkedInSearchHit(user, optimizedQuery);
      const searchedLinkedinUrl = hit?.url ?? null;
      if (hit) user.linkedinSnippet = parseLinkedInSnippet(hit.snippet, hit.title);
      if (searchedLinkedinUrl) {
        user.linkedinUrl = searchedLinkedinUrl;
        console.log(
          `[${user.login}] Found LinkedIn URL via search: ${searchedLinkedinUrl}`
        );
      } else {
        console.log(`[${user.login}] Could not find LinkedIn URL.`);
      }
    }
  } else {
    user.linkedinUrl = linkedinUrl;
    console.log(
      `[${user.login}] Found LinkedIn URL in profile data: ${linkedinUrl}`
    );
    // Free snippet (location/company/education) for ~$0.001, before paying 2 credits for the full profile
    const slug = linkedinUrl.match(/linkedin\.com\/in\/([^/?#]+)/i)?.[1];
    if (slug && !user.linkedinExperience && !user.linkedinSnippet) {
      const hit = await fetchLinkedInSearchHit(user, decodeURIComponent(slug));
      if (hit && hit.url.toLowerCase().includes(slug.toLowerCase().replace(/\/$/, ""))) {
        user.linkedinSnippet = parseLinkedInSnippet(hit.snippet, hit.title);
      }
    }
  }

  // A snippet that already shows a different city saves the paid profile lookup (the hard filter would drop it anyway)
  if (!user.linkedinExperience && snippetLocationMismatch(user.linkedinSnippet?.location)) {
    console.log(`[${user.login}] Snippet location "${user.linkedinSnippet?.location}" is outside NYC/SF: skipping LinkedIn lookup.`);
    return;
  }

  if (user.linkedinUrl && !user.linkedinExperience) {
    console.log(`[${user.login}] Fetching LinkedIn experience...`);
    // LINKEDIN_VIA_EXA: Exa work + education history first (about $0.007 per profile instead of 2 RapidAPI credits);
    // RapidAPI only when Exa cannot find the profile or the data is too thin for the hard filters.
    let viaExa: any = null;
    if (process.env.LINKEDIN_VIA_EXA && process.env.EXA_API_KEY && user.name) {
      try {
        const p = await exaProfileByUrl(user.name, user.linkedinUrl);
        if (p && p.work.some((w) => w.from) && p.education.length) viaExa = exaToLinkedInProfile(p);
      } catch (e: any) {
        if (e instanceof ExaBudgetError) throw new RapidAPICreditsExhaustedError(402, e.message);
      }
    }
    if (viaExa) (user as any).linkedinSource = "exa";
    const linkedinExperience = viaExa ?? (await fetchLinkedInExperienceViaRapidAPI(
      user.linkedinUrl
    ));
    user.linkedinExperience = linkedinExperience;
    // RapidAPI could not read the profile (invalid / missing URL): Exa's structured history still lets the hard filters run
    if (!linkedinExperience && process.env.EXA_API_KEY && user.name) {
      try {
        const viaExa = await exaProfileByUrl(user.name, user.linkedinUrl);
        if (viaExa) {
          user.linkedinExperience = exaToLinkedInProfile(viaExa);
          console.log(`[${user.login}] RapidAPI failed; using Exa work history for ${user.linkedinUrl}`);
        }
      } catch (e: any) {
        if (e instanceof ExaBudgetError) throw new RapidAPICreditsExhaustedError(402, e.message);
      }
    }

    // Verify the LinkedIn profile matches the GitHub user
    // A URL on the person's own GitHub profile is authoritative; only verify URLs found by search
    if (user.linkedinExperience && !linkedinUrl && !(await verifyLinkedInMatch(user, user.linkedinExperience))) {
      console.log(
        `[${user.login}] LinkedIn profile mismatch detected - discarding LinkedIn data.`
      );
      user.linkedinUrl = null;
      user.linkedinExperience = null;
    }
  }

  if (user.linkedinExperience && !user.linkedinExperienceSummary) {
    console.log(`[${user.login}] Generating LinkedIn experience summary...`);
    const linkedinExperienceSummary = await generateLinkedInExperienceSummary(
      user.linkedinExperience
    );
    user.linkedinExperienceSummary = linkedinExperienceSummary;
  }

  // Company insights cost 2 RapidAPI credits: callers fetch them only after the hard filters pass
  if (!options.skipCompanyInsights && user.linkedinExperience && !user.currentCompanyInsights) {
    const companyInsights = await fetchCurrentEmployerInsights(user, usersCol);
    user.currentCompanyInsights = companyInsights;
  }
}

// Fresh LinkedIn Profile Data API (rate limit is low: shared limiter, 429 backs off)
const rapidLimiter = createLimiter(2, 300);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// GET against the RapidAPI host. 429 backs off 20s and retries; 402 / exhausted quota throws.
async function rapidGet(pathAndQuery: string): Promise<any | null> {
  const apiKey = process.env.RAPIDAPI_KEY;
  if (!apiKey) {
    console.error("Error: RAPIDAPI_KEY is not set.");
    return null;
  }
  return rapidLimiter(async () => {
    for (let attempt = 1; attempt <= 5; attempt++) {
      let response: Response;
      try {
        response = await fetch("https://" + RAPIDAPI_HOST + pathAndQuery, {
          headers: { "x-rapidapi-key": apiKey, "x-rapidapi-host": RAPIDAPI_HOST },
          signal: AbortSignal.timeout(45000),
        });
      } catch (error: any) {
        if (attempt === 5) throw new Error("LinkedIn fetch failed: " + (error?.message || error));
        await sleep(5000);
        continue;
      }
      recordRapid(response.headers, pathAndQuery.split("?")[0]);
      if (response.ok) return response.json();
      const body = await response.text();
      // Quota, billing and access errors stop the whole run instead of being retried into a wall.
      if (response.status === 402 || response.status === 403) throw new RapidAPICreditsExhaustedError(response.status, body);
      if (response.status === 429) {
        if (/quota|exceeded the (monthly|daily)|upgrade|billing|credits/i.test(body)) throw new RapidAPICreditsExhaustedError(429, body);
        if (attempt === 5) throw new RapidAPICreditsExhaustedError(429, "still rate limited after 5 backoffs: " + body.slice(0, 200));
        await sleep(20000);
        continue;
      }
      if (response.status >= 500 && attempt < 5) {
        await sleep(5000);
        continue;
      }
      console.error("RapidAPI " + pathAndQuery.split("?")[0] + " failed: " + response.status + " " + body.slice(0, 200));
      return null;
    }
    return null;
  });
}

export async function fetchLinkedInExperienceViaRapidAPI(
  url: string
): Promise<LinkedInProfile | null> {
  const json = await rapidGet(
    "/enrich-lead?linkedin_url=" + encodeURIComponent(url) +
      "&include_skills=false&include_certifications=false&include_publications=false&include_honors=false&include_volunteers=false&include_projects=false&include_patents=false&include_courses=false&include_organizations=false&include_profile_status=false&include_company_public_url=true"
  );
  const d = json?.data;
  if (!d) return null;
  return {
    full_name: d.full_name || "",
    headline: d.headline || "",
    about: d.about || null,
    city: d.city || "",
    country: d.country || "",
    location: d.location || "",
    company: d.company || "",
    company_industry: d.company_industry || "",
    experiences: (d.experiences || []).map((e: any) => ({
      company: e.company || "",
      title: e.title || "",
      location: e.location || "",
      description: e.description || "",
      date_range: e.date_range || "",
      duration: e.duration || "",
      start_month: e.start_month || 0,
      start_year: e.start_year || 0,
      end_month: e.end_month || "",
      end_year: e.end_year || "",
      is_current: e.is_current || false,
      job_type: e.job_type || "",
      company_linkedin_url: e.company_linkedin_url || undefined,
    })),
    educations: (d.educations || []).map((e: any) => ({
      school: e.school || "",
      degree: e.degree || "",
      field_of_study: e.field_of_study || "",
      date_range: e.date_range || "",
      start_year: e.start_year || "",
      end_year: e.end_year || "",
    })),
  };
}


// --- Company Insights ---

export const FOUNDER_TITLE_KEYWORDS = [
  "founder",
  "co-founder",
  "cofounder",
  "ceo",
  "cto",
  "cpo",
  "coo",
  "owner",
  "building something new",
];

async function fetchCompanyByLinkedInUrl(
  companyLinkedinUrl: string
): Promise<{ companyId: string; companyName: string } | null> {
  const json = await rapidGet("/get-company-by-linkedinurl?linkedin_url=" + encodeURIComponent(companyLinkedinUrl));
  const data = json?.data;
  if (!data?.company_id) return null;
  return { companyId: data.company_id, companyName: data.company_name || "" };
}

async function fetchCompanyInsightsById(
  companyId: string
): Promise<{ employeeCount: number | null; headcountGrowth6m: number | null; headcountGrowth1y: number | null; foundedYear: number | null } | null> {
  const data = (await rapidGet("/get-company-insights?company_id=" + encodeURIComponent(companyId)))?.data;
  if (!data) return null;
  // Parse percentage strings like "133%" to numbers
  const parseGrowth = (val: string | undefined): number | null => {
    if (!val) return null;
    const num = parseInt(val.replace("%", ""), 10);
    return isNaN(num) ? null : num;
  };
  return {
    employeeCount: data.total_employees ?? null,
    headcountGrowth6m: parseGrowth(data.headcount_growth?.["6m"]),
    headcountGrowth1y: parseGrowth(data.headcount_growth?.["1y"]),
    foundedYear: data.founded_on?.year ?? null,
  };
}


export async function fetchCurrentEmployerInsights(
  user: Pick<GraphUser, "login" | "linkedinExperience">,
  usersCol?: Collection<DbGraphUser>
): Promise<CompanyInsights | null> {
  if (!user.linkedinExperience?.experiences) return null;

  // Find current role
  const currentExp = user.linkedinExperience.experiences.find(
    (e) => e.is_current
  );
  if (!currentExp) return null;

  // Skip "Stealth" companies
  const companyLower = currentExp.company.toLowerCase().trim();
  if (companyLower === "stealth" || companyLower.startsWith("stealth ")) {
    console.log(
      `[${user.login}] Skipping company insights for stealth company`
    );
    return null;
  }

  // Need company LinkedIn URL to fetch insights
  if (!currentExp.company_linkedin_url) {
    console.log(
      `[${user.login}] No company LinkedIn URL for ${currentExp.company}`
    );
    return null;
  }

  // Check if another user already has insights for this company
  if (usersCol) {
    const existing = await usersCol.findOne(
      { "currentCompanyInsights.linkedinUrl": currentExp.company_linkedin_url } as any,
      { projection: { currentCompanyInsights: 1 } }
    );
    if (existing?.currentCompanyInsights) {
      console.log(
        `[${user.login}] Reusing cached company insights for ${existing.currentCompanyInsights.companyName} from DB`
      );
      return existing.currentCompanyInsights;
    }
  }

  console.log(
    `[${user.login}] Fetching company insights for ${currentExp.company} (${currentExp.title})...`
  );

  // Step 1: Get company ID
  const companyInfo = await fetchCompanyByLinkedInUrl(
    currentExp.company_linkedin_url
  );
  if (!companyInfo) return null;

  // Step 2: Get company insights
  const insights = await fetchCompanyInsightsById(companyInfo.companyId);
  if (!insights) return null;

  // Use API founded year, or fall back to founder's start year at the company
  const foundedYear = insights.foundedYear ?? (currentExp.start_year || null);

  const result: CompanyInsights = {
    companyName: companyInfo.companyName || currentExp.company,
    employeeCount: insights.employeeCount,
    headcountGrowth6m: insights.headcountGrowth6m,
    headcountGrowth1y: insights.headcountGrowth1y,
    foundedYear,
    linkedinUrl: currentExp.company_linkedin_url,
  };

  console.log(
    `[${user.login}] Company insights for ${result.companyName}: ${result.employeeCount} employees, 6m growth: ${result.headcountGrowth6m}%, 1y growth: ${result.headcountGrowth1y}%, founded: ${result.foundedYear}`
  );

  return result;
}

// Finds a LinkedIn profile URL by web search. Serper (Google) when SERPER_API_KEY is set, else Brave.
// Calls are serialized with a small gap to stay under both providers' rate limits.
const searchLimiter = createLimiter(1, 400);

export interface LinkedInSearchHit {
  url: string;
  title?: string;
  snippet?: string;
}

// Serper credits are gone for good once it answers 400 "Not enough credits": switch to Exa for the rest of the run.
let serperDead = process.env.SEARCH_PROVIDER === "exa";

async function exaLinkedInHit(user: UserData, terms: string): Promise<LinkedInSearchHit | null> {
  const wanted = user.name || terms.split(/\s+/).slice(0, 2).join(" ");
  const people = await exaPeople(terms, 5);
  const hit = people.find((p) => nameAgrees(p.name, wanted));
  return hit ? { url: hit.url, title: hit.name, snippet: exaSnippet(hit) } : null;
}

export async function fetchLinkedInSearchHit(
  user: UserData,
  optimizedQuery?: string
): Promise<LinkedInSearchHit | null> {
  const terms = optimizedQuery || (user.name || user.login) + " Software Engineer";
  const q = "site:linkedin.com/in/ " + terms;
  return searchLimiter(async () => {
    try {
      if (serperDead && process.env.EXA_API_KEY) return await exaLinkedInHit(user, terms);
      let hits: LinkedInSearchHit[] = [];
      if (process.env.SERPER_API_KEY && !serperDead) {
        recordSerper();
        const res = await fetchWithRetry("https://google.serper.dev/search", {
          method: "POST",
          headers: { "X-API-KEY": process.env.SERPER_API_KEY, "Content-Type": "application/json" },
          body: JSON.stringify({ q, num: 5 }),
        });
        if (res.status === 400 && /not enough credits/i.test(await res.clone().text())) {
          console.warn("Serper is out of credits: switching LinkedIn lookups to Exa for this run.");
          serperDead = true;
          if (process.env.EXA_API_KEY) return await exaLinkedInHit(user, terms);
          return null;
        }
        hits = (((await res.json()) as any).organic ?? []).map((r: any) => ({ url: r.link, title: r.title, snippet: r.snippet }));
      } else if (process.env.BRAVE_API_KEY) {
        const res = await fetchWithRetry(
          "https://api.search.brave.com/res/v1/web/search?q=" + encodeURIComponent(q) + "&count=5",
          { headers: { Accept: "application/json", "X-Subscription-Token": process.env.BRAVE_API_KEY } }
        );
        hits = (((await res.json()) as any).web?.results ?? []).map((r: any) => ({ url: r.url, title: r.title, snippet: r.description }));
      } else {
        console.error("Set SERPER_API_KEY, EXA_API_KEY or BRAVE_API_KEY to search for LinkedIn profiles.");
        return null;
      }
      const hit = hits.find((h) => h.url?.includes("linkedin.com/in/"));
      return hit ? { ...hit, url: hit.url.split("?")[0] } : null;
    } catch (error: any) {
      // Stops the whole run like a RapidAPI quota error (the scraper exits gracefully)
      if (error instanceof ExaBudgetError) throw new RapidAPICreditsExhaustedError(402, error.message);
      console.error("LinkedIn search failed for " + user.login + ": " + error.message);
      return null;
    }
  });
}

export async function fetchLinkedInProfileUsingSearch(user: UserData, optimizedQuery?: string): Promise<string | null> {
  return (await fetchLinkedInSearchHit(user, optimizedQuery))?.url ?? null;
}

export async function generateLinkedInExperienceSummary(
  profile: LinkedInProfile
): Promise<string | null> {
  if (!profile) return null;

  let summary = "";

  if (profile.headline) {
    summary += `Headline: ${profile.headline}\n`;
  }
  if (profile.about) {
    summary += `About: ${profile.about.slice(0, 500)}\n`;
  }

  // Education
  if (profile.educations && profile.educations.length > 0) {
    summary += "\nEducation:\n";
    for (const edu of profile.educations) {
      const parts = [edu.degree, edu.field_of_study].filter(Boolean);
      summary += `- ${edu.school}${parts.length > 0 ? ` (${parts.join(", ")})` : ""}`;
      if (edu.date_range) summary += ` ${edu.date_range}`;
      summary += "\n";
    }
  }

  // Experiences (most recent first, already sorted by API)
  if (profile.experiences && profile.experiences.length > 0) {
    summary += "\nExperience:\n";
    for (const exp of profile.experiences) {
      summary += `- ${exp.title} at ${exp.company}`;
      if (exp.date_range) summary += ` (${exp.date_range})`;
      if (exp.duration) summary += ` [${exp.duration}]`;
      summary += "\n";
      if (exp.location) summary += `  Location: ${exp.location}\n`;
      if (exp.description) {
        summary += `  ${exp.description.replace(/\n+/g, " ").slice(0, 300)}\n`;
      }
    }
  }

  return summary.trim() || null;
}

export async function generateOptimizedSearchQuery(
  user: UserData
): Promise<string> {
  // Get recent repositories if available
  const recentRepos =
    (user.recentRepositories ?? (user as any).recentRepos)
      ?.slice(0, 3)
      .map((repo: { name: string; description?: string }) =>
        repo.description ? `${repo.name} (${repo.description.slice(0, 60)})` : repo.name
      )
      .join(", ") || "Not provided";

  // Extract a snippet of website content if available (just text, strip HTML)
  const websiteSnippet = (user as any).websiteContent
    ? (user as any).websiteContent
        .replace(/<[^>]*>/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .substring(0, 300)
    : "Not available";

  const prompt = `You are a skilled detective specializing in finding people's LinkedIn profiles. Your task is to either craft the perfect search query or decide to SKIP if there's not enough info.

You have access to various clues about the person:
- Their GitHub username and display name
- Their email address (which might contain their full name)
- Their bio and social media presence (including X/Twitter bio)
- Their current company
- Their personal website content (snippet)
- Their recent repositories: ${recentRepos}

CRITICAL: WHEN TO SKIP
If you cannot determine enough identifying information to reliably find the RIGHT person, output SKIP. Specifically:
- If you only have a first name (e.g. "Dan", "ben", "killian") with NO company and NO last name from any source -> SKIP
- If the GitHub display name is clearly just a username/handle (e.g. "ottomated", "kdrag0n") with no real name anywhere -> SKIP
- A first name ALONE (without last name) is searchable ONLY if you also have a specific company name (e.g. "Jason" + "Cursor" + "Skiff" is unique enough)

RULES FOR QUERIES:
1. Keep the search query extremely concise - maximum 6 words
2. Prefer FULL NAME (first + last). Check ALL sources: GitHub name, X/Twitter display name, email (firstname.lastname@), bio, website content
3. ALWAYS prefer "Full Name + Current Company" over "Name + Software Engineer"
4. BEWARE: do NOT combine a first name with a company name if it looks like a person's name (e.g. "Jason" + company "Skiff" should NOT become "Jason Skiff")
5. Extract company names from bio, X bio, or company field (e.g. "@anysphere" -> "Cursor", "@vercel" -> "Vercel")
6. First name + specific company is OK if the combination is unique (e.g. "Jason Cursor Skiff CTO")
7. Only fall back to "Software Engineer" if there is truly no company info available
8. NEVER include open-source project names, library names, or GitHub repo names in the query (e.g. "htmx", "tRPC", "prisma"). Nobody puts these on their LinkedIn profile. Use the company they work at or "Software Engineer" instead.

Format your response exactly as:
REASONING: [Your detective work here]
QUERY: [Your 6-word-or-less search query, or SKIP]

Examples:

Case 1 (full name + company):
Clues:
- Name: Aman Karmani
- Bio: building Cursor @anysphere. full stack tinkerer and perf nerd. formerly vp of infra @github
- Company: @anysphere
REASONING: Full name available. Bio and company both mention Cursor/Anysphere.
QUERY: Aman Karmani Cursor VP

Case 2 (first name only + unique companies):
Clues:
- Name: Jason
- X Bio: building @cursor_ai, @NotionMail, founder/CTO @skiffprivacy
- Company: @anysphere
REASONING: Only first name, but X bio mentions Cursor and Skiff which are very specific. "Jason Cursor Skiff CTO" is unique enough.
QUERY: Jason Cursor Skiff CTO

Case 3 (first name only, no company -> SKIP):
Clues:
- Name: Dan
- X Bio: building things
- Company: Not provided
REASONING: Only a first name "Dan" with no company or last name from any source. Too generic to search.
QUERY: SKIP

Case 4 (no real name -> SKIP):
Clues:
- Name: ottomated
- X Bio: Not provided
- Company: Not provided
REASONING: "ottomated" is clearly a username, not a real name. No other identifying info available.
QUERY: SKIP

Case 5 (name from email):
Clues:
- Name: JannikSt
- Email: info@jannik-straube.de
- Bio: Software Engineer
REASONING: Extract full name from email domain/local part. "Jannik Straube" is a full name.
QUERY: Jannik Straube Software Engineer

Current Case:
Clues:
- GitHub Display Name: ${user.name || user.login}
- X/Twitter Display Name: ${user.xName || "Not provided"}
- Email: ${user.email || "Not provided"}
- Bio: ${user.bio || "Not provided"}
- Company: ${user.company || "Not provided"}
- X Bio: ${user.xBio || "Not provided"}
- Website Content: ${websiteSnippet}
- Recent Repos: ${recentRepos}

What's your solution, detective? Format response exactly as:
REASONING: [Your detective work here]
QUERY: [Your 6-word-or-less search query, or SKIP]`;

  try {
    const response = await openai.chat.completions.create({
      model: "gpt-4o-mini",
      messages: [{ role: "user", content: prompt }],
    });

    const result = response.choices[0]?.message?.content?.trim() || "";
    // Extract just the query part, ignoring the reasoning
    const queryMatch = result.match(/QUERY:\s*(.+)/i);
    const query = queryMatch ? queryMatch[1].trim() : "";
    return query.toUpperCase() === "SKIP" ? "" : query;
  } catch (error) {
    console.error("Error generating optimized search query:", error);
    return "";
  }
}

export function findLinkedInUrlInProfileData(user: UserData): string | null {
  // Check linkedinUrl from GitHub social accounts (most reliable source)
  if ((user as any).linkedinUrl && isLinkedInDomain((user as any).linkedinUrl)) {
    return (user as any).linkedinUrl;
  }

  // Check blog field
  if (user.blog && isLinkedInDomain(user.blog)) {
    return user.blog;
  }

  const linkedinPatterns = [
    /https?:\/\/(?:www\.)?linkedin\.com\/in\/[a-zA-Z0-9-]+/g,
    /https?:\/\/(?:www\.)?linkedin\.com\/profile\/[a-zA-Z0-9-]+/g,
    /https?:\/\/lnkd\.in\/[a-zA-Z0-9-]+/g,
  ];

  // Check profile readme for LinkedIn URLs
  for (const source of [user.profileReadme, (user as any).websiteContent]) {
    if (source) {
      for (const pattern of linkedinPatterns) {
        pattern.lastIndex = 0;
        const matches = source.match(pattern);
        if (matches && matches.length > 0) {
          return matches[0].split("?")[0];
        }
      }
    }
  }

  return null;
}

/**
 * Verify that a fetched LinkedIn profile actually matches the GitHub user.
 * Uses LLM verification when available data allows it, with string-matching fallbacks.
 * Returns true if the profile seems correct, false if it's likely a different person.
 */
async function verifyLinkedInMatch(
  user: GraphUser,
  linkedin: LinkedInProfile
): Promise<boolean> {
  const githubName = user.name?.toLowerCase().trim();
  const linkedinName = linkedin.full_name?.toLowerCase().trim();

  // Quick reject: if both have full names and first names don't match at all
  const githubFirstName = githubName?.split(/\s+/)[0];
  const linkedinFirstName = linkedinName?.split(/\s+/)[0];
  if (
    githubFirstName && linkedinFirstName &&
    githubFirstName.length > 2 && linkedinFirstName.length > 2 &&
    githubName?.includes(" ") && linkedinName?.includes(" ") &&
    githubFirstName !== linkedinFirstName &&
    !githubFirstName.startsWith(linkedinFirstName) &&
    !linkedinFirstName.startsWith(githubFirstName)
  ) {
    console.log(
      `[${user.login}] LinkedIn verification FAILED: first name mismatch (GitHub: "${githubName}" vs LinkedIn: "${linkedinName}")`
    );
    return false;
  }

  // LLM-based verification: compare GitHub and LinkedIn profiles holistically
  // This catches cases where two people share the same name (e.g. "Georg Meinhardt")
  try {
    const githubClues = [
      user.name ? `Name: ${user.name}` : null,
      user.bio ? `Bio: ${user.bio}` : null,
      user.company ? `Company: ${user.company}` : null,
      user.location ? `Location: ${user.location}` : null,
      user.xBio ? `X/Twitter Bio: ${user.xBio}` : null,
      user.recentRepositories?.slice(0, 3).map(
        (r) => `Repo: ${r.name}${r.description ? ` - ${r.description.slice(0, 80)}` : ""} [${r.language || "?"}]`
      ).join("\n"),
    ].filter(Boolean).join("\n");

    const linkedinClues = [
      `Name: ${linkedin.full_name}`,
      linkedin.headline ? `Headline: ${linkedin.headline}` : null,
      linkedin.location ? `Location: ${linkedin.location}` : null,
      linkedin.company ? `Current Company: ${linkedin.company}` : null,
      linkedin.experiences?.slice(0, 3).map(
        (e) => `Experience: ${e.title} at ${e.company}${e.date_range ? ` (${e.date_range})` : ""}`
      ).join("\n"),
      linkedin.educations?.slice(0, 2).map(
        (e) => `Education: ${e.school}${e.degree ? ` - ${e.degree}` : ""}`
      ).join("\n"),
    ].filter(Boolean).join("\n");

    const prompt = `Are these the same person? Answer YES or NO.

GitHub Profile:
${githubClues}

LinkedIn Profile:
${linkedinClues}

IMPORTANT: Only answer NO if there's strong evidence they are DIFFERENT people, such as:
- Completely different professional fields (e.g. software engineer vs test manager/consultant)
- Different countries with no overlap
- Clearly different career trajectories with zero company overlap

When in doubt, answer YES. Minor name spelling differences (e.g. "Ayush" vs "Aayush"), missing data, or simply not enough info to confirm should default to YES.

Answer exactly: YES or NO`;

    const response = await openai.chat.completions.create({
      model: "gpt-4o-mini",
      messages: [{ role: "user", content: prompt }],
      max_tokens: 10,
    });

    const answer = response.choices[0]?.message?.content?.trim().toUpperCase() || "";
    const isMatch = answer.startsWith("YES");

    if (!isMatch) {
      console.log(
        `[${user.login}] LinkedIn verification FAILED (LLM): GitHub "${user.name}" vs LinkedIn "${linkedin.full_name}" (${linkedin.headline || "no headline"})`
      );
    } else {
      console.log(
        `[${user.login}] LinkedIn verification passed (LLM): "${linkedin.full_name}"`
      );
    }

    return isMatch;
  } catch (error) {
    console.warn(`[${user.login}] LLM verification failed, falling back to string matching:`, error);
  }

  // Fallback: company string matching
  const githubCompany = user.company
    ?.replace(/^@/, "")
    .replace(/[^a-zA-Z0-9\s]/g, "")
    .toLowerCase()
    .trim();

  if (githubCompany && githubCompany.length > 2) {
    const linkedinCompanies = (linkedin.experiences || [])
      .map((e: any) => e.company?.toLowerCase().replace(/[^a-zA-Z0-9\s]/g, "").trim())
      .filter(Boolean);

    const companyMatch = linkedinCompanies.some(
      (c: string) => c.includes(githubCompany) || githubCompany.includes(c)
    );

    if (!companyMatch && linkedinCompanies.length > 0) {
      console.log(
        `[${user.login}] LinkedIn verification FAILED: company mismatch (GitHub: "${githubCompany}" vs LinkedIn: [${linkedinCompanies.slice(0, 5).join(", ")}])`
      );
      return false;
    }
  }

  return true;
}

// Removed example script execution block that was here
