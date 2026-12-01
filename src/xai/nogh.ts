// Evaluates ex-xAI people who have no verified GitHub handle (rows kind "ex-xAI (no verified GitHub)" in
// output/arca-xai-prev.csv). Stages (each cached in output/, resumable):
//   exa     LinkedIn work history + education via Exa people search (RapidAPI enrich only when Exa is too thin)
//   plan    normal hard filters; senior / non-engineering / outside NYC-SF people are listed but not scored
//   github  find a GitHub handle (Exa web search, personal sites) and verify it; never guess
//   score   LinkedIn-only LLM rating (marked linkedin_only) or queue the GitHub-verified ones for the pipeline
//   npx tsx src/xai/nogh.ts --stage exa|plan|github|score [--max-credits 300]
import dotenv from "dotenv";
import fs from "fs";
import { MongoClient } from "mongodb";
import { evaluateHardFilters } from "../config/arca-filters.js";
import { linkedinSlug, parseCsv } from "../discovery/dedupe.js";
import { fetchProfilesBatch, ProfileLite } from "../discovery/github.js";
import { regionOf } from "../discovery/geo.js";
import { rateUserV3 } from "../graph-scraper/core/llm-rating.js";
import { fetchLinkedInExperienceViaRapidAPI, generateLinkedInExperienceSummary } from "../graph-scraper/core/scraper-helpers/linkedin-research.js";
import { creditsUsed, usageSummary } from "../utils/usage.js";
import { ExaPerson, exaProfileByUrl, exaSpend, exaToLinkedInProfile, exaWeb, xaiStints } from "../utils/exa.js";
import { isSeniorXai } from "./classify.js";
import { nameVariants, verifyHandle, verifyViaSite } from "./resolve.js";

dotenv.config();
const arg = (n: string, d: string) => { const i = process.argv.indexOf("--" + n); return i > 0 ? process.argv[i + 1] : d; };
const STAGE = arg("stage", "exa");
const MAX_CREDITS = Number(arg("max-credits", "300"));

interface Row { name: string; linkedin: string; xaiRole: string; xaiFrom: string; xaiTo: string; employer: string; location: string; region: string; school: string }
const load = <T>(f: string, d: T): T => (fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : d);
const save = (f: string, v: unknown) => fs.writeFileSync(f, JSON.stringify(v, null, 1));
const EXA_FILE = "output/nogh-exa.json", PLAN_FILE = "output/nogh-plan.json", GH_FILE = "output/nogh-gh.json";

function rows(): Row[] {
  const [h, ...rs] = parseCsv(fs.readFileSync("output/arca-xai-prev.csv", "utf8"));
  const c = (n: string) => h.indexOf(n);
  return rs.filter((r) => r[c("kind")] === "ex-xAI (no verified GitHub)").map((r) => ({
    name: r[c("name")], linkedin: r[c("linkedin_url")], xaiRole: r[c("xai_role")], xaiFrom: r[c("xai_from")], xaiTo: r[c("xai_to")],
    employer: r[c("current_employer")], location: r[c("location")], region: r[c("region")], school: r[c("school")],
  }));
}

const NON_ENGINEERING = /\b(recruit\w*|human data|data center|site operat\w*|operations?|procurement|talent|sales|marketing|legal|finance|facilities|tutor|trainer|content|designer|program staff|coordinator|writer|annotat\w*|evaluator|welder|construction|partnerships?)\b/i;
const ENGINEERING = /\b(engineer\w*|developer|software|technical staff|researcher|scientist|infra\w*|architect|programmer|founder|cto|mts)\b/i;

async function stageExa(rs: Row[]) {
  const cache = load<Record<string, ExaPerson | null>>(EXA_FILE, {});
  for (const r of rs) {
    if (r.linkedin in cache) continue;
    cache[r.linkedin] = await exaProfileByUrl(r.name, r.linkedin).catch((e) => { if (/budget/i.test(e.message)) throw e; return null; });
    save(EXA_FILE, cache);
  }
  console.log(`exa profiles: ${Object.values(cache).filter(Boolean).length} of ${rs.length}; Exa spend $${exaSpend.usd.toFixed(2)}`);
}

interface Plan {
  action: "score" | "skip" | "senior" | "non-engineering";
  why: string;
  hf: any;
  source: "exa" | "rapidapi";
  thin: boolean;
  profile: any; // LinkedInProfile used for the filters / rating
  xaiTitle: string; xaiFrom: string; xaiTo: string;
}

async function stagePlan(rs: Row[]) {
  const exa = load<Record<string, ExaPerson | null>>(EXA_FILE, {});
  const plan = load<Record<string, Plan>>(PLAN_FILE, {});
  for (const r of rs) {
    if (r.linkedin in plan) continue;
    const p = exa[r.linkedin];
    const stint = p ? xaiStints(p).sort((a, b) => String(b.from).localeCompare(String(a.from)))[0] : null;
    const title = stint?.title ?? r.xaiRole;
    const starts = (p?.work ?? []).map((w) => Number((w.from ?? "").slice(0, 4))).filter(Boolean);
    let li: any = p ? exaToLinkedInProfile(p) : null;
    let source: "exa" | "rapidapi" = "exa";
    const thin = !p || !p.education.length || !p.work.length || !p.work.some((w) => w.from);
    // RapidAPI enrich only when the Exa data is too thin to run the filters
    if (thin && creditsUsed() < MAX_CREDITS) {
      const full = await fetchLinkedInExperienceViaRapidAPI(r.linkedin).catch(() => null);
      if (full) { li = full; source = "rapidapi"; }
    }
    const hf = evaluateHardFilters(li, new Date(), null);
    let action: Plan["action"] = "score", why = "";
    const skips = hf.skipReasons;
    if (!li) { action = "skip"; why = "no LinkedIn data (Exa and RapidAPI both empty)"; }
    else if (title && NON_ENGINEERING.test(title) && !ENGINEERING.test(title)) { action = "non-engineering"; why = `xAI role "${title}" is not engineering`; }
    else if (isSeniorXai(title, starts.length ? Math.min(...starts) : null)) { action = "senior"; why = `senior xAI alum (${title})`; }
    else if (skips.some((s) => !/^under 11 months/.test(s))) { action = "skip"; why = skips.join("; "); }
    plan[r.linkedin] = { action, why, hf, source, thin, profile: li, xaiTitle: title, xaiFrom: r.xaiFrom, xaiTo: r.xaiTo };
    save(PLAN_FILE, plan);
  }
  const c: Record<string, number> = {};
  for (const v of Object.values(plan)) c[v.action] = (c[v.action] ?? 0) + 1;
  console.log("plan:", c, "RapidAPI enriched:", Object.values(plan).filter((v) => v.source === "rapidapi").length, "credits", creditsUsed());
  console.log(usageSummary());
}

const RESERVED = new Set(["orgs", "topics", "about", "features", "sponsors", "login", "join", "pricing", "enterprise", "explore", "marketplace", "settings", "collections", "events", "apps", "search", "site", "customer-stories", "readme", "security", "resources", "solutions", "trending", "new", "notifications", "pulls", "issues", "codespaces", "contact", "team", "organizations"]);
const SOCIAL = ["linkedin.com", "github.com", "x.com", "twitter.com", "facebook.com", "instagram.com", "youtube.com", "medium.com", "crunchbase.com", "zoominfo.com", "rocketreach.co", "signalhire.com", "pitchbook.com", "wikipedia.org", "reddit.com", "tiktok.com", "substack.com", "researchgate.net", "scholar.google.com", "semanticscholar.org", "getprog.ai", "devpost.com", "nitter.cf", "aideeply.com", "kaggle.com", "wellfound.com", "f6s.com"];

export function githubLoginsIn(html: string): string[] {
  const out = new Set<string>();
  for (const m of html.matchAll(/github\.com\/([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))(?=["'\/\s?#)<]|$)/g)) if (!RESERVED.has(m[1].toLowerCase())) out.add(m[1]);
  return [...out];
}

async function fetchSite(url: string) {
  try {
    const res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0 (compatible; ArcaSourcingBot/1.0;)" }, signal: AbortSignal.timeout(9000), redirect: "follow" });
    if (!res.ok || !(res.headers.get("content-type") ?? "").includes("text/html")) return null;
    const html = (await res.text()).slice(0, 400000);
    return { url, html, text: html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ") };
  } catch { return null; }
}

async function stageGithub(rs: Row[]) {
  const exa = load<Record<string, ExaPerson | null>>(EXA_FILE, {});
  const plan = load<Record<string, Plan>>(PLAN_FILE, {});
  const done = load<Record<string, { login: string | null; evidence: string[]; tried: string[] }>>(GH_FILE, {});
  for (const r of rs) {
    const pl = plan[r.linkedin];
    if (!pl || pl.action !== "score" || r.linkedin in done) continue;
    const p = exa[r.linkedin] ?? ({ url: r.linkedin, name: r.name, location: r.location, work: [], education: [] } as ExaPerson);
    const logins = new Set<string>(), siteInfo = new Map<string, { url: string; text: string; githubLogins: string[] }>();
    try {
      for (const res of await exaWeb(`${nameVariants(r.name)[0]} github`, { includeDomains: ["github.com"], numResults: 5 })) {
        const m = res.url.match(/github\.com\/([A-Za-z0-9-]+)/);
        if (m && !RESERVED.has(m[1].toLowerCase())) logins.add(m[1]);
      }
      const hint = [r.employer, r.school].filter(Boolean).join(" ");
      for (const res of await exaWeb(`${nameVariants(r.name)[0]} ${hint} personal website software engineer`, { excludeDomains: SOCIAL, numResults: 4 })) {
        const site = await fetchSite(res.url);
        if (!site) continue;
        const ghs = githubLoginsIn(site.html);
        const info = { url: site.url, text: site.text, githubLogins: ghs };
        for (const l of ghs) { logins.add(l); siteInfo.set(l.toLowerCase(), info); }
      }
    } catch (e: any) { if (/budget/i.test(e.message)) throw e; }
    const profs = logins.size ? [...(await fetchProfilesBatch([...logins])).values()] : [];
    let hit: { login: string; evidence: string[] } | null = null;
    for (const gh of profs) {
      const v = verifyHandle(p, gh) ?? (siteInfo.get(gh.login.toLowerCase()) ? verifyViaSite(p, gh as ProfileLite, siteInfo.get(gh.login.toLowerCase())!) : null);
      if (v && (!hit || v.evidence.length > hit.evidence.length)) hit = v;
    }
    done[r.linkedin] = { login: hit?.login ?? null, evidence: hit?.evidence ?? [], tried: [...logins].slice(0, 8) };
    if (hit) console.log(`${r.name} -> ${hit.login} (${hit.evidence.join("; ")})`);
    save(GH_FILE, done);
  }
  console.log(`GitHub verified for ${Object.values(done).filter((d) => d.login).length} of ${Object.keys(done).length} searched; Exa spend $${exaSpend.usd.toFixed(2)}`);
}

async function stageScore(rs: Row[]) {
  const plan = load<Record<string, Plan>>(PLAN_FILE, {});
  const gh = load<Record<string, { login: string | null; evidence: string[] }>>(GH_FILE, {});
  const client = new MongoClient(process.env.MONGODB_URI || "mongodb://127.0.0.1:27018");
  await client.connect();
  const users = client.db(process.env.MONGODB_DB).collection<any>("users");
  let rated = 0, queued = 0;
  for (const r of rs) {
    const pl = plan[r.linkedin];
    if (!pl || pl.action !== "score") continue;
    const slug = linkedinSlug(r.linkedin) ?? r.name;
    const xai = { status: "ex", title: pl.xaiTitle, from: pl.xaiFrom, to: pl.xaiTo, senior: false, sources: ["Exa LinkedIn alumni (no GitHub at first)"], evidence: [] as string[] };
    const g = gh[r.linkedin];
    const prior = g?.login ? await users.findOne({ _id: g.login }, { projection: { linkedinSeedUrl: 1 } }) : null;
    const takenByOther = !!prior?.linkedinSeedUrl && linkedinSlug(prior.linkedinSeedUrl) !== linkedinSlug(r.linkedin);
    if (takenByOther) console.log(`[${r.name}] ${g!.login} already belongs to ${prior!.linkedinSeedUrl}: not claimed`);
    if (g?.login && !takenByOther) {
      // GitHub verified: the normal pipeline scores it (GitHub profile, repos, second pass)
      xai.evidence = g.evidence;
      await users.updateOne({ _id: g.login }, { $set: { depth: 0, priority: 1000, xaiStream: true, xaiNoGh: true, linkedinSeedUrl: r.linkedin, xai }, $setOnInsert: { _id: g.login, parentRatings: [], scrapedConnections: { followers: true, following: true } } }, { upsert: true });
      const ex = await users.findOne({ _id: g.login }, { projection: { status: 1, rating: 1 } });
      if (ex?.rating == null) await users.updateOne({ _id: g.login }, { $set: { status: "pending" } });
      queued++;
      continue;
    }
    if (await users.findOne({ _id: "li:" + slug, rating: { $exists: true } })) continue;
    const summary = await generateLinkedInExperienceSummary(pl.profile);
    const cur = pl.profile.experiences.find((e: any) => e.is_current);
    const user: any = {
      login: "li:" + slug, name: pl.profile.full_name || r.name, bio: null, company: cur?.company ?? null, location: pl.profile.location || r.location,
      followers: 0, following: 0, twitter_username: null, public_repos: 0, recentRepositories: [], profileReadme: null, websiteContent: null, xBio: null, xName: null, xLocation: null,
      linkedinUrl: r.linkedin, linkedinExperience: pl.profile, linkedinExperienceSummary: summary, currentCompanyInsights: null, normalizedLocation: null,
    };
    const rating = await rateUserV3(user, { openAI: { promptText: "", researchResult: "" }, gemini: null });
    await users.updateOne({ _id: "li:" + slug }, { $set: {
      _id: "li:" + slug, depth: 0, status: "processed", linkedinOnly: true, xaiNoGh: true, xaiStream: true, name: user.name, linkedinUrl: r.linkedin, location: user.location,
      linkedinExperience: pl.profile, linkedinExperienceSummary: summary, rating: rating.score, ratingReasoning: rating.reasoning, criteriaScores: rating.criteriaScores,
      criteriaReasonings: rating.criteriaReasonings, engineerArchetype: rating.engineerArchetype, arcaFilter: pl.hf, xai, ratedAt: new Date(), contributions: null,
    } }, { upsert: true });
    rated++;
  }
  console.log(`LinkedIn-only rated: ${rated}; GitHub-verified queued for the pipeline: ${queued}`);
  console.log(usageSummary());
  await client.close();
}

async function main() {
  const rs = rows();
  console.log(`${rs.length} ex-xAI people without a verified GitHub`);
  if (STAGE === "exa") await stageExa(rs);
  if (STAGE === "plan") await stagePlan(rs);
  if (STAGE === "github") await stageGithub(rs);
  if (STAGE === "score") await stageScore(rs);
}
if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.error(e); process.exit(1); });
