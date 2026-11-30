// Exports the ranked Arca list: markdown (tiers A/B/C), CSV, skip counts and a manual-check list.
//   npx tsx src/graph-scraper/output-gen/arca-export.ts [--out output/arca-pilot]
import dotenv from "dotenv";
import fs from "fs";
import { MongoClient } from "mongodb";
import { assignTier, titleGuard } from "../../config/arca-filters.js";
import { mobility, MOBILITY_RANK } from "../../config/mobility.js";
import { companyConfig } from "../../config/company.js";
import { loadDedupe, parseCsv } from "../../discovery/dedupe.js";

dotenv.config();

const outIdx = process.argv.indexOf("--out");
const OUT = outIdx > 0 ? process.argv[outIdx + 1] : "output/arca-pilot";
// Tier cut-offs are fractions of the maximum score; override after looking at the pilot distribution.
const MAX = Number(process.env.TIER_MAX ?? companyConfig.maxTierSum);

const csvCell = (v: unknown) => {
  const s = String(v ?? "");
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};
const yy = (y: number | null) => (y ? "'" + String(y).slice(2) : "");

const finalScore = (u: any): number => u.secondPass?.rating2 ?? u.rating;

async function main() {
  const client = new MongoClient(process.env.MONGODB_URI || "mongodb://127.0.0.1:27018");
  await client.connect();
  const users = client.db(process.env.MONGODB_DB).collection<any>("users");
  const dedupe = loadDedupe();

  const all = await users.find({ status: { $in: ["processed", "ignored"] }, depth: { $gte: 1 } }).toArray();
  const skips: Record<string, number> = {};
  const skip = (r: string) => { skips[r] = (skips[r] ?? 0) + 1; };
  const manual: string[] = [];
  const rows: any[] = [];

  for (const u of all) {
    if (u.status === "ignored") {
      if (u.ignoredReason === "ARCA_FILTER") for (const r of u.arcaFilter?.skipReasons ?? ["arca filter"]) skip(r.replace(/\(.*\)/, "").trim());
      else if (u.ignoredReason === "PRESCREEN") skip("prescreen: " + u.prescreenReason);
      else skip("github prefilter: " + u.ignoredReason);
      continue;
    }
    if (u.rating == null) { manual.push(`${u._id}: processed without a rating`); continue; }
    const hf = u.arcaFilter;
    if (!hf) continue;
    if (dedupe.isKnown({ name: u.name, linkedin: u.linkedinUrl })) { skip("already sourced (after LinkedIn)"); continue; }
    if (/\barca\b/i.test(hf.company ?? "")) { skip("current Arca employee"); continue; }
    // Title guard: non-engineering titles never reach A (a CEO-only title needs repo evidence of engineering work)
    const sp = u.secondPass?.review;
    const guard = titleGuard(hf.role, !!sp && sp.shipped_fullstack === "yes" && (sp.builder_signal?.score ?? 0) >= 2);
    const flags: string[] = guard ? [...hf.flags, guard] : hf.flags;
    const tier = assignTier(finalScore(u), MAX, flags);
    if (!tier) { skip("score below tier C"); continue; }
    const mob = mobility({
      hireability: u.criteriaScores?.hireability, role: hf.role, company: hf.company, isFounder: hf.isFounder,
      startYear: Number(String(hf.startDate ?? "").slice(0, 4)) || null, insights: u.currentCompanyInsights,
    });
    rows.push({ u, hf: { ...hf, flags }, tier, mob });
    if (flags.some((f: string) => /check manually|placeholder|no current role|outdated/.test(f)))
      manual.push(`${u.name} (${u._id}): ${hf.flags.join("; ")}`);
  }

  // Sort by tier, then quality band (3-point bands), then mobility (most gettable first), then score.
  const tierRank: Record<string, number> = { A: 0, B: 1, C: 2 };
  rows.sort((a, b) =>
    tierRank[a.tier] - tierRank[b.tier] ||
    Math.floor(finalScore(b.u) / 3) - Math.floor(finalScore(a.u) / 3) ||
    MOBILITY_RANK[a.mob.level as "high"] - MOBILITY_RANK[b.mob.level as "high"] ||
    finalScore(b.u) - finalScore(a.u));
  const reasonLine = (u: any) =>
    u.secondPass?.review?.verdict
      ? `${u.secondPass.review.verdict} [2nd pass ${u.secondPass.rating1}->${u.secondPass.rating2}, ${u.secondPass.review.confidence} confidence; fullstack ${u.secondPass.review.shipped_fullstack}, agent ${u.secondPass.review.agent_product}]`
      : Object.entries(u.criteriaScores ?? {})
      .sort((a: any, b: any) => b[1] - a[1])
      .slice(0, 2)
      .map(([k]) => String(u.criteriaReasonings?.[k] ?? "").replace(/\s+/g, " ").slice(0, 110))
      .filter(Boolean)
      .join(" ");
  const ghSignal = (u: any) => {
    const top = (u.recentRepositories ?? []).slice().sort((a: any, b: any) => b.stargazers_count - a.stargazers_count)[0];
    return [
      `${u.followers} followers`,
      `${u.contributions?.totalSum ?? "?"} contribs/yr`,
      top ? `top repo ${top.name} (${top.stargazers_count}★, ${top.language ?? "?"})` : null,
      u.discovery ? `life-sci repos: ${u.discovery.starRepos} starred, ${u.discovery.prRepos} PR/issue` : null,
    ].filter(Boolean).join("; ");
  };

  const md: string[] = [];
  let n = 0;
  for (const tier of ["A", "B", "C"]) {
    const group = rows.filter((r) => r.tier === tier);
    md.push(`\n## Tier ${tier} (${group.length})\n`);
    for (const { u, hf, mob } of group) {
      n++;
      const flags = hf.flags.length ? " Flags: " + hf.flags.join("; ") + "." : "";
      md.push(`${n}. [${u.name}](${u.linkedinUrl}), ${hf.role} @ ${hf.company}, ${hf.schoolLabel ?? hf.school} ${yy(hf.gradYear)}, ${hf.region} (score ${finalScore(u)}/${MAX}; mobility ${mob.level}: ${mob.note}).${flags} ${reasonLine(u)}`);
    }
  }
  md.push("\n## Skipped, by reason\n", ...Object.entries(skips).sort((a, b) => b[1] - a[1]).map(([r, c]) => `- ${c}: ${r}`));
  md.push("\n## Needs manual check\n", ...(manual.length ? manual.map((m) => "- " + m) : ["- none"]));
  md.push("\n_Dedupe against the Notion Hiring ATS is still needed (not readable by tools)._");
  fs.mkdirSync(OUT.includes("/") ? OUT.slice(0, OUT.lastIndexOf("/")) : ".", { recursive: true });
  fs.writeFileSync(OUT + ".md", md.join("\n") + "\n");

  const header = ["name", "github_url", "linkedin_url", "school", "grad_year", "est_yoe", "location", "role", "company", "start_date", "tier", "mobility", "mobility_note", "reason", "github_signal"];
  const csv = [header.join(",")].concat(
    rows.map(({ u, hf, tier, mob }) =>
      [u.name, "https://github.com/" + u._id, u.linkedinUrl, hf.school, hf.gradYear, hf.yoe, hf.region, hf.role, hf.company, hf.startDate, tier, mob.level, mob.note, reasonLine(u) + (hf.flags.length ? " | Flags: " + hf.flags.join("; ") : ""), ghSignal(u)].map(csvCell).join(",")
    )
  );
  fs.writeFileSync(OUT + ".csv", csv.join("\n") + "\n");

  // NYC-only cut of A/B
  const nyc = rows.filter((r) => ["A", "B"].includes(r.tier) && r.hf.region === "NYC");
  const nycHeader = ["tier", "name", "linkedin_url", "role", "company", "school", "grad_year", "mobility", "reason"];
  fs.writeFileSync(
    OUT + "-nyc.csv",
    [nycHeader.join(",")].concat(nyc.map(({ u, hf, tier, mob }) => [tier, u.name, u.linkedinUrl, hf.role, hf.company, hf.school, hf.gradYear, `${mob.level} (${mob.note})`, reasonLine(u).replace(/ \[2nd pass[^\]]*\]/, "")].map(csvCell).join(","))).join("\n") + "\n"
  );
  fs.writeFileSync(
    OUT + "-nyc.md",
    "# Arca founding engineer: NYC tier A/B\n\n" +
      nyc.map(({ u, hf, tier, mob }, i) => `${i + 1}. [${u.name}](${u.linkedinUrl}), ${hf.role ?? "?"} @ ${hf.company ?? "?"}, ${hf.school ?? "school n/a"} ${yy(hf.gradYear)}. Tier ${tier}, mobility ${mob.level} (${mob.note}). ${reasonLine(u).replace(/ \[2nd pass[^\]]*\]/, "")}`).join("\n") + "\n"
  );
  console.log(`NYC A/B: ${nyc.length}`);

  // --compare <previous export csv>: who is new, who moved
  const cmpIdx = process.argv.indexOf("--compare");
  if (cmpIdx > 0) {
    const [h, ...prev] = parseCsv(fs.readFileSync(process.argv[cmpIdx + 1], "utf8"));
    const li = h.indexOf("linkedin_url"), ti = h.indexOf("tier"), ni = h.indexOf("name");
    const before = new Map(prev.map((r) => [String(r[li]).toLowerCase().replace(/\/$/, ""), { tier: r[ti], name: r[ni] }]));
    const lines: string[] = [];
    for (const { u, hf, tier } of rows) {
      const key = String(u.linkedinUrl).toLowerCase().replace(/\/$/, "");
      const b = before.get(key);
      const why = u.secondPass?.review?.verdict ?? hf.flags.join("; ");
      if (!b) lines.push(`NEW ${tier}: ${u.name} (${hf.role} @ ${hf.company}) ${u.linkedinUrl} - ${why}`);
      else if (b.tier !== tier) lines.push(`MOVED ${b.tier}->${tier}: ${u.name} ${u.linkedinUrl} - ${why}`);
      before.delete(key);
    }
    for (const [k, b] of before) lines.push(`DROPPED ${b.tier}: ${b.name} ${k}`);
    fs.writeFileSync(OUT + "-changes.txt", lines.join("\n") + "\n");
    console.log(`\nChanges vs ${process.argv[cmpIdx + 1]}: ${lines.length}`);
  }
  console.log(md.join("\n"));
  await client.close();
}
main().catch((e) => { console.error(e); process.exit(1); });
