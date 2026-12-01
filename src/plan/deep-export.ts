// ~/Desktop/arca-deep.md/.csv: everyone the deep crawl scored and tiered (A/B/C), NYC first, with level, edge type and parent chain.
//   npx tsx src/plan/deep-export.ts --out output/arca-deep
import dotenv from "dotenv";
import fs from "fs";
import { MongoClient } from "mongodb";
import { MOBILITY_RANK } from "../config/mobility.js";
import { loadDedupe } from "../discovery/dedupe.js";
import { LIST_LABEL } from "../review/classify.js";
import { buildRow } from "../review/row.js";
import { loadConnections } from "../review/signals.js";

dotenv.config();
const OUT = process.argv.includes("--out") ? process.argv[process.argv.indexOf("--out") + 1] : "output/arca-deep";
const csvCell = (v: unknown) => { const s = String(v ?? ""); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
const yy = (y: number | null) => (y ? "'" + String(y).slice(2) : "");
const tierRank: Record<string, number> = { A: 0, B: 1, C: 2 };

async function main() {
  const client = new MongoClient(process.env.MONGODB_URI || "mongodb://127.0.0.1:27018");
  await client.connect();
  const users = client.db(process.env.MONGODB_DB).collection<any>("users");
  const connections = loadConnections();
  const known = loadDedupe(["~/.local/share/arca-scraper-backups/pre-top500-arca-final.csv", "~/Desktop/arca-xai.csv", "~/Desktop/arca-quadrillion.csv", "~/Desktop/arca-eng-candidates.csv"]);
  const rows: any[] = [];
  const skips: Record<string, number> = {};
  const skip = (k: string) => { skips[k] = (skips[k] ?? 0) + 1; };
  for await (const u of users.find({ deepStream: true })) {
    if (u.status === "pending") { skip("queued, not scored"); continue; }
    if (u.status === "ignored") { skip(u.ignoredReason === "ARCA_FILTER" ? (u.arcaFilter?.skipReasons?.[0] ?? "arca filter").replace(/\(.*\)/, "").trim() : u.ignoredReason === "PRESCREEN" ? "prescreen" : "github prefilter: " + u.ignoredReason); continue; }
    if (u.rating == null) { skip("no rating"); continue; }
    if (known.isKnown({ name: u.name, linkedin: u.linkedinUrl })) { skip("already in Arca sheets"); continue; }
    const row = buildRow(u, { connections });
    if (!row) { skip("score below tier C"); continue; }
    rows.push(row);
  }
  rows.sort((a, b) => (a.hf.region === "NYC" ? 0 : a.hf.region === "SF" ? 1 : 2) - (b.hf.region === "NYC" ? 0 : b.hf.region === "SF" ? 1 : 2) || tierRank[a.tier] - tierRank[b.tier] || a.u.deepLevel - b.u.deepLevel || MOBILITY_RANK[a.mob.level as "high"] - MOBILITY_RANK[b.mob.level as "high"] || b.score - a.score);
  const life = (r: any) => (r.life.level ? ["", "weak", "moderate", "strong"][r.life.level] + ": " + r.life.reason : "none");
  const md = ["# Deep crawl: new people (tier A/B/C), NYC first", "", `Level 1 = followers/following/peers of our best people, ranked; level 2 = followers/following of level-1 tier A/B; level 3 = same from level 2. Pass 1 = gpt-4o-mini prefilter then gpt-4.1; second-pass repo review only where noted.`, ""];
  for (const region of ["NYC", "SF", "OTHER"]) {
    const g = rows.filter((r) => (region === "OTHER" ? !["NYC", "SF"].includes(r.hf.region) : r.hf.region === region));
    md.push(`\n## ${region} (${g.length})\n`);
    g.forEach((r, i) => md.push(`${i + 1}. [${r.u.name}](${r.u.linkedinUrl}), ${r.hf.role ?? "?"} @ ${r.hf.company ?? "?"}, ${r.hf.schoolLabel ?? r.hf.school ?? "school n/a"} ${yy(r.hf.gradYear)}. Tier ${r.tier}${r.list !== "main" && r.list !== "tier_c" ? " (" + LIST_LABEL[r.list as keyof typeof LIST_LABEL] + ")" : ""}; level ${r.u.deepLevel} via ${r.u.deepEdge}; path: ${r.u.deepPath}; mobility ${r.mob.level} (${r.mob.note}); ${r.ml.tag}; life-sci ${life(r)}${r.justJoined ? "; JUST JOINED, revisit date " + r.revisit : ""}${r.conn ? "; Moritz: " + r.conn : ""}${r.sharedAtCompany ? "; Moritz knows at company: " + r.sharedAtCompany : ""}. ${(r.u.secondPass?.review?.verdict ?? "pass 1 only: " + (r.u.ratingReasoning ?? "").split(" | ").slice(0, 2).map((x: string) => x.replace(/^[a-z_]+=\d: /, "")).join(" ")).slice(0, 260)}`));
  }
  md.push("\n## Not tiered, by reason\n", ...Object.entries(skips).sort((a, b) => b[1] - a[1]).map(([k, v]) => `- ${v}: ${k}`));
  fs.writeFileSync(OUT + ".md", md.join("\n") + "\n");
  const header = ["level", "edge_type", "path", "name", "github_url", "linkedin_url", "school", "grad_year", "location", "role", "company", "start_date", "tier", "list", "tier_before_caps", "mobility", "mobility_note", "just_joined", "revisit_after", "life_sci_signal", "ml_tag", "moritz_connection", "moritz_connections_at_company", "pass1_model", "second_pass", "reason", "flags"];
  fs.writeFileSync(OUT + ".csv", [header.join(",")].concat(rows.map((r) => [r.u.deepLevel, r.u.deepEdge, r.u.deepPath, r.u.name, "https://github.com/" + r.u._id, r.u.linkedinUrl, r.hf.school, r.hf.gradYear, r.hf.region, r.hf.role, r.hf.company, r.hf.startDate, r.tier, r.list, r.tierRaw, r.mob.level, r.mob.note, r.justJoined ? "yes" : "", r.revisit, life(r), r.ml.tag, r.conn, r.sharedAtCompany, r.u.ratingModel ?? "", r.u.secondPass ? "yes" : "no", (r.u.secondPass?.review?.verdict ?? (r.u.ratingReasoning ?? "")).slice(0, 300), r.hf.flags.join("; ")].map(csvCell).join(","))).join("\n") + "\n");
  const byLevel: Record<string, number> = {};
  for (const r of rows) byLevel[`L${r.u.deepLevel} ${r.tier}`] = (byLevel[`L${r.u.deepLevel} ${r.tier}`] ?? 0) + 1;
  console.log("tiered", rows.length, byLevel, "NYC", rows.filter((r) => r.hf.region === "NYC").length);
  console.log("not tiered:", skips);
  await client.close();
}
main().catch((e) => { console.error(e); process.exit(1); });
