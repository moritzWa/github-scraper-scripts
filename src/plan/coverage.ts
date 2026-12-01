// Coverage of the graph crawl, from Mongo only: per stream x depth x edge type.
//   npx tsx src/plan/coverage.ts --out output/coverage
import dotenv from "dotenv";
import fs from "fs";
import { MongoClient } from "mongodb";
import { buildRow } from "../review/row.js";
import { loadConnections } from "../review/signals.js";

dotenv.config();
const OUT = process.argv.includes("--out") ? process.argv[process.argv.indexOf("--out") + 1] : "output/coverage";

export type Stream = "startup seeds" | "xAI" | "Quadrillion" | "life-science pilot";
export type Edge = "seed following" | "seed followers" | "ClickHouse peers" | "co-authors" | "bio search" | "seed (depth 0)";

export function streamOf(u: any): Stream {
  if (u.quadStream) return "Quadrillion";
  if (u.xaiStream || u.xaiSeed || u.xaiNoGh) return "xAI";
  if (u.discovery && u.discovery.mode !== "seed-peers" && u.discoveredVia === "discovery") return "life-science pilot";
  return "startup seeds";
}

export function edgeOf(u: any): Edge {
  if ((u.depth ?? 0) === 0) return "seed (depth 0)";
  if (u.discoveredVia === "following") return "seed following";
  if (u.discoveredVia === "followers") return "seed followers";
  if (u.discoveredVia === "coauthor") return "co-authors";
  if (u.discovery?.viaSearch && !u.discovery?.prRepos && !u.discovery?.starRepos) return "bio search";
  return "ClickHouse peers";
}

interface Cell { discovered: number; prescreenDropped: number; passedPrescreen: number; scraped: number; ghPrefilterDropped: number; hardFilterDropped: number; rated: number; A: number; B: number; C: number; notExpanded: Record<string, number>; queuedUnscored: Record<string, number> }
const blank = (): Cell => ({ discovered: 0, prescreenDropped: 0, passedPrescreen: 0, scraped: 0, ghPrefilterDropped: 0, hardFilterDropped: 0, rated: 0, A: 0, B: 0, C: 0, notExpanded: {}, queuedUnscored: {} });
const bump = (o: Record<string, number>, k: string) => { o[k] = (o[k] ?? 0) + 1; };

async function main() {
  const client = new MongoClient(process.env.MONGODB_URI || "mongodb://127.0.0.1:27018");
  await client.connect();
  const users = client.db(process.env.MONGODB_DB).collection<any>("users");
  const connections = loadConnections();
  const cells = new Map<string, Cell>();
  const key = (s: string, d: number, e: string) => `${s}|${Math.min(d, 4)}|${e}`;
  const GH_IGN = new Set(["LOW_CONTRIBUTIONS_LOW_FOLLOWERS", "INSUFFICIENT_PROFILE_FIELDS", "COULD_NOT_FETCH_CONTRIBUTIONS", "NO_REAL_NAME", "BANNED_COUNTRY", "ERROR_SCRAPING"]);
  let total = 0;
  const cursor = users.find({});
  for await (const u of cursor) {
    total++;
    const s = streamOf(u), d = u.depth ?? 0, e = edgeOf(u);
    const c = cells.get(key(s, d, e)) ?? blank();
    cells.set(key(s, d, e), c);
    c.discovered++;
    if (u.ignoredReason === "PRESCREEN") { c.prescreenDropped++; continue; }
    c.passedPrescreen++;
    const maxParent = Math.max(0, ...(u.parentRatings ?? []).map((p: any) => p.rating ?? 0));
    if (u.status === "pending" || u.status === "processing") {
      // queued, never scored: say why it is waiting
      if (!u.prescreened && !u.priority) bump(c.queuedUnscored, "not prescreened");
      else if (d >= 2 && maxParent < 50) bump(c.queuedUnscored, "blocked: no parent rated >= 50 (queue gate)");
      else bump(c.queuedUnscored, "queued: eligible, not reached (run budget / MAX_USERS)");
      continue;
    }
    c.scraped++;
    if (u.status === "ignored") {
      if (GH_IGN.has(u.ignoredReason)) c.ghPrefilterDropped++;
      else if (u.ignoredReason === "ARCA_FILTER") c.hardFilterDropped++;
      continue;
    }
    if (u.rating == null) continue;
    c.rated++;
    const row = buildRow(u, { connections });
    if (row) c[row.tier]++;
    // rated people whose connections were never expanded, and why
    if (u.scrapedConnections?.following !== true && !u.xaiSeed) {
      if (u.rating < 25) bump(c.notExpanded, "rating < 25 (expansion threshold)");
      else if (d >= 3) bump(c.notExpanded, "depth cap (3)");
      else if (u.quadStream && u.rating < 40) bump(c.notExpanded, "rating < 40 (Quadrillion expansion threshold)");
      else bump(c.notExpanded, "run stopped first (MAX_USERS / MAX_DEPTH of that run)");
    }
  }
  const rows = [...cells.entries()].map(([k, c]) => { const [stream, depth, edge] = k.split("|"); return { stream, depth: Number(depth), edge, ...c }; });
  rows.sort((a, b) => a.stream.localeCompare(b.stream) || a.depth - b.depth || a.edge.localeCompare(b.edge));
  fs.writeFileSync(OUT + ".json", JSON.stringify({ total, rows }, null, 1));
  const cols = ["stream", "depth", "edge", "discovered", "prescreenDropped", "passedPrescreen", "scraped", "ghPrefilterDropped", "hardFilterDropped", "rated", "A", "B", "C"];
  const csvCell = (v: unknown) => { const t = String(v ?? ""); return /[",\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; };
  fs.writeFileSync(OUT + ".csv", [[...cols, "never_expanded", "queued_unscored"].join(",")].concat(rows.map((r: any) => [...cols.map((c) => r[c]), JSON.stringify(r.notExpanded), JSON.stringify(r.queuedUnscored)].map(csvCell).join(","))).join("\n") + "\n");
  console.log("total users", total, "cells", rows.length);
  await client.close();
}
if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.error(e); process.exit(1); });
