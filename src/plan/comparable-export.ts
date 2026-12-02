// Writes arca-comparable-to-moritz.md/.csv, arca-comparable-life-science.csv and arca-top20-reachable.csv(+ -urls.txt).
//   npx tsx src/plan/comparable-export.ts <outDir> [previous-comparable.csv]
// Pipeline: reachability gate (R3 out) -> score 30 eng / 15 tier-1 / 35 founder / 10 life-science -> R1 above R2 on ties.
import fs from "fs";
import { parseCsv, linkedinSlug } from "../discovery/dedupe.js";
import { WEIGHTS } from "./comparable-features.js";
import { bucket, rankEligible, ReachCheck, scoreOne, Scored, Verified } from "./comparable-score.js";
import type { Ranked } from "./comparable.js";

const outDir = process.argv[2] ?? "output";
const prevCsv = process.argv[3];
const d = JSON.parse(fs.readFileSync("output/comparable-ranked.json", "utf8"));
const ver: Verified = JSON.parse(fs.readFileSync("output/comparable-verified.json", "utf8"));
const checks: Record<string, ReachCheck> = fs.existsSync("output/reach-checks.json") ? JSON.parse(fs.readFileSync("output/reach-checks.json", "utf8")) : {};
const csvCell = (v: unknown) => { const s = String(v ?? ""); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
const anchorR: Ranked = d.anchor;
const all: Scored[] = (d.ranked as Ranked[]).map((r) => scoreOne(r, ver, checks));
const anchor = scoreOne(anchorR, ver, checks);
const eligible = rankEligible(all);
const anchorPos = eligible.filter((s) => bucket(s) > bucket(anchor) || (bucket(s) === bucket(anchor) && s.total > anchor.total)).length + 1;

function autoWhy(s: Scored) {
  const f = s.r.f, bits: string[] = [];
  if (f.tech.engYears >= 3) bits.push(`${f.tech.engYears.toFixed(1)} engineering years`);
  if (f.tier1.lines.length) bits.push(f.tier1.lines[0].split(" (")[0]);
  if (f.founder.lines.length) bits.push(f.founder.lines[0].split(" (")[0]);
  if (s.lifeGrade === "strong" || s.lifeGrade === "moderate") bits.push(`${s.lifeGrade} life-science signal`);
  return bits.join("; ");
}

function row(s: Scored, rank: number | string) {
  const r = s.r, f = r.f, v = ver[r.id], c = checks[r.id];
  const outcomes = v ? v.founder_companies.map((x: any) => `${x.company} (${x.role}, ${x.dates}): ${x.outcome} [${x.source}]`).join(" | ") : f.founder.outcome.join("; ");
  const unverified = [v?.unverified ?? "founder outcomes, tier-1 role scope and life-science work are from LinkedIn/GitHub only (not web-checked)"];
  if (!s.reachChecked) unverified.push("reachability not web-checked (profile facts only)");
  return {
    rank, name: r.name, linkedin_url: r.linkedin, github_url: r.github, school: f.school, grad_year: f.gradYear ?? "", grad_year_status: f.gradVerified, location: f.location,
    reachability_class: s.reach.cls, reachability_reason: s.reach.reason + (c?.summary ? ` || web check: ${c.summary}` : ""), reachability_checked: s.reachChecked ? "yes" : "no", sanity_flags: s.sanity.join("; "),
    current_role: f.current, employers_and_roles: f.rolesSummary, tier1_engineering_evidence: f.tier1.lines.join(" | ") + (v ? ` || checked: ${v.tier1_verdict}` : ""),
    founder_roles: f.founder.lines.join(" | "), founder_outcome: outcomes || "none found in profile",
    life_science_grade: s.lifeGrade, life_science_evidence: s.lifeEv, availability: `${s.reach.cls}: ${s.reach.reason}${s.reach.flags.length ? " (" + s.reach.flags.join(", ") + ")" : ""}`,
    github_evidence: f.tech.github, second_pass: f.tech.secondPass,
    score: s.total.toFixed(1), tech: f.tech.score.toFixed(0), tier1: f.tier1.score.toFixed(0), founder: s.founder.toFixed(0), life: s.life.toFixed(0), availability_score: f.avail.score.toFixed(0),
    sheet_tier: r.sheet.tier, sheet_list: r.sheet.list, review_status: r.sheet.review, outreach_priority: r.sheet.priority,
    deep_verified: v ? "yes" : "no", why_comparable: v?.why_comparable ?? autoWhy(s), unverified: unverified.join("; "),
    red_flags: v?.red_flags ?? "", location_note: v?.location_note ?? "",
  };
}

const rows = eligible.map((s, i) => row(s, i + 1));
const header = Object.keys(rows[0]);
const toCsv = (rs: any[], h = header) => [h.join(",")].concat(rs.map((r) => h.map((k) => csvCell(r[k])).join(","))).join("\n");
fs.writeFileSync(`${outDir}/arca-comparable-to-moritz.csv`, toCsv(rows.slice(0, 400)));

// R3 who scored high before the gate
const r3 = all.filter((s) => s.reach.cls === "R3" && !s.excluded).sort((a, b) => b.total - a.total);
const r3Rows = r3.map((s, i) => row(s, `R3-${i + 1}`));
fs.writeFileSync(`${outDir}/arca-comparable-unlikely-to-join.csv`, toCsv(r3Rows.slice(0, 200)));

// previous top 60 (ranking before the gate) -> how many are R3 now
let prevTop = 0, prevR3 = 0; const prevR3Names: string[] = [];
if (prevCsv && fs.existsSync(prevCsv)) {
  const [h, ...pr] = parseCsv(fs.readFileSync(prevCsv, "utf8"));
  const bySlug = new Map(all.map((s) => [linkedinSlug(s.r.linkedin) ?? "", s]));
  for (const x of pr.slice(0, 60)) {
    prevTop++;
    const s = bySlug.get(linkedinSlug(x[h.indexOf("linkedin_url")]) ?? "");
    if (s?.reach.cls === "R3") { prevR3++; prevR3Names.push(`${x[h.indexOf("name")]} (${s.reach.reason.slice(0, 70)})`); }
  }
}

// top 20 reachable
const top20 = rows.slice(0, 20);
const t20h = ["linkedin_url", "rank", "name", "current_role", "reachability_class", "reachability_reason", "score", "founder_outcome"];
fs.writeFileSync(`${outDir}/arca-top20-reachable.csv`, toCsv(top20, t20h));
fs.writeFileSync(`${outDir}/arca-top20-reachable-urls.txt`, top20.map((r) => r.linkedin_url).join("\n") + "\n");

// life-science list: eligible, web-checked, strong or moderate
const lifeList = eligible.filter((s) => ver[s.r.id] && ["strong", "moderate"].includes(s.lifeGrade)).sort((a, b) => b.life - a.life || b.total - a.total).slice(0, 20);
const lifeRows = lifeList.map((s, i) => ({ ...row(s, i + 1), overall_rank: eligible.indexOf(s) + 1 }));
fs.writeFileSync(`${outDir}/arca-comparable-life-science.csv`, toCsv(lifeRows, [...header, "overall_rank"]));

const line = (r: any) => `**${r.rank}. ${r.name}** (${r.location}, score ${r.score}; tech ${r.tech}, tier-1 ${r.tier1}, founder ${r.founder}, life-sci ${r.life_science_grade}, reachability ${r.reachability_class})\n- ${r.current_role}. [LinkedIn](${r.linkedin_url}) / [GitHub](${r.github_url}). School: ${r.school}; graduated ${r.grad_year || "?"} (${r.grad_year_status}, informational).\n- Reachability ${r.reachability_class}: ${r.reachability_reason}${r.sanity_flags ? "\n- Sanity flags: " + r.sanity_flags : ""}\n- Roles: ${r.employers_and_roles}\n- Tier-1 engineering: ${r.tier1_engineering_evidence || "none found"}\n- Founder: ${r.founder_roles || "none"} -> ${r.founder_outcome}\n- Life sciences (${r.life_science_grade}): ${r.life_science_evidence}\n- Why comparable: ${r.why_comparable}\n- Unverified: ${r.unverified}${r.red_flags ? "\n- Red flags: " + r.red_flags : ""}${r.location_note ? "\n- Location: " + r.location_note : ""}`;

const ar = row(anchor, "anchor");
const checked = Object.keys(checks).length;
const md = [
  "# Candidates comparable to Moritz (reachable only)",
  `Generated ${new Date().toISOString().slice(0, 10)}. ${all.length} people with cached LinkedIn data in NYC/SF (or unknown), including those previously skipped only for years since undergrad. ${all.filter((s) => s.excluded).length} excluded by title/contractor guards. Graduation year is informational only.`,
  `**Hireability gate (hard filter, before scoring).** R3 unreachable = current founder/CEO/CTO of a company with a \$5M+ raise, Series A+, unicorn valuation, 50+ employees, 100k+ users, \$1M+ ARR, YC with a \$3M+ round or fast growth; joined a frontier lab or hot company within 12 months (frontier labs: under 24); senior/staff at a hot company under 3 years; acquirer team lead in an earn-out year; investors, public figures, C-level/VP at established organizations; non-engineering current role; implausible data. R1 = between roles, stealth/independent, ended or stalled tiny company. R2 = everyone else reachable (employee at a non-hot company, seed-stage founder under \$5M with no big traction, founding engineer at a small company). Only R1/R2 are ranked: ${eligible.length} of ${all.length - all.filter((s) => s.excluded).length}; ${r3.length} are R3. ${checked} people had reachability web-checked (Exa snippets + LLM that saw only the profile and snippets).`,
  `**Score** = ${WEIGHTS.founder * 100}% founder track record + ${WEIGHTS.tech * 100}% engineering ability + ${WEIGHTS.tier1 * 100}% tier-1 engineering + ${WEIGHTS.life * 100}% life-science bonus. Availability is not weighted: within a 2-point score band R1 sorts above R2.`,
  prevTop ? `**Previous top 60 (before the gate): ${prevR3} are now R3.**` : "",
  "## Calibration anchor: Moritz",
  `Classified honestly by the same rules: **${anchor.reach.cls}** (${anchor.reach.reason}). He is the founder of the hiring company, so he is not a candidate. If ranked among the eligible, he would be **#${anchorPos} of ${eligible.length + 1}**.\n\n${line({ ...ar, rank: "anchor" })}`,
  "## Top 25 reachable",
  ...rows.slice(0, 25).map(line),
  "## Unlikely to join (excluded, R3) with reasons",
  "These scored high before the gate. Reason is the first rule that fired; the web-check line shows the evidence.",
  ...r3Rows.slice(0, 60).map((r) => `- **${r.name}** (score ${r.score}) ${r.current_role}: ${r.reachability_reason}`),
  prevR3Names.length ? `### Previous top 60 that are now R3 (${prevR3Names.length})\n${prevR3Names.map((n) => "- " + n).join("\n")}` : "",
  "## Best life-science candidates (reachable, web-checked, strong or moderate)",
  ...lifeRows.map((r: any) => line(r) + `\n- Overall reachable rank: #${r.overall_rank}`),
  "## Reachable ranks 26-100",
  ...rows.slice(25, 100).map((r) => `${r.rank}. ${r.name} | ${r.current_role} | ${r.reachability_class} | score ${r.score} | ${r.why_comparable} | ${r.linkedin_url}`),
  "## Excluded by title / contractor guards",
  d.excluded.map((e: any) => `${e.name} (${e.why})`).slice(0, 80).join("; "),
].filter(Boolean).join("\n\n");
fs.writeFileSync(`${outDir}/arca-comparable-to-moritz.md`, md);
console.log("eligible", eligible.length, "R3", r3.length, "anchor", anchor.reach.cls, "pos", anchorPos, "prevTop60 R3", prevR3, "life list", lifeRows.length);
console.log(top20.map((r) => `${r.rank} ${r.name} | ${r.current_role.slice(0, 40)} | ${r.reachability_class} | ${r.score} | ${r.reachability_reason.slice(0, 80)}`).join("\n"));
