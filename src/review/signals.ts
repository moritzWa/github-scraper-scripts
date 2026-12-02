// Cheap, deterministic review signals computed from stored data (no API calls, no LLM):
//   life-science interest, ML-vs-full-stack leaning, GitHub evidence floor, Moritz's LinkedIn connections.
import fs from "fs";
import os from "os";
import { linkedinSlug, parseCsv } from "../discovery/dedupe.js";

// ---------- life-science / health interest (bonus, never a filter) ----------

// Strong terms: safe in employer names, titles, headlines, bios and degrees.
// Employer names, titles and headlines may also say plain "health" (Teladoc Health, Flatiron Health).
const LIFE_SCI_EMPLOYER = /\bhealth\b/i;
const LIFE_SCI_STRONG = /\b(bio(?:tech\w*|logy|logical|informatics?|sciences?|medical|medicine|physics|chemistry|engineering|pharma\w*|metrics?|manufactur\w*)|computational biolog\w*|genom\w*|proteom\w*|transcriptom\w*|metabolom\w*|genetic\w*|pharma\w*|clinical|clinic|healthcare|health[- ]?tech|digital health|medtech|medical|medicine|life[- ]?sciences?|drug (?:discovery|development)|therapeutic\w*|oncology|diagnostic\w*|patients?|hospitals?|FHIR|HL7|EHR|EMR|HIPAA|FDA|regulatory affairs|GxP|lab(?:oratory)? automation|neuroscience|immunolog\w*|epidemiolog\w*|longevity|cell therapy|crispr|sequencing|mental health|telehealth|wellness)\b/i;
// In repo names / READMEs plain "health" is mostly "health check", so only domain words count there.
const LIFE_SCI_REPO = /\b(bio(?:tech\w*|logy|logical|informatics?|medical|chemistry|metrics?)|computational biolog\w*|genom\w*|proteom\w*|single[- ]cell|scrna|rna[- ]?seq|protein|pharma\w*|clinical|healthcare|medical|drug (?:discovery|design)|molecul\w*|cheminformatics|FHIR|HL7|EHR|DICOM|medical imaging|patients?|lab(?:oratory)? automation|crispr|sequencing|neuroscience|fasta|vcf)\b/i;

export interface LifeSciSignal {
  level: 0 | 1 | 2 | 3;
  reason: string;
  bonus: number;
}

const STUDENT_STINT = /\b(student|intern|internship|undergrad\w*|research assistant|visiting|fellow|trainee|volunteer|summer)\b/i;
const NON_DEGREE = /\b(visiting|exchange|non-?degree|certificate|summer|study abroad|coursework|undergraduate researcher)\b/i;

// Business, admin, sales and similar roles at a health organization are not life-science work.
const NON_TECH_ROLE = /(business|sales|account|operations?|administrat\w*|\badmin\b|recruit\w*|marketing|specialist|coordinator|assistant|consultant|finance|customer|support|human resources|\bhr\b|manager|director|executive|partnerships?)/i;
const TECH_WORD = /(engineer|developer|scientist|software|\bdata\b|machine learning|research|bioinformatic|programmer|architect|technical|\bcto\b|informatic|\bml\b|\bai\b|physician|doctor|clinician|nurse|pharmacist|biolog|chemist)/i;
export const isNonTechHealthRole = (title: string): boolean => NON_TECH_ROLE.test(title) && !TECH_WORD.test(title);

const first = (re: RegExp, text: string): string | null => text.match(re)?.[0] ?? null;

export function lifeSciSignal(u: any): LifeSciSignal {
  const li = u.linkedinExperience ?? {};
  const exps: any[] = li.experiences ?? [];
  const edus: any[] = li.educations ?? [];
  const hits: Array<{ level: 1 | 2 | 3; text: string }> = [];

  // 3: a real employer / role / degree in the domain. A short student stint (visiting student, intern, fellow,
  // research assistant) or a non-degree program is weak (level 1), never strong.
  for (const e of exps.slice(0, 8)) {
    const empText = `${e.company ?? ""} | ${e.title ?? ""}`;
    const w = first(LIFE_SCI_STRONG, empText) ?? first(LIFE_SCI_EMPLOYER, empText);
    const nonTech = isNonTechHealthRole(e.title ?? "");
    if (w) hits.push({ level: STUDENT_STINT.test(e.title ?? "") || nonTech ? 1 : 3, text: `${e.title ? e.title + " @ " : ""}${e.company} (${w})${STUDENT_STINT.test(e.title ?? "") ? " [short student/intern stint]" : nonTech ? " [non-technical role at a health org]" : ""}` });
  }
  for (const e of edus) {
    const w = first(LIFE_SCI_STRONG, `${e.field_of_study ?? ""} ${e.degree ?? ""}`);
    if (w) hits.push({ level: NON_DEGREE.test(e.degree ?? "") ? 1 : 3, text: `${e.degree || "degree"} in ${e.field_of_study || w} (${e.school})${NON_DEGREE.test(e.degree ?? "") ? " [non-degree stint]" : ""}` });
  }
  // 2: headline, GitHub bio/company, role descriptions, About
  const bioText = `${u.bio ?? ""} ${u.company ?? ""} ${li.headline ?? ""}`;
  const bw = first(LIFE_SCI_STRONG, bioText) ?? first(LIFE_SCI_EMPLOYER, bioText);
  if (bw) hits.push({ level: 2, text: `bio/headline mentions "${bw}"` });
  for (const e of exps.slice(0, 6)) {
    const w = first(LIFE_SCI_STRONG, e.description ?? "");
    if (w) hits.push({ level: STUDENT_STINT.test(e.title ?? "") ? 1 : 2, text: `role at ${e.company} mentions "${w}"` });
  }
  const aw = first(LIFE_SCI_STRONG, li.about ?? "");
  if (aw) hits.push({ level: 2, text: `LinkedIn About mentions "${aw}"` });
  // 2/1: repos (names, descriptions, READMEs, topics)
  const repos: any[] = [...(u.dossier?.repos ?? []), ...(u.recentRepositories ?? [])];
  const seen = new Set<string>();
  for (const r of repos) {
    const name = r.name ?? "";
    if (seen.has(name)) continue;
    seen.add(name);
    const w = first(LIFE_SCI_REPO, `${name} ${r.description ?? ""} ${(r.topics ?? []).join(" ")}`);
    if (w) hits.push({ level: 2, text: `repo ${name} (${w})` });
    else {
      const rw = first(LIFE_SCI_REPO, r.readme ?? "");
      if (rw) hits.push({ level: 1, text: `repo ${name} README mentions "${rw}"` });
    }
  }
  // 1: starred / contributed to life-science repos (only the life-science discovery pool counted these)
  const d = u.discovery;
  if (d && d.mode !== "seed-peers" && (d.starRepos > 0 || d.prRepos > 0))
    hits.push({ level: d.prRepos > 0 ? 2 : 1, text: `${d.starRepos} life-science repos starred, ${d.prRepos} with PRs/issues` });

  if (!hits.length) return { level: 0, reason: "no health/bio signal found", bonus: 0 };
  const best = Math.max(...hits.map((h) => h.level)) as 1 | 2 | 3;
  const distinct = [...new Set(hits.sort((a, b) => b.level - a.level).map((h) => h.text))].slice(0, 3);
  return { level: best, reason: distinct.join("; "), bonus: best === 3 ? 3 : best === 2 ? 1.5 : 0.5 };
}

// ---------- ML vs full-stack leaning ----------

export type MlTag = "ml_leaning" | "fullstack" | "infra" | "mixed";

const ML_DEPS = /^(torch|pytorch|tensorflow|transformers|numpy|pandas|scikit-learn|sklearn|jax|keras|scipy|xgboost|lightgbm|datasets|accelerate|diffusers)$/i;
const WEB_DEPS = /^(next|react|react-dom|vue|svelte|angular|express|fastify|hono|trpc|@trpc\/.*|prisma|drizzle-orm|tailwindcss|supabase|stripe|fastapi|flask|django)$/i;
const INFRA_DEPS = /^(docker|kubernetes|terraform|temporal.*|celery|redis)$/i;
const ML_TITLE = /\b(machine learning|ml |ml$|deep learning|research (?:engineer|scientist)|applied scientist|data scientist|ai research|computer vision|nlp|bioinformatic\w*)\b/i;
const WEB_TITLE = /\b(full[- ]?stack|front[- ]?end|web|product engineer|software engineer|founding engineer|mobile)\b/i;
const INFRA_TITLE = /\b(infra\w*|platform|sre|devops|site reliability|systems?|backend|back-end|distributed|database|kernel)\b/i;

export function mlTag(u: any): { tag: MlTag; note: string } {
  const repos: any[] = u.dossier?.repos ?? [];
  const exps: any[] = u.linkedinExperience?.experiences ?? [];
  const titles = [u.linkedinExperience?.headline ?? "", ...exps.slice(0, 3).map((e) => e.title ?? "")].join(" | ");
  let ml = 0, web = 0, infra = 0;
  const why: string[] = [];

  // language mass, weighted by how alive/popular each repo is
  const mass = { ml: 0, web: 0, infra: 0, all: 0 };
  for (const r of repos) {
    const w = Math.max(1, Math.log2(1 + (r.commitsLast12m ?? 0)) + Math.log2(1 + (r.stars ?? 0)));
    for (const [lang, pct] of Object.entries<number>(r.languages ?? {})) {
      const a = w * pct;
      mass.all += a;
      if (/^(jupyter notebook)$/i.test(lang)) mass.ml += a;
      else if (/^(typescript|javascript|html|css|vue|svelte|scss)$/i.test(lang)) mass.web += a;
      else if (/^(go|rust|c\+\+|c|shell|hcl|dockerfile|makefile|zig)$/i.test(lang)) mass.infra += a;
    }
  }
  const share = (x: number) => (mass.all ? x / mass.all : 0);
  if (share(mass.ml) >= 0.25) { ml += 2; why.push("notebook-heavy repos"); }
  if (share(mass.web) >= 0.3) { web += 2; why.push("TS/JS-heavy repos"); }
  if (share(mass.infra) >= 0.3) { infra += 2; why.push("Go/Rust/C++-heavy repos"); }

  const deps = repos.flatMap((r) => r.deps ?? []);
  if (deps.some((d) => ML_DEPS.test(d))) { ml += 2; why.push("ML libraries"); }
  if (deps.some((d) => WEB_DEPS.test(d))) { web += 2; why.push("web framework deps"); }
  if (deps.some((d) => INFRA_DEPS.test(d))) infra += 1;
  const markers = repos.flatMap((r) => r.markers ?? []);
  if (markers.includes("frontend") && markers.includes("backend")) { web += 2; why.push("frontend+backend repos"); }
  else if (markers.includes("frontend")) web += 1;
  if (markers.includes("docker") || markers.includes("infra-as-code")) infra += 1;

  // ML-ish repo descriptions / names
  const mlRepos = repos.filter((r) => /\b(machine learning|deep learning|neural|cs229|llm training|fine-?tun\w*|classification|embedding|model training|transformer)\b/i.test(`${r.name} ${r.description ?? ""}`)).length;
  if (mlRepos >= 2) { ml += 1; why.push("ML repo topics"); }

  if (ML_TITLE.test(titles)) { ml += 2; why.push("ML/research title"); }
  if (WEB_TITLE.test(titles)) web += 1;
  if (INFRA_TITLE.test(titles)) infra += 1;
  if (/\b(full[- ]?stack)\b/i.test(titles)) { web += 2; why.push("full-stack title"); }

  let tag: MlTag = "mixed";
  // A title alone (no repo evidence at all) is not enough for the lighter ml_leaning rule.
  if ((ml >= 3 && ml >= web + 1) || (mass.all > 0 && ml >= 2 && ml >= web + 2 && ml >= infra)) tag = "ml_leaning";
  else if (web >= 3 && web >= ml && web >= infra) tag = "fullstack";
  else if (infra >= 3 && infra > web && infra > ml) tag = "infra";
  return { tag, note: `ml ${ml} / web ${web} / infra ${infra}${why.length ? ": " + why.slice(0, 3).join(", ") : ""}` };
}

// ---------- GitHub evidence floor (A/B need real public evidence) ----------

const TRIVIAL_REPO = /^(portfolio|dotfiles|\.github|.*-?portfolio|.*\.github\.io|.*challenge.*|.*-?tutorials?|.*-?homework|.*-?assignments?|leetcode.*|.*-?practice|test|hello-world)$/i;

export interface EvidenceFloor {
  signals: string[];
  passes: boolean;
  note: string;
}

// Passes with at least one of: >=800 contributions/yr (incl. private), a repo with >=10 stars,
// >=2 substantive own repos with >=10 author commits in the last 12 months, or >=5 merged external PRs
// with >=500 contributions/yr. Sagar Hedaoo (459 contributions, top repo 2 stars) fails all four.
export function evidenceFloor(u: any): EvidenceFloor {
  const contribs = u.contributions?.totalSum ?? 0;
  // Without a second-pass dossier fall back to the stored top repositories (stars, last push); no commit counts there.
  const hasDossier = !!u.dossier?.repos;
  const repos: any[] = hasDossier
    ? u.dossier.repos
    : (u.recentRepositories ?? []).map((r: any) => ({ name: r.name, stars: r.stargazers_count ?? 0, commitsLast12m: r.pushed_at && Date.now() - new Date(r.pushed_at).getTime() < 365 * 864e5 ? 10 : 0 }));
  const signals: string[] = [];
  if (contribs >= 800) signals.push(`${contribs} contributions/yr`);
  const top = repos.reduce((m, r) => Math.max(m, r.stars ?? 0), 0);
  if (top >= 10) signals.push(`top repo ${top} stars`);
  const live = repos.filter((r) => (r.commitsLast12m ?? 0) >= 10 && !TRIVIAL_REPO.test(r.name ?? ""));
  if (live.length >= 2) signals.push(`${live.length} active repos`);
  if ((u.dossier?.prs?.merged ?? 0) >= 5 && contribs >= 500) signals.push(`${u.dossier.prs.merged} merged external PRs`);
  // A reviewer that cannot judge builder_signal (UNKNOWN) needs two independent signals, not one.
  const builderUnknown = !!u.secondPass && u.secondPass.review?.builder_signal?.score == null;
  const passes = signals.length >= (builderUnknown ? 2 : 1);
  return {
    signals,
    passes,
    note: passes ? signals.join(", ") : `thin public GitHub: ${contribs} contributions/yr, top repo ${top} stars, ${live.length} active repos${builderUnknown ? ", builder unknown" : ""}${hasDossier ? "" : " (no repo review yet)"}`,
  };
}

// ---------- Moritz's LinkedIn connections ----------

export interface Connection {
  name?: string;
  connectedOn: string;
  company: string;
  position: string;
}

export function loadConnections(file = "~/Desktop/linkedin-outreach/Connections.csv"): Map<string, Connection> {
  const p = file.startsWith("~") ? os.homedir() + file.slice(1) : file;
  const out = new Map<string, Connection>();
  if (!fs.existsSync(p)) return out;
  const rows = parseCsv(fs.readFileSync(p, "utf8"));
  const h = rows.findIndex((r) => r[0] === "First Name");
  if (h < 0) return out;
  const ui = rows[h].indexOf("URL"), ci = rows[h].indexOf("Company"), pi = rows[h].indexOf("Position"), di = rows[h].indexOf("Connected On");
  for (const r of rows.slice(h + 1)) {
    const slug = linkedinSlug(r[ui]);
    if (slug) out.set(slug, { name: `${r[0] ?? ""} ${r[1] ?? ""}`.trim(), connectedOn: r[di] ?? "", company: r[ci] ?? "", position: r[pi] ?? "" });
  }
  return out;
}

const normCompany = (c: string) => c.toLowerCase().replace(/\b(inc|llc|ltd|corp|corporation|co|labs?|ai|technologies|technology|the)\b/g, "").replace(/[^a-z0-9]/g, "");

// Moritz's 1st-degree connections who work at the same company as the candidate (a cheap proxy for a shared
// connection; LinkedIn's real mutual-connection list is not available offline).
export function connectionsAtCompany(connections: Map<string, Connection>, company: string | null | undefined, selfSlug = ""): string[] {
  const c = normCompany(company ?? "");
  if (c.length < 4) return [];
  const out: string[] = [];
  for (const [slug, k] of connections) {
    if (slug === selfSlug) continue;
    const kc = normCompany(k.company);
    if (kc && (kc === c || (kc.length >= 5 && c.length >= 5 && (kc.startsWith(c) || c.startsWith(kc))))) out.push(k.name || slug);
  }
  return out;
}
