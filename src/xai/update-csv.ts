// Patches output/arca-xai-prev.csv: replaces the "ex-xAI (no verified GitHub)" rows with the newly scored results
// (LinkedIn-only or GitHub-verified) and rewrites arca-xai.csv/.md.
//   npx tsx src/xai/update-csv.ts --out output/arca-xai
import dotenv from "dotenv";
import fs from "fs";
import { MongoClient } from "mongodb";
import { linkedinSlug, parseCsv } from "../discovery/dedupe.js";
import { revisitAfter } from "../review/classify.js";
import { buildRow } from "../review/row.js";
import { loadConnections } from "../review/signals.js";

dotenv.config();
const OUT = process.argv.includes("--out") ? process.argv[process.argv.indexOf("--out") + 1] : "output/arca-xai";
const csvCell = (v: unknown) => { const s = String(v ?? ""); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
const tierRank: Record<string, number> = { A: 0, B: 1, C: 2 };
const MOB: Record<string, number> = { high: 0, medium: 1, low: 2 };

async function main() {
  const [header, ...raw] = parseCsv(fs.readFileSync("output/arca-xai-prev.csv", "utf8"));
  const col = (n: string) => header.indexOf(n);
  const plan = JSON.parse(fs.readFileSync("output/nogh-plan.json", "utf8"));
  const gh = JSON.parse(fs.readFileSync("output/nogh-gh.json", "utf8"));
  const client = new MongoClient(process.env.MONGODB_URI || "mongodb://127.0.0.1:27018");
  await client.connect();
  const users = client.db(process.env.MONGODB_DB).collection<any>("users");
  const connections = loadConnections();
  const newlyScored: any[] = [];
  const out: string[][] = [];
  const stats: Record<string, number> = {};
  const bump = (k: string) => { stats[k] = (stats[k] ?? 0) + 1; };

  for (const r of raw) {
    const url = r[col("linkedin_url")];
    const pl = plan[url];
    if (r[col("kind")] !== "ex-xAI (no verified GitHub)" || !pl) { out.push(r); continue; }
    const set = (n: string, v: string) => { r[col(n)] = v; };
    const g = gh[url];
    let doc: any = null;
    if (g?.login) doc = await users.findOne({ _id: g.login, linkedinSeedUrl: url });
    if (!doc) doc = await users.findOne({ _id: "li:" + (linkedinSlug(url) ?? "") });
    if (pl.action === "senior") { set("kind", "ex-xAI senior (no verified GitHub)"); set("tier", "n/a (senior xAI alum: graph seed only, not a candidate)"); set("hard_filter", pl.why); bump("senior"); out.push(r); continue; }
    if (pl.action === "non-engineering") { set("kind", "ex-xAI (non-engineering role)"); set("tier", "n/a (" + pl.why + ")"); bump("non-engineering"); out.push(r); continue; }
    if (pl.action === "skip") { set("kind", "ex-xAI (no verified GitHub)"); set("tier", "skip (" + pl.why + ")"); set("hard_filter", "hard filter: " + pl.why); bump("skipped by hard filters"); out.push(r); continue; }
    if (!doc || doc.rating == null) { set("tier", "n/a (scoring did not complete)"); bump("not completed"); out.push(r); continue; }

    const linkedinOnly = !!doc.linkedinOnly;
    const view = linkedinOnly ? { ...doc, secondPass: undefined } : doc; // no GitHub: no evidence floor / reviewer
    const row = buildRow(view, { connections, exXai: true });
    const skips = doc.arcaFilter?.skipReasons ?? [];
    const tenureOnly = skips.length > 0 && skips.every((x: string) => /^under 11 months/.test(x));
    const hf = doc.arcaFilter ?? {};
    set("kind", linkedinOnly ? "ex-xAI (linkedin_only)" : "ex-xAI primary (GitHub found)");
    if (g?.login && !linkedinOnly) { set("github_url", "https://github.com/" + doc._id); set("verification_evidence", (g.evidence ?? []).join("; ")); set("sources", "Exa LinkedIn alumni; Exa web search (GitHub verified)"); }
    set("region", hf.region ?? r[col("region")]);
    set("school", hf.school ?? r[col("school")]);
    set("hard_filter", skips.length ? "hard filter: " + skips.join("; ") : "passes hard filters");
    if (!row) { set("tier", "below tier C" + (linkedinOnly ? " (linkedin_only)" : "")); bump("below tier C"); out.push(r); continue; }
    let tier = row.tier;
    if (linkedinOnly && tier === "A") tier = "B"; // LinkedIn-only: never A
    const label = tier + (linkedinOnly ? " (linkedin_only)" : "") + (tenureOnly ? ` (revisit after ${revisitAfter(hf.startDate)}: under 11 months at current company)` : row.list !== "main" && row.list !== "tier_c" ? " (" + row.list.replace(/_/g, " ") + ")" : "");
    set("tier", label);
    set("mobility", row.mob.level); set("mobility_note", row.mob.note);
    set("life_sci_signal", row.life.level ? row.life.reason : "none"); set("ml_tag", row.ml.tag);
    set("reason", linkedinOnly ? (doc.ratingReasoning ?? "").split(" | ").slice(0, 3).map((x: string) => x.replace(/^[a-z_]+=\d: /, "")).join(" ").slice(0, 300) : (doc.secondPass?.review?.verdict ?? ""));
    bump(linkedinOnly ? "linkedin_only scored" : "GitHub found and scored");
    out.push(r);
    newlyScored.push({ r, tier, row, tenureOnly, linkedinOnly, region: hf.region ?? "" });
  }

  // The same person can appear twice under linkedin.com/in/x and www.linkedin.com/in/x: keep one row (prefer the one with a GitHub handle)
  const bySlug = new Map<string, string[]>();
  for (const r of out) {
    const k = linkedinSlug(r[col("linkedin_url")]) ?? r[col("name")] + r[col("github_url")];
    const cur = bySlug.get(k);
    if (!cur || (!cur[col("github_url")] && r[col("github_url")])) bySlug.set(k, r);
  }
  const dedupedRows = [...bySlug.values()];
  out.length = 0;
  out.push(...dedupedRows);
  const order = (r: string[]) => (r[col("xai_status")] === "ex-xAI" ? 0 : 1);
  const tierOf = (r: string[]) => { const t = r[col("tier")]; return /^[ABC]\b/.test(t) ? tierRank[t[0]] : 9; };
  out.sort((a, b) => order(a) - order(b) || tierOf(a) - tierOf(b) || (MOB[a[col("mobility")]] ?? 9) - (MOB[b[col("mobility")]] ?? 9) || a[0].localeCompare(b[0]));
  fs.writeFileSync(OUT + ".csv", [header.join(",")].concat(out.map((r) => r.map(csvCell).join(","))).join("\n") + "\n");

  const line = (r: string[], i: number) => `${i + 1}. [${r[0]}](${r[col("linkedin_url")] || r[col("github_url")]}), ${r[col("xai_role")] || "xAI"} ${r[col("xai_from")]}..${r[col("xai_to")]}; now ${r[col("current_role")] ? r[col("current_role")] + " @ " : ""}${r[col("current_employer")] || "?"}; ${r[col("location")] || "?"}; ${r[col("school")] || "school n/a"}. ${r[col("github_url")] ? "GitHub " + r[col("github_url")].replace("https://github.com/", "") + "." : "No verified GitHub."} Tier: ${r[col("tier")]}${r[col("mobility")] ? ", mobility " + r[col("mobility")] + " (" + r[col("mobility_note")] + ")" : ""}${r[col("life_sci_signal")] && r[col("life_sci_signal")] !== "none" ? ", life-sci: " + r[col("life_sci_signal")] : ""}${r[col("ml_tag")] ? ", " + r[col("ml_tag")] : ""}${r[col("already_in_arca_sheets")] ? " [already in Arca sheets]" : ""}. ${r[col("reason")]}`;
  const kinds = (ks: string[], filter?: (r: string[]) => boolean) => out.filter((r) => ks.includes(r[col("kind")]) && (!filter || filter(r)));
  const md = ["# xAI alumni and current staff found for Arca", ""];
  const section = (title: string, rs: string[][]) => { md.push(`\n## ${title} (${rs.length})\n`); rs.forEach((r, i) => md.push(line(r, i))); };
  section("Ex-xAI, scored candidates (verified GitHub)", kinds(["ex-xAI primary", "ex-xAI primary (GitHub found)"]));
  section("Ex-xAI, scored from LinkedIn only (linkedin_only: capped at B, never A)", kinds(["ex-xAI (linkedin_only)"]).filter((r) => /^[ABC]\b/.test(r[col("tier")])));
  section("Ex-xAI senior alumni (graph seeds only, not candidates)", kinds(["ex-xAI senior (seed)", "ex-xAI senior (no verified GitHub)"]).filter((r) => r[col("region")] !== "OTHER"));
  section("Ex-xAI not scored (hard-filter skips, below tier C, non-engineering roles; NYC/SF/unknown only)", kinds(["ex-xAI (no verified GitHub)", "ex-xAI (linkedin_only)", "ex-xAI (non-engineering role)"]).filter((r) => !/^[ABC]\b/.test(r[col("tier")]) && r[col("region")] !== "OTHER"));
  section("Current xAI with a verified GitHub handle (graph seeds)", kinds(["current xAI"]));
  md.push(`\n_Current xAI without a GitHub handle (${kinds(["current xAI (no verified GitHub)"]).length}) and ex-xAI outside NYC/SF are in the CSV only._`);
  fs.writeFileSync(OUT + ".md", md.join("\n") + "\n");

  // best 10 of the newly scored: NYC first, then tier, then mobility
  const seenBest = new Set<string>();
  for (let i = newlyScored.length - 1; i >= 0; i--) { const k = linkedinSlug(newlyScored[i].r[col("linkedin_url")]) ?? String(i); if (seenBest.has(k)) newlyScored.splice(i, 1); else seenBest.add(k); }
  newlyScored.sort((a, b) => (a.region === "NYC" ? 0 : 1) - (b.region === "NYC" ? 0 : 1) || tierRank[a.tier] - tierRank[b.tier] || (MOB[a.row.mob.level] ?? 9) - (MOB[b.row.mob.level] ?? 9) || b.row.score - a.row.score);
  const best = newlyScored.slice(0, 10).map((x, i) => `${i + 1}. [${x.r[0]}](${x.r[col("linkedin_url")]}), ${x.r[col("current_role")] || x.r[col("xai_role")]} @ ${x.r[col("current_employer")] || "?"} (ex-xAI ${x.r[col("xai_from")]}..${x.r[col("xai_to")]}), ${x.r[col("school")] || "school n/a"}, ${x.region || "?"}. ${x.r[col("tier")]}; mobility ${x.row.mob.level}. ${x.r[col("reason")].slice(0, 160)}`);
  fs.writeFileSync(OUT + "-best10.md", "# Best 10 newly scored ex-xAI (NYC first)\n\n" + best.join("\n") + "\n");
  console.log(stats);
  console.log(best.join("\n"));
  await client.close();
}
main().catch((e) => { console.error(e); process.exit(1); });
