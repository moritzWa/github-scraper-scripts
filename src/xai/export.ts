// Exports the xAI stream: every xAI alumnus / current staff found (with GitHub, LinkedIn, dates, tier...) and the
// new non-xAI A/B discoveries of the crawl.
//   npx tsx src/xai/export.ts --out output/arca-xai
import dotenv from "dotenv";
import fs from "fs";
import { MongoClient } from "mongodb";
import { evaluateHardFilters } from "../config/arca-filters.js";
import { MOBILITY_RANK } from "../config/mobility.js";
import { linkedinSlug, loadDedupe } from "../discovery/dedupe.js";
import { regionOf } from "../discovery/geo.js";
import { LIST_LABEL, revisitAfter } from "../review/classify.js";
import { buildRow, MAX_SCORE, Row } from "../review/row.js";
import { loadConnections } from "../review/signals.js";
import { exaSpend, ExaPerson, xaiStatus, xaiStints } from "../utils/exa.js";
import { selfDeclaredXai, xaiConnection } from "./classify.js";
import type { SeedRec } from "./seeds.js";

dotenv.config();
const arg = (n: string, d: string) => { const i = process.argv.indexOf("--" + n); return i > 0 ? process.argv[i + 1] : d; };
const OUT = arg("out", "output/arca-xai");

const csvCell = (v: unknown) => {
  const s = String(v ?? "");
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};
const ym = (d: string | null | undefined) => (d ? d.slice(0, 7) : "");
const yy = (y: number | null) => (y ? "'" + String(y).slice(2) : "");
const tierRank: Record<string, number> = { A: 0, B: 1, C: 2 };

async function main() {
  const client = new MongoClient(process.env.MONGODB_URI || "mongodb://127.0.0.1:27018");
  await client.connect();
  const users = client.db(process.env.MONGODB_DB).collection<any>("users");
  const connections = loadConnections();
  const known = loadDedupe(["~/Desktop/arca-final.csv", "~/Desktop/arca-eng-candidates.csv"]);

  const exa: ExaPerson[] = JSON.parse(fs.readFileSync("output/xai-alumni.json", "utf8"));
  const seeds: SeedRec[] = JSON.parse(fs.readFileSync("output/xai-seeds.json", "utf8"));
  const seedByLogin = new Map(seeds.map((s) => [s.login.toLowerCase(), s]));
  const seedByLi = new Map(seeds.filter((s) => s.linkedin).map((s) => [linkedinSlug(s.linkedin) ?? "", s]));
  const docs = new Map<string, any>();
  for (const s of seeds) {
    const d = await users.findOne({ _id: s.login });
    if (d) docs.set(s.login.toLowerCase(), d);
  }

  const lines: any[] = [];
  const emit = (r: any) => lines.push(r);
  const used = new Set<string>();

  const exaFields = (p: ExaPerson | null) => {
    const cur = p?.work.find((w) => !w.to);
    const stint = p ? xaiStints(p).sort((a, b) => String(b.from).localeCompare(String(a.from)))[0] : null;
    const starts = (p?.work ?? []).map((w) => Number((w.from ?? "").slice(0, 4))).filter(Boolean);
    return {
      xaiRole: stint?.title ?? "", xaiFrom: ym(stint?.from), xaiTo: stint ? (stint.to ? ym(stint.to) : "present") : "",
      employer: cur?.company ?? "", curRole: cur?.title ?? "", location: p?.location ?? "", school: p?.education[0]?.school ?? "",
      careerStart: starts.length ? Math.min(...starts) : "",
    };
  };

  // 1) xAI people with a verified GitHub handle (seeds)
  for (const s of seeds) {
    const slug = linkedinSlug(s.linkedin) ?? "";
    const p = exa.find((x) => linkedinSlug(x.url) === slug) ?? null;
    if (slug) used.add(slug);
    const doc = docs.get(s.login.toLowerCase());
    const f = exaFields(p);
    let tier = "n/a (not scored: " + (s.senior ? "senior xAI alum, graph seed only" : s.status === "current" ? "current xAI, graph seed only" : doc?.ignoredReason === "ARCA_FILTER" ? "LinkedIn profile could not be read" : "no data") + ")";
    let row: Row | null = null;
    let hard = "";
    if (doc?.rating != null && doc.arcaFilter && !doc.xai?.senior && s.status === "ex") {
      row = buildRow(doc, { connections, exXai: true });
      const skips = doc.arcaFilter.skipReasons ?? [];
      hard = skips.length ? "hard filter: " + skips.join("; ") : "passes hard filters";
      const tenureOnly = skips.length > 0 && skips.every((x: string) => /^under 11 months/.test(x));
      if (tenureOnly) tier = row ? `${row.tier} (revisit after ${revisitAfter(doc.arcaFilter.startDate)}: under 11 months at current company)` : "below tier C (under 11 months at current company)";
      else tier = skips.length ? `skip (${skips.join("; ")})` : row ? `${row.tier}${row.list !== "main" && row.list !== "tier_c" ? " (" + row.list.replace(/_/g, " ") + ")" : ""}` : "below tier C";
    }
    // Without LinkedIn data the tier rests on GitHub alone: say so
    if (row && !doc?.linkedinExperience) tier += " (unverified: no LinkedIn data)";
    const kind = s.status === "current" ? "current xAI" : s.senior ? "ex-xAI senior (seed)" : "ex-xAI primary";
    emit({
      name: s.name || doc?.name || s.login, github: "https://github.com/" + s.login, linkedin: s.linkedin ?? "", x: s.x ?? doc?.twitter_username ?? "",
      status: s.status === "ex" ? "ex-xAI" : "current xAI", ...f, kind, tier, tierSort: row ? tierRank[row.tier] : 9,
      mobility: row ? row.mob.level : "", mobilityNote: row?.mob.note ?? "", life: row ? (row.life.level ? row.life.reason : "none") : "",
      ml: row?.ml.tag ?? "", hard, inMain: row?.list === "main" && ["A", "B"].includes(row.tier),
      known: known.isKnown({ name: s.name, linkedin: s.linkedin }) ? "yes" : "",
      reason: row ? (row.u.secondPass?.review?.verdict ?? "") : "", evidence: s.evidence.join("; "), sources: s.sources.join("; "),
      region: regionOf(f.location), mobSort: row ? MOBILITY_RANK[row.mob.level as "high"] : 9,
    });
  }

  // 2) xAI people found only via LinkedIn (no verified GitHub handle)
  for (const p of exa) {
    const slug = linkedinSlug(p.url) ?? "";
    if (used.has(slug) || seedByLi.has(slug)) continue;
    const st = xaiStatus(p);
    if (!st) continue;
    const f = exaFields(p);
    emit({
      name: p.name, github: "", linkedin: p.url, x: "", status: st === "ex" ? "ex-xAI" : "current xAI", ...f,
      kind: st === "ex" ? "ex-xAI (no verified GitHub)" : "current xAI (no verified GitHub)", tier: "n/a (no verified GitHub handle)", tierSort: 9,
      mobility: "", mobilityNote: "", life: "", ml: "", hard: "", inMain: false,
      known: known.isKnown({ name: p.name, linkedin: p.url }) ? "yes" : "", reason: "", evidence: "Exa LinkedIn work history shows an xAI stint", sources: "Exa LinkedIn alumni",
      region: regionOf(f.location), mobSort: 9,
    });
  }

  const order = (r: any) => (r.status === "ex-xAI" ? 0 : 1);
  lines.sort((a, b) => order(a) - order(b) || a.tierSort - b.tierSort || a.mobSort - b.mobSort || (a.github ? 0 : 1) - (b.github ? 0 : 1) || a.name.localeCompare(b.name));

  const header = ["name", "github_url", "linkedin_url", "x_handle", "xai_status", "xai_role", "xai_from", "xai_to", "current_employer", "current_role", "location", "region", "school", "career_start_year", "kind", "tier", "mobility", "mobility_note", "life_sci_signal", "ml_tag", "hard_filter", "already_in_arca_sheets", "reason", "verification_evidence", "sources"];
  fs.writeFileSync(OUT + ".csv", [header.join(",")].concat(lines.map((r) => [r.name, r.github, r.linkedin, r.x, r.status, r.xaiRole, r.xaiFrom, r.xaiTo, r.employer, r.curRole, r.location, r.region, r.school, r.careerStart, r.kind, r.tier, r.mobility, r.mobilityNote, r.life, r.ml, r.hard, r.known, r.reason, r.evidence, r.sources].map(csvCell).join(","))).join("\n") + "\n");

  const md = ["# xAI alumni and current staff found for Arca", ""];
  const section = (title: string, rs: any[]) => {
    md.push(`\n## ${title} (${rs.length})\n`);
    rs.forEach((r, i) => md.push(`${i + 1}. [${r.name}](${r.linkedin || r.github}), ${r.xaiRole || "xAI"} ${r.xaiFrom}..${r.xaiTo}; now ${r.curRole ? r.curRole + " @ " : ""}${r.employer || "?"}; ${r.location || "?"}; ${r.school || "school n/a"}. ${r.github ? "GitHub " + r.github.replace("https://github.com/", "") + "." : "No verified GitHub."} Tier: ${r.tier}${r.mobility ? ", mobility " + r.mobility + " (" + r.mobilityNote + ")" : ""}${r.life && r.life !== "none" ? ", life-sci: " + r.life : ""}${r.ml ? ", " + r.ml : ""}${r.known ? " [already in Arca sheets]" : ""}. ${r.reason}`));
  };
  section("Ex-xAI, scored candidates (verified GitHub, primary seeds)", lines.filter((r) => r.kind === "ex-xAI primary"));
  section("Ex-xAI senior alumni (graph seeds only, not candidates)", lines.filter((r) => r.kind === "ex-xAI senior (seed)"));
  section("Ex-xAI without a verified GitHub handle", lines.filter((r) => r.kind === "ex-xAI (no verified GitHub)" && r.region !== "OTHER"));
  section("Current xAI with a verified GitHub handle (graph seeds)", lines.filter((r) => r.kind === "current xAI"));
  md.push(`\n_Exa lists ${lines.filter((r) => r.kind === "current xAI (no verified GitHub)").length} more current xAI staff without a GitHub handle (CSV only). Ex-xAI outside NYC/SF/unknown regions are in the CSV only._`);
  fs.writeFileSync(OUT + ".md", md.join("\n") + "\n");

  // 3) new non-xAI discoveries of the crawl, tier A/B (NYC first)
  const crawl = await users.find({ xaiStream: true, xaiSeed: { $ne: true }, depth: { $gte: 1 }, status: "processed", rating: { $exists: true } }).toArray();
  const seedLogins = new Set(seeds.map((s) => s.login.toLowerCase()));
  const found: any[] = [];
  for (const u of crawl) {
    if (seedLogins.has(String(u._id).toLowerCase())) continue;
    if (known.isKnown({ name: u.name, linkedin: u.linkedinUrl })) continue;
    const row = buildRow(u, { connections });
    if (!row || row.tier === "C") continue;
    const self = selfDeclaredXai(u.bio, u.company);
    const conn = xaiConnection({ xai: u.xai ?? (self ? { status: self } : null), xaiParents: u.xaiParents });
    found.push({ row, conn, via: (u.xaiParents ?? []).slice(0, 3).join(", "), src: u.discovery?.mode ?? u.discoveredVia ?? "" });
  }
  found.sort((a, b) => (a.row.hf.region === "NYC" ? 0 : 1) - (b.row.hf.region === "NYC" ? 0 : 1) || tierRank[a.row.tier] - tierRank[b.row.tier] || MOBILITY_RANK[a.row.mob.level as "high"] - MOBILITY_RANK[b.row.mob.level as "high"] || b.row.score - a.row.score);
  const h2 = ["location", "tier", "list", "name", "github_url", "linkedin_url", "role", "company", "school", "grad_year", "xai_connection", "via_xai_seed", "discovered_by", "mobility", "life_sci_signal", "ml_tag", "reason"];
  fs.writeFileSync(OUT + "-crawl-new.csv", [h2.join(",")].concat(found.map(({ row: r, conn, via, src }) => [r.hf.region, r.tier, LIST_LABEL[r.list as keyof typeof LIST_LABEL] ?? r.list, r.u.name, "https://github.com/" + r.u._id, r.u.linkedinUrl, r.hf.role, r.hf.company, r.hf.school, r.hf.gradYear, conn, via, src, r.mob.level + " (" + r.mob.note + ")", r.life.level ? r.life.reason : "none", r.ml.tag, (r.u.secondPass?.review?.verdict ?? "").slice(0, 300)].map(csvCell).join(","))).join("\n") + "\n");
  fs.writeFileSync(OUT + "-crawl-new.md", ["# New non-xAI discoveries from the xAI crawl: tier A/B", ""].concat(found.map(({ row: r, conn, via }, i) => `${i + 1}. [${r.u.name}](${r.u.linkedinUrl}), ${r.hf.role ?? "?"} @ ${r.hf.company ?? "?"}, ${r.hf.school ?? "school n/a"} ${yy(r.hf.gradYear)}, ${r.hf.region}. Tier ${r.tier} (${LIST_LABEL[r.list as keyof typeof LIST_LABEL] ?? r.list}), ${conn}${via ? " via " + via : ""}, mobility ${r.mob.level}, ${r.ml.tag}. ${(r.u.secondPass?.review?.verdict ?? "").slice(0, 200)}`)).join("\n") + "\n");

  const exCount = lines.filter((r) => r.status === "ex-xAI").length;
  console.log(`xAI people exported: ${lines.length} (ex ${exCount}); seeds with GitHub ${seeds.length}; scored primary ${lines.filter((r) => r.kind === "ex-xAI primary").length}; crawl A/B (non-xAI, deduped) ${found.length} (NYC ${found.filter((f) => f.row.hf.region === "NYC").length}); Exa $${exaSpend.usd.toFixed(2)}`);
  await client.close();
}
main().catch((e) => { console.error(e); process.exit(1); });
