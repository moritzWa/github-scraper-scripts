// Quadrillion team seeds: LinkedIn people -> Exa work history -> verified GitHub handle (or LinkedIn-only).
//   npx tsx src/quadrillion/seeds.ts [--insert]
import dotenv from "dotenv";
import fs from "fs";
import { MongoClient } from "mongodb";
import { linkedinSlug, parseCsv } from "../discovery/dedupe.js";
import { fetchProfilesBatch, rest } from "../discovery/github.js";
import { exaProfileByUrl, exaToLinkedInProfile, exaSpend, ExaPerson } from "../utils/exa.js";
import { findGithub } from "../xai/ghfind.js";
import { scoreLinkedInOnly } from "../xai/linkedin-only.js";

dotenv.config();
const INSERT = process.argv.includes("--insert");
const OUT = "output/quad-seeds.json";
const SKIP = /operations|recruit/i;

interface SeedOut { name: string; linkedin: string; headline: string; location: string; skip: string | null; exa: boolean; login: string | null; evidence: string[]; tried: string[]; exaPerson: ExaPerson | null }

async function main() {
  const [h, ...rows] = parseCsv(fs.readFileSync((process.env.HOME ?? "") + "/Desktop/arca-quadrillion-seeds.csv", "utf8"));
  const col = (n: string) => h.indexOf(n);
  const done: Record<string, SeedOut> = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, "utf8")) : {};
  for (const r of rows) {
    const url = r[col("linkedin")], name = r[col("name")];
    if (url in done) continue;
    const headline = r[col("role_headline")] ?? "";
    if (SKIP.test(headline)) { done[url] = { name, linkedin: url, headline, location: r[col("location")], skip: "non-engineering (" + headline + ")", exa: false, login: null, evidence: [], tried: [], exaPerson: null }; continue; }
    const p = await exaProfileByUrl(name, url).catch(() => null);
    // the person must be at Quadrillion according to Exa too; otherwise fall back to the CSV data
    const person: ExaPerson = p ?? ({ url, name, location: r[col("location")], work: [{ title: headline, company: "Quadrillion", from: null, to: null, location: null }], education: [] } as ExaPerson);
    const found = await findGithub(person, ["Quadrillion"], true);
    done[url] = { name, linkedin: url, headline, location: r[col("location")], skip: null, exa: !!p, login: found.login, evidence: found.evidence, tried: found.tried, exaPerson: p };
    console.log(`${name}: ${found.login ?? "no verified GitHub"}${found.login ? " (" + found.evidence.join("; ") + ")" : ""} exa=${!!p}`);
    fs.writeFileSync(OUT, JSON.stringify(done, null, 1));
  }
  // public GitHub orgs named quadrillion
  const orgs: any = await rest("GET /search/users", { q: "quadrillion type:org", per_page: 10 });
  console.log("orgs:", (orgs?.items ?? []).map((o: any) => o.login).join(", "));
  fs.writeFileSync(OUT, JSON.stringify(done, null, 1));
  const all = Object.values(done);
  console.log(`seeds ${all.length}: verified GitHub ${all.filter((s) => s.login).length}, skipped ${all.filter((s) => s.skip).length}; Exa $${exaSpend.usd.toFixed(2)}`);
  if (!INSERT) return;
  const client = new MongoClient(process.env.MONGODB_URI || "mongodb://127.0.0.1:27018");
  await client.connect();
  const users = client.db(process.env.MONGODB_DB).collection<any>("users");
  for (const s of all) {
    if (s.skip) continue;
    const tag = { quadStream: true, quadSeed: true, quadDistance: 0, quadPath: [] as string[], depth: 0 };
    if (s.login) {
      await users.updateOne({ _id: s.login }, { $set: { ...tag, priority: 1000, linkedinSeedUrl: s.linkedin, xaiStream: false, quadVerify: s.evidence }, $setOnInsert: { _id: s.login, parentRatings: [], scrapedConnections: { followers: false, following: false } } }, { upsert: true });
      const ex = await users.findOne({ _id: s.login }, { projection: { rating: 1, status: 1, scrapedConnections: 1 } });
      if (!ex?.scrapedConnections?.following) await users.updateOne({ _id: s.login }, { $set: { status: "pending" } });
    } else if (s.exaPerson) {
      const li = exaToLinkedInProfile(s.exaPerson);
      const res = await scoreLinkedInOnly(users, s.linkedin, li, tag);
      console.log("linkedin_only:", s.name, res?.rating);
    }
  }
  await client.close();
}
main().catch((e) => { console.error(e); process.exit(1); });
