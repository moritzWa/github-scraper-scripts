// Process-wide API usage counters, so every run can report what it cost.
import fs from "fs";
import { exaSpend } from "./exa.js";

// USD per 1M tokens (input, output).
const PRICES: Record<string, [number, number]> = {
  "gpt-4.1": [2, 8],
  "gpt-4o": [2.5, 10],
  "gpt-4o-mini": [0.15, 0.6],
};
const WEB_SEARCH_TOOL_USD = 0.03; // gpt-4o web_search_preview, medium context, per call
const SERPER_USD = 0.001; // ~$1 per 1,000 queries

export const usage = {
  llm: { calls: 0, usd: 0, byModel: {} as Record<string, { calls: number; usd: number }> },
  serperCalls: 0,
  rapidApiCalls: 0,
  rapidApiCreditsRemaining: null as number | null,
  rapidApiCreditsLimit: null as number | null,
  rapidApiCreditsStart: null as number | null, // remaining credits seen on the first response of this run
  rapidApiCreditsEstimated: 0, // from call types, in case the header floors at 0 once overage starts
};

// Observed credit cost per endpoint (2026-11-30 probes).
const RAPID_COST: Record<string, number> = { "/enrich-lead": 2, "/get-company-by-linkedinurl": 1, "/get-company-insights": 5 };
const OVERAGE_USD_PER_CREDIT = 0.012;

export function recordLlm(model: string, inTok = 0, outTok = 0, extraUsd = 0) {
  // longest matching key wins: "gpt-4o-mini-..." must not match "gpt-4o"
  const key = Object.keys(PRICES).filter((k) => model.startsWith(k)).sort((a, b) => b.length - a.length)[0] ?? "gpt-4o";
  const [pin, pout] = PRICES[key];
  const usd = (inTok * pin + outTok * pout) / 1e6 + extraUsd;
  usage.llm.calls++;
  usage.llm.usd += usd;
  const m = (usage.llm.byModel[model] ??= { calls: 0, usd: 0 });
  m.calls++;
  m.usd += usd;
}
export const recordWebSearchTool = () => { usage.llm.usd += WEB_SEARCH_TOOL_USD; };
export const recordSerper = () => { usage.serperCalls++; };
export function recordRapid(headers?: Headers, path = "") {
  usage.rapidApiCalls++;
  usage.rapidApiCreditsEstimated += RAPID_COST[path] ?? 1;
  const rem = Number(headers?.get("x-ratelimit-credits-remaining"));
  const lim = Number(headers?.get("x-ratelimit-credits-limit"));
  if (headers && !isNaN(rem) && headers.get("x-ratelimit-credits-remaining")) {
    usage.rapidApiCreditsRemaining = rem;
    usage.rapidApiCreditsStart ??= rem + (RAPID_COST[path] ?? 1); // remaining is reported after the call
  }
  if (headers && !isNaN(lim) && headers.get("x-ratelimit-credits-limit")) usage.rapidApiCreditsLimit = lim;
}

// Credits used by this run: header delta when available, else the per-endpoint estimate.
export function creditsUsed(): number {
  const delta = usage.rapidApiCreditsStart != null && usage.rapidApiCreditsRemaining != null ? usage.rapidApiCreditsStart - usage.rapidApiCreditsRemaining : 0;
  return Math.max(delta, usage.rapidApiCreditsEstimated);
}

export function overageUsd(): number {
  const planLeft = Math.max(usage.rapidApiCreditsStart ?? 0, 0);
  return Math.max(0, creditsUsed() - planLeft) * OVERAGE_USD_PER_CREDIT;
}

export function usageSummary(): string {
  const serper = usage.serperCalls * SERPER_USD;
  return [
    `LLM: ${usage.llm.calls} calls, $${usage.llm.usd.toFixed(2)} (${Object.entries(usage.llm.byModel).map(([k, v]) => `${k} ${v.calls} calls $${v.usd.toFixed(2)}`).join("; ")})`,
    `Serper: ${usage.serperCalls} queries, ~${serper.toFixed(2)}`,
    `Exa (cumulative this stream): ${exaSpend.searches} searches, ${exaSpend.usd.toFixed(2)}`,
    `RapidAPI: ${usage.rapidApiCalls} calls; ${creditsUsed()} credits used (start ${usage.rapidApiCreditsStart ?? "?"}, remaining ${usage.rapidApiCreditsRemaining ?? "?"} of ${usage.rapidApiCreditsLimit ?? "?"}); overage ~${overageUsd().toFixed(2)}`,
  ].join("\n");
}

export function saveUsage(file = "output/usage.jsonl") {
  fs.mkdirSync("output", { recursive: true });
  fs.appendFileSync(file, JSON.stringify({ at: new Date().toISOString(), ...usage }) + "\n");
}
