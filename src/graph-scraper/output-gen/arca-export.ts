// Exports the ranked Arca list: markdown, CSV, NYC cut, skip counts and a manual-check list.
//   npx tsx src/graph-scraper/output-gen/arca-export.ts --out output/arca-final [--compare prev.csv] [--keep-review reviewed.csv]
//
// Lists: main (A/B to review), tier_c, revisit_later (<12 months at current company),
// unlikely_to_leave (low mobility: capped at C), thin_evidence (not enough public GitHub: capped at C).
// Review columns (outreach_priority, moritz_notes, review_status) are merged by LinkedIn URL from --keep-review.
import dotenv from "dotenv";
import fs from "fs";
import { MongoClient } from "mongodb";
import { assignTier, titleGuard } from "../../config/arca-filters.js";
import { companyConfig } from "../../config/company.js";
import { mobility, MOBILITY_RANK } from "../../config/mobility.js";
import { linkedinSlug, loadDedupe, parseCsv } from "../../discovery/dedupe.js";
import { classify, ListName, revisitAfter } from "../../review/classify.js";
import { evidenceFloor, lifeSciSignal, loadConnections, mlTag } from "../../review/signals.js";

dotenv.config();

const argv = process.argv;
const arg = (n: string, d?: string) => { const i = argv.indexOf("--" + n); return i > 0 ? argv[i + 1] : d; };
const OUT = arg("out", "output/arca-pilot")!;
// Tier cut-offs are fractions of the maximum score (the life-science bonus is extra, not part of the maximum).
const MAX = Number(process.env.TIER_MAX ?? companyConfig.maxTierSum);

const csvCell = (v: unknown) => {
  const s = String(v ?? "");
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};
const yy = (y: number | null) => (y ? "'" + String(y).slice(2) : "");
const key = (url?: string | null) => linkedinSlug(url) ?? String(url ?? "").toLowerCase();

const REVIEW_COLS = ["outreach_priority", "moritz_notes", "review_status"];
const LIST_ORDER: ListName[] = ["main", "tier_c", "revisit_later", "thin_evidence", "unlikely_to_leave"];
const LIST_TITLE: Record<ListName, string> = {
  main: "Main review list (tier A/B)",
  tier_c: "Tier C",
  revisit_later: "Revisit later (under 12 months at current company)",
  thin_evidence: "Thin public GitHub evidence (capped at C)",
  unlikely_to_leave: "Unlikely to leave (low mobility, capped at C)",
};

const finalScore = (u: any): number => u.secondPass?.rating2 ?? u.rating;

// Moritz's hand-entered review columns, keyed by LinkedIn slug (never overwritten).
function loadReview(file?: string): Map<string, Record<string, string>> {
  const out = new Map<string, Record<string, string>>();
  if (!file || !fs.existsSync(file)) return out;
  const [h, ...rows] = parseCsv(fs.readFileSync(file, "utf8"));
  const li = h.indexOf("linkedin_url");
  const cols = REVIEW_COLS.map((c) => h.indexOf(c));
  for (const r of rows) {
    const vals: Record<string, string> = {};
    REVIEW_COLS.forEach((c, i) => { vals[c] = cols[i] >= 0 ? r[cols[i]] ?? "" : ""; });
    if (Object.values(vals).some(Boolean)) out.set(key(r[li]), vals);
  }
  return out;
}

async function main() {
  const client = new MongoClient(process.env.MONGODB_URI || "mongodb://127.0.0.1:27018");
  await client.connect();
  const users = client.db(process.env.MONGODB_DB).collection<any>("users");
  const dedupe = loadDedupe();
  const review = loadReview(arg("keep-review"));
  const connections = loadConnections();

  const all = await users.find({ status: { $in: ["processed", "ignored"] }, depth: { $gte: 1 } }).toArray();
  const skips: Record<string, number> = {};
  const skip = (r: string) => { skips[r] = (skips[r] ?? 0) + 1; };
  const manual: string[] = [];
  const rows: any[] = [];
  const revisitUnscored: any[] = [];
  const tenureOnly = (u: any) => (u.arcaFilter?.skipReasons ?? []).length > 0 && u.arcaFilter.skipReasons.every((r: string) => /^under 11 months/.test(r));

  for (const u of all) {
    if (u.status === "ignored") {
      const rated = u.rating != null && u.secondPass;
      // Rated people who now fail only the tenure rule stay in the export as "revisit later"
      if (u.ignoredReason === "ARCA_FILTER" && tenureOnly(u)) {
        if (rated) { /* falls through to the scored path below */ }
        else {
          if (!dedupe.isKnown({ name: u.name, linkedin: u.linkedinUrl })) revisitUnscored.push(u);
          skip("under 11 months at current company (unscored; see revisit list)");
          continue;
        }
      } else {
        if (u.ignoredReason === "ARCA_FILTER") for (const r of u.arcaFilter?.skipReasons ?? ["arca filter"]) skip(r.replace(/\(.*\)/, "").trim());
        else if (u.ignoredReason === "PRESCREEN") skip("prescreen: " + u.prescreenReason);
        else skip("github prefilter: " + u.ignoredReason);
        continue;
      }
    }
    if (u.rating == null) { manual.push(`${u._id}: processed without a rating`); continue; }
    const hf = u.arcaFilter;
    if (!hf) continue;
    if (dedupe.isKnown({ name: u.name, linkedin: u.linkedinUrl })) { skip("already sourced (after LinkedIn)"); continue; }
    if (/\barca\b/i.test(hf.company ?? "")) { skip("current Arca employee"); continue; }

    const sp = u.secondPass?.review;
    const guard = titleGuard(hf.role, !!sp && sp.shipped_fullstack === "yes" && (sp.builder_signal?.score ?? 0) >= 2);
    const flags: string[] = guard ? [...hf.flags, guard] : hf.flags;
    const life = lifeSciSignal(u);
    const score = Math.round((finalScore(u) + life.bonus) * 10) / 10;
    const tierRaw = assignTier(score, MAX, flags);
    if (!tierRaw) { skip("score below tier C"); continue; }

    const li = u.linkedinExperience;
    const ycText = [hf.company, hf.role, li?.headline, (li?.about ?? "").slice(0, 400), u.bio, u.company, ...(li?.experiences ?? []).slice(0, 2).flatMap((e: any) => [e.company, e.title, (e.description ?? "").slice(0, 300)])].filter(Boolean).join(" | ");
    const mob = mobility({
      hireability: u.criteriaScores?.hireability, role: hf.role, company: hf.company, isFounder: hf.isFounder,
      startYear: Number(String(hf.startDate ?? "").slice(0, 4)) || null, insights: u.currentCompanyInsights, ycText,
    });
    const floor = u.secondPass ? evidenceFloor(u) : { passes: true, note: "no second pass", signals: [] as string[] };
    const cls = classify({ tierRaw, mobility: mob.level, mobilityNote: mob.note, mobilityStructural: mob.structural, monthsAtCompany: hf.monthsAtCompany ?? null, floorPasses: floor.passes, floorNote: floor.note });
    const ml = mlTag(u);
    const conn = connections.get(linkedinSlug(u.linkedinUrl) ?? "");
    rows.push({
      u, hf: { ...hf, flags }, score, tierRaw, tier: cls.tier!, list: cls.list!, listReason: cls.reason, mob, life, ml,
      revisit: cls.list === "revisit_later" ? revisitAfter(hf.startDate) : "",
      conn: conn ? `1st-degree (connected ${conn.connectedOn})` : "",
      review: review.get(key(u.linkedinUrl)) ?? {},
    });
    if (flags.some((f: string) => /check manually|placeholder|no current role|outdated/.test(f)))
      manual.push(`${u.name} (${u._id}): ${flags.join("; ")}`);
  }

  // Sort: list, then tier, then quality band (3-point bands), then mobility (most gettable first), then score.
  const tierRank: Record<string, number> = { A: 0, B: 1, C: 2 };
  rows.sort((a, b) =>
    LIST_ORDER.indexOf(a.list) - LIST_ORDER.indexOf(b.list) ||
    tierRank[a.tier] - tierRank[b.tier] ||
    Math.floor(b.score / 3) - Math.floor(a.score / 3) ||
    MOBILITY_RANK[a.mob.level as "high"] - MOBILITY_RANK[b.mob.level as "high"] ||
    b.score - a.score);

  const reasonLine = (u: any) =>
    u.secondPass?.review?.verdict
      ? `${u.secondPass.review.verdict} [2nd pass ${u.secondPass.rating1}->${u.secondPass.rating2}, ${u.secondPass.review.confidence} confidence; fullstack ${u.secondPass.review.shipped_fullstack}, agent ${u.secondPass.review.agent_product}]`
      : Object.entries(u.criteriaScores ?? {})
          .sort((a: any, b: any) => b[1] - a[1])
          .slice(0, 2)
          .map(([k]) => String(u.criteriaReasonings?.[k] ?? "").replace(/\s+/g, " ").slice(0, 110))
          .filter(Boolean)
          .join(" ");
  const shortReason = (u: any) => reasonLine(u).replace(/ \[2nd pass[^\]]*\]/, "");
  const ghSignal = (u: any) => {
    const top = (u.recentRepositories ?? []).slice().sort((a: any, b: any) => b.stargazers_count - a.stargazers_count)[0];
    return [
      `${u.followers} followers`,
      `${u.contributions?.totalSum ?? "?"} contribs/yr`,
      top ? `top repo ${top.name} (${top.stargazers_count}★, ${top.language ?? "?"})` : null,
      u.discovery ? `life-sci repos: ${u.discovery.starRepos} starred, ${u.discovery.prRepos} PR/issue` : null,
    ].filter(Boolean).join("; ");
  };
  const lifeCell = (r: any) => (r.life.level ? `${["", "weak", "moderate", "strong"][r.life.level]}` : "none");
  const line = (r: any, n: number) => {
    const { u, hf } = r;
    const flags = hf.flags.length ? " Flags: " + hf.flags.join("; ") + "." : "";
    const conn = r.conn ? " Moritz: " + r.conn + "." : "";
    const rv = r.review.outreach_priority || r.review.moritz_notes ? ` Review: ${r.review.outreach_priority ?? ""} ${r.review.moritz_notes ?? ""}` : "";
    return `${n}. [${u.name}](${u.linkedinUrl}), ${hf.role} @ ${hf.company}, ${hf.schoolLabel ?? hf.school} ${yy(hf.gradYear)}, ${hf.region} (score ${r.score}/${MAX}; mobility ${r.mob.level}: ${r.mob.note}; ${r.ml.tag}; life-sci ${lifeCell(r)}${r.life.level ? ": " + r.life.reason : ""}${r.revisit ? "; revisit after " + r.revisit : ""}).${flags}${conn} ${reasonLine(u)}${rv}`;
  };

  const md: string[] = [];
  let n = 0;
  for (const list of LIST_ORDER) {
    const group = rows.filter((r) => r.list === list);
    if (list === "main") {
      for (const tier of ["A", "B"]) {
        const g = group.filter((r) => r.tier === tier);
        md.push(`\n## Main list: tier ${tier} (${g.length})\n`);
        for (const r of g) md.push(line(r, ++n));
      }
    } else {
      md.push(`\n## ${LIST_TITLE[list]} (${group.length})\n`);
      for (const r of group) md.push(line(r, ++n) + (list === "unlikely_to_leave" || list === "thin_evidence" || list === "revisit_later" ? ` [was tier ${r.tierRaw}: ${r.listReason}]` : ""));
    }
  }
  md.push("\n## Skipped, by reason\n", ...Object.entries(skips).sort((a, b) => b[1] - a[1]).map(([r, c]) => `- ${c}: ${r}`));
  md.push("\n## Needs manual check\n", ...(manual.length ? manual.map((m) => "- " + m) : ["- none"]));
  md.push("\n_Dedupe against the Notion Hiring ATS is still needed (not readable by tools)._");
  fs.mkdirSync(OUT.includes("/") ? OUT.slice(0, OUT.lastIndexOf("/")) : ".", { recursive: true });
  fs.writeFileSync(OUT + ".md", md.join("\n") + "\n");

  const header = ["name", "github_url", "linkedin_url", "school", "grad_year", "est_yoe", "location", "role", "company", "start_date", "tier", "mobility", "mobility_note", "reason", "github_signal",
    "tier_before_caps", "list", "list_reason", "revisit_after", "life_sci_signal", "life_sci_reason", "ml_tag", "ml_note", "moritz_connection", ...REVIEW_COLS];
  const csvRow = (r: any) =>
    [r.u.name, "https://github.com/" + r.u._id, r.u.linkedinUrl, r.hf.school, r.hf.gradYear, r.hf.yoe, r.hf.region, r.hf.role, r.hf.company, r.hf.startDate, r.tier, r.mob.level, r.mob.note,
      reasonLine(r.u) + (r.hf.flags.length ? " | Flags: " + r.hf.flags.join("; ") : ""), ghSignal(r.u),
      r.tierRaw, r.list, r.listReason, r.revisit, lifeCell(r), r.life.reason, r.ml.tag, r.ml.note, r.conn, ...REVIEW_COLS.map((c) => r.review[c] ?? "")].map(csvCell).join(",");
  fs.writeFileSync(OUT + ".csv", [header.join(",")].concat(rows.map(csvRow)).join("\n") + "\n");

  // NYC cut: everyone in NYC who was A/B before the caps; main list first, the rest below with their list label
  const nyc = rows.filter((r) => ["A", "B"].includes(r.tierRaw) && r.hf.region === "NYC");
  const nycHeader = ["list", "tier", "name", "linkedin_url", "role", "company", "school", "grad_year", "mobility", "revisit_after", "life_sci_signal", "ml_tag", "moritz_connection", "reason", ...REVIEW_COLS];
  fs.writeFileSync(
    OUT + "-nyc.csv",
    [nycHeader.join(",")].concat(nyc.map((r) => [r.list, r.tier, r.u.name, r.u.linkedinUrl, r.hf.role, r.hf.company, r.hf.school, r.hf.gradYear, `${r.mob.level} (${r.mob.note})`, r.revisit, lifeCell(r) + (r.life.level ? ": " + r.life.reason : ""), r.ml.tag, r.conn, shortReason(r.u), ...REVIEW_COLS.map((c) => r.review[c] ?? "")].map(csvCell).join(","))).join("\n") + "\n"
  );
  const nycLine = (r: any, i: number) =>
    `${i + 1}. [${r.u.name}](${r.u.linkedinUrl}), ${r.hf.role ?? "?"} @ ${r.hf.company ?? "?"}, ${r.hf.school ?? "school n/a"} ${yy(r.hf.gradYear)}. Tier ${r.tier}, mobility ${r.mob.level} (${r.mob.note}), ${r.ml.tag}, life-sci ${lifeCell(r)}${r.life.level ? " (" + r.life.reason + ")" : ""}${r.conn ? ", Moritz " + r.conn : ""}${r.revisit ? ", revisit after " + r.revisit : ""}. ${shortReason(r.u)}${r.review.outreach_priority ? ` [Review: ${r.review.outreach_priority}${r.review.moritz_notes ? " - " + r.review.moritz_notes : ""}]` : ""}`;
  const nycMd = ["# Arca founding engineer: NYC tier A/B", ""];
  for (const list of ["main", "revisit_later", "thin_evidence", "unlikely_to_leave"] as ListName[]) {
    const g = nyc.filter((r) => r.list === list);
    nycMd.push(`\n## ${list === "main" ? "Main list" : LIST_TITLE[list]} (${g.length})\n`, ...g.map(nycLine));
  }
  fs.writeFileSync(OUT + "-nyc.md", nycMd.join("\n") + "\n");

  // Unscored people whose only blocker is tenure under 11 months: revisit list
  const rh = ["name", "linkedin_url", "github_url", "school", "location", "role", "company", "start_date", "revisit_after", "note"];
  fs.writeFileSync(
    OUT + "-revisit-later.csv",
    [rh.join(",")].concat(revisitUnscored.map((u) => [u.name, u.linkedinUrl, "https://github.com/" + u._id, u.arcaFilter.school, u.arcaFilter.region, u.arcaFilter.role, u.arcaFilter.company, u.arcaFilter.startDate, revisitAfter(u.arcaFilter.startDate), "unscored: passed every other hard filter, only blocked by <11 months tenure"].map(csvCell).join(","))).join("\n") + "\n"
  );

  const missing = [...review.keys()].filter((k) => !rows.some((r) => key(r.u.linkedinUrl) === k));
  console.log(`reviewed rows kept: ${review.size - missing.length}/${review.size}${missing.length ? " MISSING: " + missing.join(", ") : ""}`);
  console.log(`NYC A/B (before caps): ${nyc.length}; revisit unscored: ${revisitUnscored.length}`);

  // --compare <previous export csv>: who is new, who moved
  const cmp = arg("compare");
  if (cmp) {
    const [h, ...prev] = parseCsv(fs.readFileSync(cmp, "utf8"));
    const li = h.indexOf("linkedin_url"), ti = h.indexOf("tier"), ni = h.indexOf("name");
    const before = new Map(prev.map((r) => [key(r[li]), { tier: r[ti], name: r[ni] }]));
    const lines: string[] = [];
    for (const r of rows) {
      const b = before.get(key(r.u.linkedinUrl));
      const why = r.listReason || r.u.secondPass?.review?.verdict || r.hf.flags.join("; ");
      if (!b) lines.push(`NEW ${r.tier} [${r.list}]: ${r.u.name} (${r.hf.role} @ ${r.hf.company}) ${r.u.linkedinUrl} - ${why}`);
      else if (b.tier !== r.tier || r.list !== "main") lines.push(`${b.tier}->${r.tier} [${r.list}]: ${r.u.name} ${r.u.linkedinUrl} - ${why}`);
      before.delete(key(r.u.linkedinUrl));
    }
    for (const [k, b] of before) lines.push(`DROPPED ${b.tier}: ${b.name} ${k}`);
    fs.writeFileSync(OUT + "-changes.txt", lines.join("\n") + "\n");
    console.log(`Changes vs ${cmp}: ${lines.length}`);
  }
  await client.close();
}
main().catch((e) => { console.error(e); process.exit(1); });
