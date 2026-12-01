// ~/Desktop/arca-review-top.csv: main-list tier A/B people Moritz has not reviewed yet (review_status empty), NYC first, then SF.
//   npx tsx src/plan/review-top.ts output/arca-final-new.csv output/arca-review-top.csv
import fs from "fs";
import { parseCsv } from "../discovery/dedupe.js";

const [inFile, outFile] = process.argv.slice(2);
const [h, ...rows] = parseCsv(fs.readFileSync(inFile, "utf8"));
const c = (n: string) => h.indexOf(n);
const csvCell = (v: unknown) => { const s = String(v ?? ""); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
const region = (loc: string) => (loc === "NYC" ? 0 : loc === "SF" ? 1 : 2);
const sel = rows.filter((r) => r[c("list")] === "main" && ["A", "B"].includes(r[c("tier")]) && !r[c("review_status")] && !r[c("outreach_priority")]);
sel.sort((a, b) => region(a[c("location")]) - region(b[c("location")]) || a[c("tier")].localeCompare(b[c("tier")]) || Number(b[c("score")]) - Number(a[c("score")]));
const header = ["rank", "location", "name", "linkedin_url", "role", "company", "tier", "score", "mobility", "just_joined", "reason", "level_path", "github_url", "second_pass", "flags"];
const clean = (s: string) => s.replace(/ \[2nd pass[^\]]*\]/, "").split(" | Flags:")[0].slice(0, 320);
fs.writeFileSync(outFile, [header.join(",")].concat(sel.map((r, i) => [i + 1, r[c("location")], r[c("name")], r[c("linkedin_url")], r[c("role")], r[c("company")], r[c("tier")], r[c("score")], `${r[c("mobility")]}: ${r[c("mobility_note")]}`, r[c("just_joined")], clean(r[c("reason")]), r[c("source_path")], r[c("github_url")], r[c("second_pass")], (r[c("reason")].split(" | Flags:")[1] ?? "").trim()].map(csvCell).join(","))).join("\n") + "\n");
console.log("unreviewed main-list A/B:", sel.length, "NYC", sel.filter((r) => r[c("location")] === "NYC").length, "SF", sel.filter((r) => r[c("location")] === "SF").length, "A", sel.filter((r) => r[c("tier")] === "A").length);
