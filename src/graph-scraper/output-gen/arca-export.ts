// Exports the ranked Arca list: markdown (tiers A/B/C), CSV, skip counts and a manual-check list.
//   npx tsx src/graph-scraper/output-gen/arca-export.ts [--out output/arca-pilot]
import dotenv from "dotenv";
import fs from "fs";
import { MongoClient } from "mongodb";
import { assignTier } from "../../config/arca-filters.js";
import { companyConfig } from "../../config/company.js";
import { loadDedupe } from "../../discovery/dedupe.js";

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
    const tier = assignTier(u.rating, MAX, hf.flags);
    if (!tier) { skip("score below tier C"); continue; }
    rows.push({ u, hf, tier });
    if (hf.flags.some((f: string) => /check manually|placeholder|no current role|outdated/.test(f)))
      manual.push(`${u.name} (${u._id}): ${hf.flags.join("; ")}`);
  }

  rows.sort((a, b) => b.u.rating - a.u.rating);
  const reasonLine = (u: any) =>
    Object.entries(u.criteriaScores ?? {})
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
    for (const { u, hf } of group) {
      n++;
      const flags = hf.flags.length ? " Flags: " + hf.flags.join("; ") + "." : "";
      md.push(`${n}. [${u.name}](${u.linkedinUrl}), ${hf.role} @ ${hf.company}, ${hf.schoolLabel ?? hf.school} ${yy(hf.gradYear)}, ${hf.region} (score ${u.rating}/${MAX}).${flags} ${reasonLine(u)}`);
    }
  }
  md.push("\n## Skipped, by reason\n", ...Object.entries(skips).sort((a, b) => b[1] - a[1]).map(([r, c]) => `- ${c}: ${r}`));
  md.push("\n## Needs manual check\n", ...(manual.length ? manual.map((m) => "- " + m) : ["- none"]));
  md.push("\n_Dedupe against the Notion Hiring ATS is still needed (not readable by tools)._");
  fs.mkdirSync(OUT.includes("/") ? OUT.slice(0, OUT.lastIndexOf("/")) : ".", { recursive: true });
  fs.writeFileSync(OUT + ".md", md.join("\n") + "\n");

  const header = ["name", "github_url", "linkedin_url", "school", "grad_year", "est_yoe", "location", "role", "company", "start_date", "tier", "reason", "github_signal"];
  const csv = [header.join(",")].concat(
    rows.map(({ u, hf, tier }) =>
      [u.name, "https://github.com/" + u._id, u.linkedinUrl, hf.school, hf.gradYear, hf.yoe, hf.region, hf.role, hf.company, hf.startDate, tier, reasonLine(u) + (hf.flags.length ? " | Flags: " + hf.flags.join("; ") : ""), ghSignal(u)].map(csvCell).join(",")
    )
  );
  fs.writeFileSync(OUT + ".csv", csv.join("\n") + "\n");
  console.log(md.join("\n"));
  await client.close();
}
main().catch((e) => { console.error(e); process.exit(1); });
