// Freezes the reachability inputs of the named calibration people (profile facts + web-check facts) into
// src/plan/fixtures/reach-people.json so reachability.test.ts is deterministic and needs no database or network.
//   npx tsx src/plan/build-reach-fixtures.ts
import fs from "fs";
import { currentOutcomeText } from "./comparable-score.js";
import { NAMED_IDS } from "./reach-check.js";

const R3 = ["artman", "dzhulgakov", "garrytan", "martinshkreli", "kyunghyuncho", "petewarden", "ysuhaas", "typpo", "mxstbr", "anthonykrivonos", "lwwmanning", "cosn", "ishaan-jaff", "maebert", "prabhatsharma", "lingjiekong"];
const d = JSON.parse(fs.readFileSync("output/comparable-ranked.json", "utf8"));
const ver = JSON.parse(fs.readFileSync("output/comparable-verified.json", "utf8"));
const checks = JSON.parse(fs.readFileSync("output/reach-checks.json", "utf8"));
const byId = new Map<string, any>([...d.ranked, d.anchor].map((r: any) => [r.id, r]));
const out: any[] = [];
for (const id of NAMED_IDS) {
  const r = byId.get(id);
  if (!r) { console.log("missing", id); continue; }
  const { urls, costUsd, checkedAt, ...web } = checks[id] ?? {};
  out.push({
    id, name: r.name, expect: id === "moritzWa" ? "anchor" : R3.includes(id) ? "R3" : "eligible",
    input: { ...r.f.reach, priorText: currentOutcomeText(ver[id], r.f.reach.primary?.company ?? ""), web: checks[id] ? web : null },
    lifeSci: ver[id] ? { profileGrade: r.f.life.grade, llmGrade: ver[id].life_sci_grade, evidence: ver[id].life_sci_evidence } : null,
  });
}
fs.mkdirSync("src/plan/fixtures", { recursive: true });
fs.writeFileSync("src/plan/fixtures/reach-people.json", JSON.stringify(out, null, 1));
console.log("fixtures", out.length);
