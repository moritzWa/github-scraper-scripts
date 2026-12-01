import fs from "fs";
import { fetchProfilesBatch, ProfileLite } from "./github.js";

const cachePath = "output/profile-cache.json";
fs.mkdirSync("output", { recursive: true });
const cache: Record<string, ProfileLite | null> = fs.existsSync(cachePath)
  ? JSON.parse(fs.readFileSync(cachePath, "utf8"))
  : {};

export function cacheSize(): number {
  return Object.keys(cache).length;
}

// GraphQL batch fetch with an on-disk cache (resumable; ~1 rate-limit point per 40 users).
export async function cachedProfiles(logins: string[]): Promise<Map<string, ProfileLite>> {
  // entries cached before lastPush existed are refetched once
  const need = logins.filter((l) => !(l.toLowerCase() in cache) || (cache[l.toLowerCase()] && (cache[l.toLowerCase()]!.lastPush === undefined || cache[l.toLowerCase()]!.socials === undefined)));
  let done = 0;
  const fetched = await fetchProfilesBatch(need, (found) => {
    for (const [k, v] of found) cache[k] = v;
    if (++done % 50 === 0) {
      console.log(`  fetched ${done * 40}/${need.length}`);
      fs.writeFileSync(cachePath, JSON.stringify(cache));
    }
  });
  // anything not returned is a deleted/renamed account
  for (const l of need) if (!fetched.has(l.toLowerCase())) cache[l.toLowerCase()] = null;
  if (need.length) fs.writeFileSync(cachePath, JSON.stringify(cache));
  const out = new Map<string, ProfileLite>();
  for (const l of logins) {
    const p = cache[l.toLowerCase()];
    if (p) out.set(l.toLowerCase(), p);
  }
  return out;
}
