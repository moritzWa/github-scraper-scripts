// Finds and verifies a GitHub handle for a person identified by LinkedIn (+ Exa work history). Never name-only:
// see verifyHandle / verifyViaSite in resolve.ts. Used for the xAI no-GitHub people and the Quadrillion seeds.
import { fetchProfilesBatch, ProfileLite, rest } from "../discovery/github.js";
import { ExaPerson, exaWeb } from "../utils/exa.js";
import { githubLoginsIn } from "./nogh.js";
import { nameVariants, Resolution, verifyHandle, verifyViaSite } from "./resolve.js";

const RESERVED = new Set(["orgs", "topics", "about", "features", "sponsors", "login", "join", "pricing", "enterprise", "explore", "marketplace", "settings", "collections", "events", "apps", "search", "site", "readme", "security", "resources", "solutions", "trending", "new", "notifications", "pulls", "issues", "codespaces", "contact", "team", "organizations"]);
const SOCIAL = ["linkedin.com", "github.com", "x.com", "twitter.com", "facebook.com", "instagram.com", "youtube.com", "medium.com", "crunchbase.com", "zoominfo.com", "rocketreach.co", "signalhire.com", "pitchbook.com", "wikipedia.org", "reddit.com", "tiktok.com", "substack.com", "researchgate.net", "scholar.google.com", "semanticscholar.org", "getprog.ai", "devpost.com", "nitter.cf", "aideeply.com", "kaggle.com", "wellfound.com", "f6s.com"];

async function fetchSite(url: string) {
  try {
    const res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0 (compatible; ArcaSourcingBot/1.0;)" }, signal: AbortSignal.timeout(9000), redirect: "follow" });
    if (!res.ok || !(res.headers.get("content-type") ?? "").includes("text/html")) return null;
    const html = (await res.text()).slice(0, 400000);
    return { url, html, text: html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ") };
  } catch { return null; }
}

export interface Found { login: string | null; evidence: string[]; tried: string[] }

// useExa=false uses only free GitHub user search; true adds two Exa web searches (about $0.014).
export async function findGithub(p: ExaPerson, hints: string[], useExa: boolean): Promise<Found> {
  const logins = new Set<string>();
  const siteInfo = new Map<string, { url: string; text: string; githubLogins: string[] }>();
  for (const n of nameVariants(p.name)) {
    const d: any = await rest("GET /search/users", { q: `"${n}" in:fullname type:user`, per_page: 6 });
    for (const it of d?.items ?? []) logins.add(it.login);
    await new Promise((r) => setTimeout(r, 2100));
  }
  if (useExa) {
    for (const res of await exaWeb(`${nameVariants(p.name)[0]} github`, { includeDomains: ["github.com"], numResults: 5 })) {
      const m = res.url.match(/github\.com\/([A-Za-z0-9-]+)/);
      if (m && !RESERVED.has(m[1].toLowerCase())) logins.add(m[1]);
    }
    for (const res of await exaWeb(`${nameVariants(p.name)[0]} ${hints.join(" ")} personal website software engineer`, { excludeDomains: SOCIAL, numResults: 4 })) {
      const site = await fetchSite(res.url);
      if (!site) continue;
      const ghs = githubLoginsIn(site.html);
      for (const l of ghs) { logins.add(l); siteInfo.set(l.toLowerCase(), { url: site.url, text: site.text, githubLogins: ghs }); }
    }
  }
  const profs = logins.size ? [...(await fetchProfilesBatch([...logins])).values()] : [];
  let hit: Resolution | null = null;
  for (const gh of profs as ProfileLite[]) {
    const v = verifyHandle(p, gh) ?? (siteInfo.get(gh.login.toLowerCase()) ? verifyViaSite(p, gh, siteInfo.get(gh.login.toLowerCase())!) : null);
    if (v && (!hit || v.evidence.length > hit.evidence.length)) hit = v;
  }
  return { login: hit?.login ?? null, evidence: hit?.evidence ?? [], tried: [...logins].slice(0, 8) };
}
