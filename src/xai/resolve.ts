// Resolves GitHub handles for LinkedIn-identified people. A handle is accepted only with evidence:
//   - the GitHub profile links the same LinkedIn slug (social account or website), or
//   - the full name agrees AND the bio/company/website mentions xAI or one of the person's employers.
// A bare name match is never accepted (it is listed as "unverified" instead). Never guess.
import { ProfileLite } from "../discovery/github.js";
import { linkedinSlug } from "../discovery/dedupe.js";
import { ExaPerson, nameAgrees, XAI_COMPANY } from "../utils/exa.js";

export const XAI_TEXT = /(^|[^A-Za-z])(xAI|x\.ai|@xai|xai-org|spacex ?super ?intelligence)(?![A-Za-z])/;
const GENERIC_EMPLOYER = /^(stealth.*|self[- ]employed|freelance.*|independent|confidential|various|consultant|intern|student|n\/a|none|university.*|college.*|the |inc\.?|llc|labs?)$/i;

// "Yuhuai(Tony) Wu" -> ["Yuhuai Wu", "Tony Wu"]
export function nameVariants(name: string): string[] {
  const nick = name.match(/\(([^)]+)\)/)?.[1]?.trim();
  const base = name.replace(/\([^)]*\)/g, " ").replace(/[|,].*$/, "").replace(/\s+/g, " ").trim();
  const parts = base.split(" ");
  const out = [base];
  if (nick && parts.length >= 2) out.push(`${nick} ${parts[parts.length - 1]}`);
  return [...new Set(out)];
}

// Words that appear in many employer names and prove nothing on their own.
export const WEAK_EMPLOYER_TOKEN = /^(technology|technologies|software|systems|group|solutions|services|company|corporation|holdings|research|global|digital|network|networks|international|university|college|institute|school|center|centre|laboratory|laboratories|national|engineering|science|sciences|georgia|california|stanford|berkeley|texas|michigan|illinois|washington|york|data|cloud|labs|media|capital|ventures|partners|consulting|health|group)$/i;

export function employerTokens(p: ExaPerson): string[] {
  const nameTokens = new Set(p.name.toLowerCase().split(/[^a-z]+/).filter(Boolean));
  const names = p.work
    .slice(0, 6)
    .map((w) => (w.company ?? "").trim())
    // xAI itself is handled by XAI_TEXT; schools and name-like words prove nothing
    .filter((c) => c && !GENERIC_EMPLOYER.test(c) && !XAI_COMPANY.test(c) && !/\b(university|college|institute|school)\b/i.test(c));
  return [...new Set(names.flatMap((n) => [n.toLowerCase(), ...n.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length >= 5)]))].filter((t) => t.length >= 5 && !WEAK_EMPLOYER_TOKEN.test(t) && !nameTokens.has(t));
}

export interface Resolution {
  login: string;
  evidence: string[];
}

const alnum = (s: string) => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]/g, "");
const COMPANY_NOISE = /\b(the|group|inc|llc|ltd|corp|corporation|company|co|holdings|technologies|technology|labs?)\b/gi;
const SCHOOL_ABBREV: Array<[RegExp, string[]]> = [
  [/carnegie mellon/i, ["cmu", "carnegiemellon"]], [/massachusetts institute of technology/i, ["mit"]], [/stanford/i, ["stanford"]],
  [/berkeley/i, ["berkeley", "ucberkeley", "cal"]], [/harvard/i, ["harvard"]], [/cornell/i, ["cornell"]], [/columbia/i, ["columbia"]],
  [/princeton/i, ["princeton"]], [/\byale\b/i, ["yale"]], [/pennsylvania|wharton/i, ["upenn", "wharton"]], [/brown university/i, ["brownuniversity"]],
  [/dartmouth/i, ["dartmouth"]], [/georgia institute of technology/i, ["gatech", "georgiatech"]], [/university of illinois/i, ["uiuc"]], [/waterloo/i, ["waterloo", "uwaterloo"]],
];

// Names a school can go by in a bio (full name without noise, plus common abbreviations).
export function schoolNames(school: string): string[] {
  const full = alnum(school.replace(/\b(the|of|university|college|school|institute)\b/gi, ""));
  const abbr = SCHOOL_ABBREV.find(([re]) => re.test(school))?.[1] ?? [];
  return [...new Set([full, ...abbr])].filter((s) => s.length >= 3);
}

export function verifyHandle(p: ExaPerson, gh: ProfileLite): Resolution | null {
  const evidence: string[] = [];
  const slug = linkedinSlug(p.url);
  const links = [gh.linkedin, gh.websiteUrl, ...(gh.socials ?? []).map((s) => s.url)].filter(Boolean) as string[];
  if (slug && links.some((l) => linkedinSlug(l) === slug)) evidence.push("GitHub profile links the same LinkedIn");
  const nameOk = nameVariants(p.name).some((n) => gh.name && nameAgrees(gh.name, n));
  const text = `${gh.bio ?? ""} | ${gh.company ?? ""} | ${gh.websiteUrl ?? ""}`;
  if (nameOk) {
    if (XAI_TEXT.test(text)) evidence.push("name agrees; bio/company mentions xAI");
    const lower = text.toLowerCase();
    const emp = employerTokens(p).find((t) => lower.includes(t));
    if (emp) evidence.push(`name agrees; bio/company mentions employer "${emp}"`);
    // employers written differently on GitHub ("D.E. Shaw" vs "The D. E. Shaw Group")
    const textKey = alnum(text);
    if (!emp) {
      const emp2 = p.work.slice(0, 6).map((w) => (w.company ?? "").replace(COMPANY_NOISE, " ")).map(alnum).find((c) => c.length >= 5 && textKey.includes(c) && !XAI_COMPANY.test(c));
      if (emp2) evidence.push(`name agrees; bio/company mentions employer "${emp2}"`);
    }
    // a school from the LinkedIn education list in the bio / company field
    const school = p.education.map((e) => e.school).filter(Boolean).find((s) => schoolNames(s).some((n) => (n.length <= 4 ? new RegExp("(^|[^a-z])" + n + "([^a-z]|$)", "i").test(text) : textKey.includes(n))));
    if (school) evidence.push(`name agrees; bio/company mentions school "${school}"`);
    if ((gh.orgs ?? []).some((o) => /^xai-org$/i.test(o))) evidence.push("name agrees; public xai-org member");
  }
  return evidence.length ? { login: gh.login, evidence } : null;
}

// Evidence from a personal website: the page names the person and links to the GitHub login, and the GitHub
// profile agrees. Aggregator / mirror sites (getprog.ai, devpost, nitter...) are not personal sites.
export const AGGREGATOR_HOST = /(getprog\.ai|nitter\.|devpost\.com|aideeply\.com|peoplepill|opengraph|wikitia|signalhire|rocketreach|zoominfo|crunchbase|f6s\.com|angel\.co|wellfound|kaggle\.com)/i;

export function verifyViaSite(p: ExaPerson, gh: ProfileLite, site: { url: string; text: string; githubLogins: string[] }): Resolution | null {
  if (AGGREGATOR_HOST.test(site.url)) return null;
  if (!site.githubLogins.some((l) => l.toLowerCase() === gh.login.toLowerCase())) return null;
  const lower = site.text.toLowerCase();
  const parts = nameVariants(p.name)[0].toLowerCase().split(" ").filter(Boolean);
  const nameOnSite = parts.length >= 2 && lower.includes(parts[0]) && lower.includes(parts[parts.length - 1]);
  if (!nameOnSite) return null;
  const host = (u?: string | null) => { try { return new URL(u!.startsWith("http") ? u! : "https://" + u).hostname.replace(/^www\./, ""); } catch { return ""; } };
  const nameOk = nameVariants(p.name).some((n) => gh.name && nameAgrees(gh.name, n));
  const hostOk = !!host(gh.websiteUrl) && host(gh.websiteUrl) === host(site.url);
  // the page must also tie the person to xAI, an employer or school from the LinkedIn profile
  const tie = XAI_TEXT.test(site.text) || employerTokens(p).some((t) => lower.includes(t)) || p.education.some((e) => e.school && lower.includes(e.school.toLowerCase()));
  if (!(hostOk || (nameOk && tie))) return null;
  return { login: gh.login, evidence: [`personal site ${site.url} names ${p.name} and links github.com/${gh.login}${hostOk ? "; GitHub website field points to the same site" : "; GitHub name agrees and the page mentions xAI/employer/school"}`] };
}
