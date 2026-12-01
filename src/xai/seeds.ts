// Builds the verified xAI seed set and inserts it into Mongo as graph seeds.
//   npx tsx src/xai/seeds.ts [--bio-search] [--insert]
// Sources: starter CSV (verified with X/LinkedIn/employer evidence), public xai-org members, GitHub bios that
// say xAI, and Exa LinkedIn alumni resolved to GitHub (output/xai-resolved.json). Nothing is guessed.
import dotenv from "dotenv";
import fs from "fs";
import { MongoClient } from "mongodb";
import { linkedinSlug, parseCsv } from "../discovery/dedupe.js";
import { fetchProfilesBatch, ProfileLite, rest } from "../discovery/github.js";
import { exaPeople, ExaPerson, nameAgrees, xaiStatus, xaiStints } from "../utils/exa.js";
import { isSeniorXai, selfDeclaredXai } from "./classify.js";
import { verifyHandle } from "./resolve.js";

dotenv.config();
const has = (n: string) => process.argv.includes("--" + n);

export interface SeedRec {
  login: string;
  name: string;
  status: "ex" | "current";
  senior: boolean;
  linkedin: string | null;
  x: string | null;
  xaiTitle: string | null;
  xaiFrom: string | null;
  xaiTo: string | null;
  evidence: string[];
  sources: string[];
}

const careerStart = (p: ExaPerson | null) => {
  const ys = (p?.work ?? []).map((w) => Number((w.from ?? "").slice(0, 4))).filter(Boolean);
  return ys.length ? Math.min(...ys) : null;
};

const recs = new Map<string, SeedRec>();
function add(login: string, patch: Partial<SeedRec> & { source: string; evidence?: string[] }) {
  const k = login.toLowerCase();
  const cur = recs.get(k) ?? { login, name: "", status: "current", senior: false, linkedin: null, x: null, xaiTitle: null, xaiFrom: null, xaiTo: null, evidence: [], sources: [] };
  const { source, evidence, ...rest } = patch;
  for (const [key, val] of Object.entries(rest)) if (val != null && val !== "") (cur as any)[key] = val;
  // an ex-xAI signal from any source wins over "current"
  if (patch.status === "ex") cur.status = "ex";
  cur.sources = [...new Set([...cur.sources, source])];
  cur.evidence = [...new Set([...cur.evidence, ...(evidence ?? [])])];
  recs.set(k, cur);
}

const NON_ENGINEERING = /\b(tutor|trainer|human data|content|designer|procurement|recruit\w*|operations|program staff|coordinator|writer|annotat\w*|evaluator|talent|sales|marketing|legal|finance|facilities|welder|construction|site build)\b/i;
const ENGINEERING = /\b(engineer\w*|developer|software|technical staff|researcher|scientist|infra\w*|architect|programmer|founder|cto)\b/i;

function fromExa(p: ExaPerson, login: string, source: string, evidence: string[]) {
  const stint = xaiStints(p).sort((a, b) => String(b.from).localeCompare(String(a.from)))[0];
  const status = xaiStatus(p);
  if (!stint || !status) return false;
  if (stint.title && NON_ENGINEERING.test(stint.title) && !ENGINEERING.test(stint.title)) return false;
  add(login, {
    source, evidence, name: p.name, status, linkedin: p.url, xaiTitle: stint.title, xaiFrom: stint.from, xaiTo: stint.to,
    senior: isSeniorXai(stint.title, careerStart(p)),
  });
  return true;
}

async function starter() {
  const [h, ...rows] = parseCsv(fs.readFileSync((process.env.HOME ?? "") + "/Desktop/arca-xai-seeds.csv", "utf8"));
  const col = (n: string) => h.indexOf(n);
  for (const r of rows) {
    const name = r[col("name")], handle = r[col("github")], x = r[col("x")], li = r[col("linkedin")];
    if (!handle) continue;
    const gh = (await fetchProfilesBatch([handle])).get(handle.toLowerCase());
    if (!gh) { console.log(`starter ${name}: GitHub ${handle} not found`); continue; }
    const ev: string[] = [];
    if (x && gh.twitter && gh.twitter.toLowerCase() === x.toLowerCase()) ev.push(`GitHub twitter_username = X handle @${x}`);
    if (li && [gh.linkedin, gh.websiteUrl].some((l) => l && linkedinSlug(l) === linkedinSlug(li))) ev.push("GitHub profile links the same LinkedIn");
    let exa: ExaPerson | undefined;
    try { exa = (await exaPeople(`${name} xAI`, 5)).find((p) => nameAgrees(p.name, name) && xaiStatus(p)); } catch {}
    if (exa) { const v = verifyHandle(exa, gh); if (v) ev.push(...v.evidence); }
    // A personal website linked from the GitHub profile that names the person and xAI is evidence too
    if (!ev.length && gh.websiteUrl) {
      try {
        const html = await (await fetch(gh.websiteUrl.startsWith("http") ? gh.websiteUrl : "https://" + gh.websiteUrl, { signal: AbortSignal.timeout(10000) })).text();
        const text = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
        if (nameAgrees(gh.name ?? "", name) && /\bxAI\b/.test(text)) ev.push(`website linked from the GitHub profile (${gh.websiteUrl}) names ${name} and xAI`);
      } catch {}
    }
    const self = selfDeclaredXai(gh.bio, gh.company);
    if (!ev.length) { console.log(`starter ${name}: ${handle} NOT verified (name ${gh.name}, bio "${gh.bio}")`); continue; }
    if (exa) fromExa(exa, gh.login, "starter", ev);
    else add(gh.login, { source: "starter", evidence: ev, name: gh.name ?? name, x: x || null, status: self === "ex" ? "ex" : "current" });
    if (x) add(gh.login, { source: "starter", x });
    console.log(`starter ${name}: ${gh.login} verified (${ev.join("; ")})`);
  }
}

async function orgMembers() {
  const members: any[] = (await rest("GET /orgs/{org}/public_members", { org: "xai-org", per_page: 100 })) ?? [];
  const profs = await fetchProfilesBatch(members.map((m) => m.login));
  for (const gh of profs.values()) {
    const self = selfDeclaredXai(gh.bio, gh.company);
    add(gh.login, { source: "xai-org public member", evidence: ["public member of github.com/xai-org"], name: gh.name ?? "", status: self === "ex" ? "ex" : "current" });
  }
  console.log(`xai-org public members: ${profs.size}`);
}

async function bioSearch() {
  const qs = ['"xAI" in:bio', '"ex xAI" in:bio', '"x.ai" in:bio', '"xAI" in:bio location:"San Francisco"', '"xAI" in:bio location:"New York"', '"ex-xAI" in:bio', '"formerly xAI" in:bio', '"xAI" in:bio language:TypeScript', '"xAI" in:bio language:Python', '"xAI" in:bio language:Rust'];
  const logins = new Set<string>();
  for (const q of qs)
    for (let page = 1; page <= 3; page++) {
      const d: any = await rest("GET /search/users", { q: q + " type:user", per_page: 100, page });
      for (const it of d?.items ?? []) logins.add(it.login);
      if ((d?.items ?? []).length < 100) break;
      await new Promise((r) => setTimeout(r, 2200));
    }
  const profs = [...(await fetchProfilesBatch([...logins])).values()];
  let n = 0;
  for (const gh of profs) {
    const self = selfDeclaredXai(gh.bio, gh.company);
    if (!self) continue;
    n++;
    add(gh.login, { source: "GitHub bio mentions xAI", evidence: [`bio/company: "${(gh.bio ?? "").slice(0, 90)}" / "${gh.company ?? ""}"`], name: gh.name ?? "", status: self });
  }
  console.log(`GitHub bio search: ${logins.size} profiles scanned, ${n} say xAI`);
}

// Cached resolutions are re-verified against the current rules (fresh GitHub profiles, no extra searches).
async function exaResolved() {
  const resolved = JSON.parse(fs.readFileSync("output/xai-resolved.json", "utf8"));
  const people: ExaPerson[] = JSON.parse(fs.readFileSync("output/xai-alumni.json", "utf8"));
  const byUrl = new Map(people.map((p) => [p.url, p]));
  const entries = Object.entries<any>(resolved).filter(([url, r]) => r.login && byUrl.has(url));
  const profs = await fetchProfilesBatch(entries.map(([, r]) => r.login));
  let n = 0, dropped = 0;
  for (const [url, r] of entries) {
    const p = byUrl.get(url)!, gh = profs.get(String(r.login).toLowerCase());
    const v = gh ? verifyHandle(p, gh) : null;
    if (!v) { dropped++; continue; }
    if (fromExa(p, r.login, "Exa LinkedIn alumni", v.evidence)) n++;
  }
  console.log(`Exa alumni resolved to GitHub: ${n} (${dropped} dropped on re-verification)`);
}

// GitHub-only xAI people (bio / org member) get their LinkedIn + dates from Exa when it can be matched by name.
async function enrichWithExa() {
  for (const r of recs.values()) {
    if (r.linkedin || !r.name || r.name.split(" ").length < 2) continue;
    try {
      const p = (await exaPeople(`${r.name} xAI`, 5)).find((x) => nameAgrees(x.name, r.name) && xaiStatus(x));
      if (p && fromExa(p, r.login, "Exa name match", ["LinkedIn work history shows an xAI stint and the name agrees"])) console.log(`enriched ${r.login} -> ${p.url}`);
    } catch (e: any) { console.log("exa enrich stopped:", e.message); break; }
  }
}

async function main() {
  await starter();
  await orgMembers();
  if (has("bio-search")) await bioSearch();
  if (fs.existsSync("output/xai-resolved.json")) await exaResolved();
  await enrichWithExa();
  const all = [...recs.values()];
  fs.writeFileSync("output/xai-seeds.json", JSON.stringify(all, null, 1));
  const ex = all.filter((r) => r.status === "ex"), cur = all.filter((r) => r.status === "current");
  console.log(`seeds: ${all.length} (ex-xAI ${ex.length}, of which primary ${ex.filter((r) => !r.senior).length}, senior ${ex.filter((r) => r.senior).length}; current ${cur.length})`);
  if (has("insert")) await insert(all);
}

async function insert(all: SeedRec[]) {
  const client = new MongoClient(process.env.MONGODB_URI || "mongodb://127.0.0.1:27018");
  await client.connect();
  const users = client.db(process.env.MONGODB_DB).collection<any>("users");
  for (const r of all) {
    const primary = r.status === "ex" && !r.senior;
    const set: any = { depth: 0, priority: 1000, xaiStream: true, xaiSeed: true, linkedinSeedUrl: r.linkedin, xai: { status: r.status, title: r.xaiTitle, from: r.xaiFrom, to: r.xaiTo, senior: r.senior, evidence: r.evidence, sources: r.sources, x: r.x } };
    // Seeds that are not candidates are not scored (saves LinkedIn credits and LLM); primary ex-xAI people are scored.
    if (!primary) { set.rating = 60; set.ratingReasoning = "seed (not scored)"; }
    const existing = await users.findOne({ _id: r.login }, { projection: { status: 1, scrapedConnections: 1, rating: 1, depth: 1 } });
    // never overwrite a real score from an earlier run with the placeholder seed rating
    if (existing?.rating != null) delete set.rating, delete set.ratingReasoning;
    await users.updateOne(
      { _id: r.login },
      { $set: set, $setOnInsert: { _id: r.login, parentRatings: [], scrapedConnections: { followers: false, following: false } } },
      { upsert: true }
    );
    if (!existing) await users.updateOne({ _id: r.login }, { $set: { status: "pending" } });
    else if (!existing.scrapedConnections?.following) await users.updateOne({ _id: r.login }, { $set: { status: "pending" } });
  }
  console.log(`inserted/updated ${all.length} seeds in Mongo`);
  await client.close();
}
main().catch((e) => { console.error(e); process.exit(1); });
