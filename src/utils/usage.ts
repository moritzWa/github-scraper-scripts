// Process-wide API usage counters, so every run can report what it cost.
import fs from "fs";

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
};

export function recordLlm(model: string, inTok = 0, outTok = 0, extraUsd = 0) {
  const key = Object.keys(PRICES).find((k) => model.startsWith(k)) ?? "gpt-4o";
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
export function recordRapid(headers?: Headers) {
  usage.rapidApiCalls++;
  const rem = Number(headers?.get("x-ratelimit-credits-remaining"));
  const lim = Number(headers?.get("x-ratelimit-credits-limit"));
  if (headers && !isNaN(rem) && headers.get("x-ratelimit-credits-remaining")) usage.rapidApiCreditsRemaining = rem;
  if (headers && !isNaN(lim) && headers.get("x-ratelimit-credits-limit")) usage.rapidApiCreditsLimit = lim;
}

export function usageSummary(): string {
  const serper = usage.serperCalls * SERPER_USD;
  return [
    `LLM: ${usage.llm.calls} calls, $${usage.llm.usd.toFixed(2)} (${Object.entries(usage.llm.byModel).map(([k, v]) => `${k} ${v.calls} calls $${v.usd.toFixed(2)}`).join("; ")})`,
    `Serper: ${usage.serperCalls} queries, ~$${serper.toFixed(2)}`,
    `RapidAPI: ${usage.rapidApiCalls} calls; credits remaining ${usage.rapidApiCreditsRemaining ?? "?"} of ${usage.rapidApiCreditsLimit ?? "?"}`,
  ].join("\n");
}

export function saveUsage(file = "output/usage.jsonl") {
  fs.mkdirSync("output", { recursive: true });
  fs.appendFileSync(file, JSON.stringify({ at: new Date().toISOString(), ...usage }) + "\n");
}
