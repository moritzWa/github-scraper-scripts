// Exports the Quadrillion stream: the team (seeds, verified GitHub or LinkedIn-only) and everything the crawl found
// (tier A/B/C, NYC first) with distance (0 seed, 1, 2, 3) and the path that led to each person.
//   npx tsx src/quadrillion/export.ts --out output/arca-quadrillion
import dotenv from "dotenv";
import fs from "fs";
import { MongoClient } from "mongodb";
import { MOBILITY_RANK } from "../config/mobility.js";
import { linkedinSlug, loadDedupe } from "../discovery/dedupe.js";
import { buildRow } from "../review/row.js";
import { loadConnections } from "../review/signals.js";
import { LIST_LABEL } from "../review/classify.js";

dotenv.config();
const arg = (n: string, d: string) => { const i = process.argv.indexOf("--" + n); return i > 0 ? process.argv[i + 1] : d; };
const OUT = arg("out", "output/arca-quadrillion");
const csvCell = (v: unknown) => { const s = String(v ?? ""); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
const yy = (y: number | null) => (y ? "'" + String(y).slice(2) : "");
const tierRank: Record<string, number> = { A: 0, B: 1, C: 2 };

async function main() {
  const client = new MongoClient(process.env.MONGODB_URI || "mongodb://127.0.0.1:27018");
  await client.connect();
  const users = client.db(process.env.MONGODB_DB).collection<any>("users");
  const connections = loadConnections();
  const known = loadDedupe([process.env.QUAD_DEDUPE_FINAL ?? "~/Desktop/arca-final.csv", "~/Desktop/arca-xai.csv", "~/Desktop/arca-eng-candidates.csv"]);
  const seedInfo: Record<string, any> = JSON.parse(fs.readFileSync("output/quad-seeds.json", "utf8"));

  const docs = await users.find({ quadStream: true }).toArray();
  const nameOf = new Map(docs.map((d) => [String(d._id), d.name || String(d._id)]));
  const pathText = (u: any) => {
    const p: string[] = u.quadPath ?? [];
    return p.map((x) => (x.startsWith("repo:") ? x : nameOf.get(x) ?? x)).concat([]).join(" -> ");
  };

  const rows: any[] = [];
  const seedLines: any[] = [];
  const skips: Record<string, number> = {};
  const skip = (r: string) => { skips[r] = (skips[r] ?? 0) + 1; };

  // seeds: every person from the CSV, in the order of the CSV, with what we could verify
  for (const s of Object.values<any>(seedInfo)) {
    const doc = (s.login ? docs.find((d) => String(d._id) === s.login) : null) ?? docs.find((d) => linkedinSlug(d.linkedinUrl) === linkedinSlug(s.linkedin) || linkedinSlug(d.linkedinSeedUrl) === linkedinSlug(s.linkedin));
    const row = doc && doc.rating != null && doc.arcaFilter ? buildRow(doc, { connections }) : null;
    seedLines.push({ s, doc, row });
  }
  // discovered
  for (const u of docs) {
    if (u.quadSeed) continue;
    if (u.status === "ignored") { skip(u.ignoredReason === "ARCA_FILTER" ? (u.arcaFilter?.skipReasons?.[0] ?? "arca filter").replace(/\(.*\)/, "").trim() : u.ignoredReason === "PRESCREEN" ? "prescreen: " + u.prescreenReason : "github prefilter: " + u.ignoredReason); continue; }
    if (u.status !== "processed" || u.rating == null) { skip("not yet scored (queued)"); continue; }
    if (known.isKnown({ name: u.name, linkedin: u.linkedinUrl })) { skip("already in Arca sheets"); continue; }
    const row = buildRow(u, { connections });
    if (!row) { skip("score below tier C"); continue; }
    rows.push(row);
  }
  rows.sort((a, b) => (a.hf.region === "NYC" ? 0 : a.hf.region === "SF" ? 1 : 2) - (b.hf.region === "NYC" ? 0 : b.hf.region === "SF" ? 1 : 2) || tierRank[a.tier] - tierRank[b.tier] || MOBILITY_RANK[a.mob.level as "high"] - MOBILITY_RANK[b.mob.level as "high"] || b.score - a.score);

  const seedTier = (s: any, doc: any, row: any) => s.skip ? `n/a (${s.skip})` : row ? `${row.tier}${row.list !== "main" && row.list !== "tier_c" ? " (" + LIST_LABEL[row.list as keyof typeof LIST_LABEL] + ")" : ""}${doc?.linkedinOnly ? " (linkedin_only)" : ""}` : doc?.arcaFilter?.skipReasons?.length ? `skipped by hard filters (${doc.arcaFilter.skipReasons.join("; ")})` : doc?.rating != null ? `below tier C (score ${doc.rating})` : "not scored";
  const lifeCell = (r: any) => (r.life.level ? ["", "weak", "moderate", "strong"][r.life.level] : "none");
  const line = (r: any, i: number) => {
    const { u, hf } = r;
    return `${i + 1}. [${u.name}](${u.linkedinUrl}), ${hf.role ?? "?"} @ ${hf.company ?? "?"}, ${hf.schoolLabel ?? hf.school ?? "school n/a"} ${yy(hf.gradYear)}, ${hf.region}. Tier ${r.tier}${r.list !== "main" && r.list !== "tier_c" ? " (" + LIST_LABEL[r.list as keyof typeof LIST_LABEL] + ")" : ""}; distance ${u.quadDistance}; path: ${pathText(u)}; mobility ${r.mob.level} (${r.mob.note}); ${r.ml.tag}; life-sci ${lifeCell(r)}${r.conn ? "; Moritz: " + r.conn : ""}${r.sharedAtCompany ? "; Moritz knows at company: " + r.sharedAtCompany : ""}. ${r.hf.flags.filter((f: string) => /just joined|joined 20/.test(f)).join("; ")} ${(u.secondPass?.review?.verdict ?? "").slice(0, 220)}`;
  };

  const md = ["# Quadrillion team and graph (3 levels)", ""];
  md.push("\n## The Quadrillion team (seeds)\n");
  seedLines.forEach(({ s, doc, row }, i) => {
    const tier = seedTier(s, doc, row);
    md.push(`${i + 1}. [${s.name}](${s.linkedin}), ${(row ?? doc)?.hf?.role ?? doc?.arcaFilter?.role ?? s.headline} @ Quadrillion, ${doc?.arcaFilter?.school ?? "school n/a"}, ${doc?.arcaFilter?.region ?? s.location}. GitHub: ${s.login ? "https://github.com/" + s.login + " (verified: " + s.evidence[0] + ")" : "no verified handle (LinkedIn-only)"}. Tier: ${tier}${row ? "; mobility " + row.mob.level + " (" + row.mob.note + "); " + row.ml.tag + "; life-sci " + lifeCell(row) : ""}${row?.hf.flags.some((f: string) => /just joined/.test(f)) ? "; " + row.hf.flags.find((f: string) => /just joined/.test(f)) : ""}`);
  });
  for (const region of ["NYC", "SF", "UNKNOWN"]) {
    const g = rows.filter((r) => r.hf.region === region || (region === "UNKNOWN" && !["NYC", "SF"].includes(r.hf.region)));
    md.push(`\n## Discovered, ${region} (${g.length})\n`, ...g.map((r, i) => line(r, i)));
  }
  md.push("\n## Skipped, by reason\n", ...Object.entries(skips).sort((a, b) => b[1] - a[1]).map(([r, c]) => `- ${c}: ${r}`));
  fs.writeFileSync(OUT + ".md", md.join("\n") + "\n");

  const header = ["kind", "name", "github_url", "linkedin_url", "school", "grad_year", "location", "role", "company", "start_date", "tier", "list", "tier_before_caps", "quadrillion_distance", "path", "mobility", "mobility_note", "just_joined", "revisit_after", "life_sci_signal", "ml_tag", "moritz_connection", "moritz_connections_at_company", "github_verified", "reason", "flags"];
  const out: string[] = [header.join(",")];
  for (const { s, doc, row } of seedLines)
    out.push(["seed", s.name, s.login ? "https://github.com/" + s.login : "", s.linkedin, doc?.arcaFilter?.school ?? "", doc?.arcaFilter?.gradYear ?? "", doc?.arcaFilter?.region ?? s.location, row?.hf.role ?? s.headline, row?.hf.company ?? "Quadrillion", row?.hf.startDate ?? "", seedTier(s, doc, row), row?.list ?? "", row?.tierRaw ?? "", 0, "", row?.mob.level ?? "", row?.mob.note ?? "", row?.justJoined ? "yes" : "", row?.revisit ?? "", row ? lifeCell(row) : "", row?.ml.tag ?? "", row?.conn ?? "", row?.sharedAtCompany ?? "", s.login ? "yes: " + s.evidence.join("; ") : "no (linkedin_only)", (doc?.secondPass?.review?.verdict ?? doc?.ratingReasoning ?? "").slice(0, 300), row?.hf.flags.join("; ") ?? ""].map(csvCell).join(","));
  for (const r of rows)
    out.push(["discovered", r.u.name, String(r.u._id).startsWith("li:") ? "" : "https://github.com/" + r.u._id, r.u.linkedinUrl, r.hf.school, r.hf.gradYear, r.hf.region, r.hf.role, r.hf.company, r.hf.startDate, r.tier, r.list, r.tierRaw, r.u.quadDistance, pathText(r.u), r.mob.level, r.mob.note, r.justJoined ? "yes" : "", r.revisit, lifeCell(r), r.ml.tag, r.conn, r.sharedAtCompany, "", (r.u.secondPass?.review?.verdict ?? "").slice(0, 300), r.hf.flags.join("; ")].map(csvCell).join(","));
  fs.writeFileSync(OUT + ".csv", out.join("\n") + "\n");
  const byD: Record<string, number> = {};
  for (const r of rows) byD[`d${r.u.quadDistance} ${r.tier}`] = (byD[`d${r.u.quadDistance} ${r.tier}`] ?? 0) + 1;
  console.log("discovered tiered:", rows.length, byD, "NYC", rows.filter((r) => r.hf.region === "NYC").length);
  console.log("skips:", skips);
  await client.close();
}
main().catch((e) => { console.error(e); process.exit(1); });
