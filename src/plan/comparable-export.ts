// Writes ~/Desktop/arca-comparable-to-moritz.md/.csv and the life-science list from output/comparable-ranked.json
// and output/comparable-verified.json.
//   npx tsx src/plan/comparable-export.ts <outDir>
import fs from "fs";
import { WEIGHTS } from "./comparable-features.js";
import type { Ranked } from "./comparable.js";

const outDir = process.argv[2] ?? "output";
const d = JSON.parse(fs.readFileSync("output/comparable-ranked.json", "utf8"));
const ver: Record<string, any> = fs.existsSync("output/comparable-verified.json") ? JSON.parse(fs.readFileSync("output/comparable-verified.json", "utf8")) : {};
const csvCell = (v: unknown) => { const s = String(v ?? ""); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
const ranked: Ranked[] = d.ranked;
const anchor: Ranked = d.anchor;

// Verified people: replace the text-derived founder outcome and life-science grade by the checked ones.
function adjust(r: Ranked) {
  const v = ver[r.id];
  const f = r.f;
  let founder = f.founder.score, life = f.life.score, lifeGrade: string = f.life.grade, lifeEv = f.life.evidence;
  let avail = f.avail.score, availEv = f.avail.evidence;
  if (v) {
    const years = Math.min(f.founder.years, 5) / 5 * 40;
    const o = (v.funding_confirmed ? 22 : 0) + (v.accelerator_confirmed ? 14 : 0) + (v.exit_confirmed ? 24 : 0) + (v.traction_confirmed ? 16 : 0);
    founder = years + Math.min(o, 60);
    lifeGrade = v.life_sci_grade; lifeEv = v.life_sci_evidence;
    life = lifeGrade === "strong" ? 100 : lifeGrade === "moderate" ? 60 : lifeGrade === "weak" ? 20 : 0;
    // checked founder of a funded / accelerated / acquired / traction company who is still there is tied to it
    const stillThere = (v.founder_companies ?? []).some((c: any) => /present|now|current/i.test(c.dates ?? "") && !/^stealth/i.test(c.company) && !/founding engineer/i.test(c.role ?? ""));
    if (stillThere && (v.funding_confirmed || v.accelerator_confirmed || v.traction_confirmed) && avail > 25) { avail = 25; availEv += "; checked: still founder of a funded/traction company"; }
    if (/not likely|unlikely|low availability|availability likely low/i.test(v.availability_note ?? "") && avail > 25) { avail = 25; availEv += `; checked: ${v.availability_note}`; }
  }
  const total = f.tech.score * WEIGHTS.tech + f.tier1.score * WEIGHTS.tier1 + founder * WEIGHTS.founder + life * WEIGHTS.life + avail * WEIGHTS.avail;
  return { total, founder, life, lifeGrade, lifeEv, avail, availEv };
}
const adj = new Map<string, ReturnType<typeof adjust>>();
for (const r of [...ranked, anchor]) adj.set(r.id, adjust(r));
const sorted = [...ranked].sort((a, b) => adj.get(b.id)!.total - adj.get(a.id)!.total);
const anchorPos = sorted.filter((r) => adj.get(r.id)!.total > adj.get(anchor.id)!.total).length + 1;

function row(r: Ranked, rank: number | string) {
  const f = r.f, a = adj.get(r.id)!, v = ver[r.id];
  const outcomes = v ? v.founder_companies.map((c: any) => `${c.company} (${c.role}, ${c.dates}): ${c.outcome} [${c.source}]`).join(" | ") : f.founder.outcome.join("; ");
  return {
    rank, name: r.name, linkedin_url: r.linkedin, github_url: r.github, school: f.school, grad_year: f.gradYear ?? "", grad_year_status: f.gradVerified, location: f.location,
    current_role: f.current, employers_and_roles: f.rolesSummary, tier1_engineering_evidence: f.tier1.lines.join(" | ") + (v ? ` || checked: ${v.tier1_verdict}` : ""),
    founder_roles: f.founder.lines.join(" | "), founder_outcome: outcomes || "none found in profile",
    life_science_grade: a.lifeGrade, life_science_evidence: a.lifeEv, availability: a.availEv,
    github_evidence: f.tech.github, second_pass: f.tech.secondPass,
    score: a.total.toFixed(1), tech: f.tech.score.toFixed(0), tier1: f.tier1.score.toFixed(0), founder: a.founder.toFixed(0), life: a.life.toFixed(0), availability_score: a.avail.toFixed(0),
    sheet_tier: r.sheet.tier, sheet_list: r.sheet.list, review_status: r.sheet.review, outreach_priority: r.sheet.priority,
    deep_verified: v ? "yes" : "no", why_comparable: v?.why_comparable ?? autoWhy(r), unverified: v?.unverified ?? "founder outcomes, tier-1 role scope and life-science work are from LinkedIn/GitHub only (not web-checked)",
    red_flags: v?.red_flags ?? "", location_note: v?.location_note ?? "",
  };
}
function autoWhy(r: Ranked) {
  const f = r.f, bits: string[] = [];
  if (f.tech.engYears >= 3) bits.push(`${f.tech.engYears.toFixed(1)} engineering years`);
  if (f.tier1.lines.length) bits.push(f.tier1.lines[0].split(" (")[0]);
  if (f.founder.lines.length) bits.push(f.founder.lines[0].split(" (")[0]);
  if (f.life.grade === "strong" || f.life.grade === "moderate") bits.push(`${f.life.grade} life-science signal`);
  return bits.join("; ");
}

const rows = sorted.map((r, i) => row(r, i + 1));
const header = Object.keys(rows[0]);
const toCsv = (rs: any[]) => [header.join(",")].concat(rs.map((r) => header.map((h) => csvCell(r[h])).join(","))).join("\n");
fs.writeFileSync(`${outDir}/arca-comparable-to-moritz.csv`, toCsv(rows.slice(0, 400)));

// life-science list: verified strong/moderate only
const lifeList = sorted.filter((r) => ver[r.id] && ["strong", "moderate"].includes(adj.get(r.id)!.lifeGrade)).sort((a, b) => (adj.get(b.id)!.life - adj.get(a.id)!.life) || adj.get(b.id)!.total - adj.get(a.id)!.total).slice(0, 20);
const lifeRows = lifeList.map((r, i) => ({ ...row(r, i + 1), overall_rank: sorted.indexOf(r) + 1 }));
const lh = [...header, "overall_rank"];
fs.writeFileSync(`${outDir}/arca-comparable-life-science.csv`, [lh.join(",")].concat(lifeRows.map((r: any) => lh.map((h) => csvCell(r[h])).join(","))).join("\n"));

const line = (r: any) => `**${r.rank}. ${r.name}** (${r.location}, score ${r.score}; tech ${r.tech}, tier-1 ${r.tier1}, founder ${r.founder}, life-sci ${r.life_science_grade}, availability ${r.availability_score})\n- ${r.current_role}. [LinkedIn](${r.linkedin_url}) / [GitHub](${r.github_url}). School: ${r.school}; graduated ${r.grad_year || "?"} (${r.grad_year_status}, informational).\n- Roles: ${r.employers_and_roles}\n- Tier-1 engineering: ${r.tier1_engineering_evidence || "none found"}\n- Founder: ${r.founder_roles || "none"} -> ${r.founder_outcome}\n- Life sciences (${r.life_science_grade}): ${r.life_science_evidence}\n- Availability: ${r.availability}\n- Why comparable: ${r.why_comparable}\n- Unverified: ${r.unverified}${r.red_flags ? "\n- Red flags: " + r.red_flags : ""}${r.location_note ? "\n- Location: " + r.location_note : ""}${r.sheet_tier || r.review_status ? `\n- Sheet: tier ${r.sheet_tier || "-"} / ${r.sheet_list || "-"}${r.review_status ? "; reviewed: " + r.outreach_priority : ""}` : "\n- Not in the main sheet (unrated or below the old score cut)"}`;

const a = anchor.f, ar = row(anchor, "anchor");
const alt = (r: Ranked) => { const x = adj.get(r.id)!; return r.f.tech.score * 0.35 + r.f.tier1.score * 0.15 + x.founder * 0.3 + x.life * 0.05 + x.avail * 0.15; };
const altPos = ranked.filter((r) => alt(r) > alt(anchor)).length + 1;
console.log("anchor parts", a.tech.score.toFixed(0), a.tier1.score.toFixed(0), adj.get(anchor.id)!.founder.toFixed(0), "alt-weights rank", altPos);
const md = [
  "# Candidates comparable to Moritz",
  `Generated ${new Date().toISOString().slice(0, 10)}. Population ${d.population} people with NYC/SF (or unknown) location and cached LinkedIn data, ${d.tooSeniorIncluded} of them previously skipped only for years since undergrad (ranked on merit here). ${d.excluded.length} excluded (non-engineering titles, marketplace-contractor only). Graduation year is shown for information only and is not scored.`,
  `Score = ${WEIGHTS.tech * 100}% engineering ability + ${WEIGHTS.tier1 * 100}% tier-1 engineering + ${WEIGHTS.founder * 100}% founder track record + ${WEIGHTS.avail * 100}% availability + ${WEIGHTS.life * 100}% life-science bonus. People in the checked pool (${Object.keys(ver).length}) had founder outcomes and life-science work checked on the web by an LLM that saw only the profile and Exa snippets.`,
  "## Calibration anchor: Moritz",
  `Moritz would rank **#${anchorPos} of ${sorted.length}** with these features (tech ${a.tech.score.toFixed(0)}, tier-1 ${a.tier1.score.toFixed(0)}, founder ${adj.get(anchor.id)!.founder.toFixed(0)}; with a founder-heavy weighting of 35/15/30/5/15 he would be #${altPos}). His tier-1 engineering score is low because the only top-employer engineering role on LinkedIn is Rogo (6 months), so the 25% tier-1 weight is what keeps him out of the top 25 (LinkedIn via Exa plus GitHub, ${ver[anchor.id] ? "web-checked" : "not web-checked"}).\n\n${line({ ...ar, rank: "anchor" })}`,
  "## Top 25 by comparability",
  ...rows.slice(0, 25).map(line),
  "## Best life-science candidates (top 20, web-checked, strong or moderate)",
  ...lifeRows.map((r: any) => line(r) + `\n- Overall comparable rank: #${r.overall_rank}`),
  "## Ranks 26-100 (one line each)",
  ...rows.slice(25, 100).map((r) => `${r.rank}. ${r.name} | ${r.current_role} | score ${r.score} | ${r.why_comparable} | ${r.linkedin_url}`),
  "## Excluded",
  d.excluded.map((e: any) => `${e.name} (${e.why})`).slice(0, 80).join("; "),
].join("\n\n");
fs.writeFileSync(`${outDir}/arca-comparable-to-moritz.md`, md);
console.log("rows", rows.length, "life list", lifeRows.length, "anchor position", anchorPos, "verified", Object.keys(ver).length);
console.log(rows.slice(0, 30).map((r) => `${r.rank} ${r.name} | ${r.current_role.slice(0, 36)} | ${r.score} | v=${r.deep_verified} | f=${r.founder} life=${r.life_science_grade}`).join("\n"));
