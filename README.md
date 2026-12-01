# GitHub Scraper Scripts

Graph-based developer sourcing. Currently configured for **Arca** (Founding Member of Technical Staff, NYC): candidates come from health / biotech / life-science GitHub communities, are enriched with LinkedIn, pass deterministic hard filters, then get LLM-scored.

## Arca pipeline

```text
discover.ts  -> life-science repos (GitHub topics) -> ClickHouse stars + PR/issue openers
             + GitHub user search (NYC/SF x health keywords)
             -> GraphQL batch profile fetch (cached in output/profile-cache.json)
             -> prefilter (region, real name, students, dedupe CSVs) -> seed Mongo (depth 1)
scraper.ts   -> worker pool: GitHub profile -> LinkedIn (profile link, else Serper search + verify)
             -> hard filters (src/config/arca-filters.ts) -> web research -> LLM score (company.ts)
arca-export  -> tiers A/B/C markdown + CSV + skip counts + manual-check list
```

```bash
npm run discover -- --limit 200 --seed          # build + seed the pool (needs local Mongo, MONGODB_URI)
MAX_DEPTH=1 MAX_USERS=100 npm run scrape        # pilot: no crawling past the seeds, stop after 100 users
npm run export-arca -- --out output/arca-pilot  # ranked list
npm test
```

### Seed-engineer graph (current mode)
Seeds are engineers at hot startups (`seedProfiles` in company.ts, validated with `src/discovery/check-seeds.ts`). They are never scored.

```bash
MAX_DEPTH=1 MAX_USERS=<n seeds> npm run scrape            # crawl the seeds' following edges (seeds first: priority 1000)
npx tsx src/discovery/discover.ts --seeds output/seed-keep.json --limit 1500 --seed   # ClickHouse peers of the seeds' repos + startup-bio search
npx tsx src/discovery/prescreen.ts                         # batched GraphQL profile screen: region, name, activity, dedupe
MAX_DEPTH=2 MAX_USERS=500 npm run scrape                   # LinkedIn + hard filters + scoring
npx tsx src/graph-scraper/scripts/refilter.ts              # re-run hard filters on stored LinkedIn data after rule changes (no API calls)
```
Each run prints API usage (LLM $, Serper queries, RapidAPI credits remaining) and appends it to `output/usage.jsonl`.
RapidAPI is the binding budget: about 1.3 credits per scraped profile (LinkedIn enrich-lead is ~2 credits); company insights are fetched only after the hard filters pass.

### Second-pass review and validation
`npx tsx src/review/second-pass.ts --min 38 --budget 30` judges builder_signal, role_fit, ai_agent, talent_magnet, seniority and tech_stack for rated survivors from a GitHub dossier (top 5 own repos: README, language bytes, author commits, deps, markers; PRs to other repos) plus LinkedIn role text. Private work is UNKNOWN and keeps the pass-1 score. Hard filters, school/profile/stagnation bonuses and tier cut-offs stay deterministic. About $0.015 per candidate with gpt-4.1.
`npx tsx src/graph-scraper/scripts/calibrate.ts moritzWa --linkedin <url>` / `--seeds` scores people outside the queue; `second-pass.ts --calibration` compares them with the survivors.
`arca-export.ts --compare previous.csv` writes `<out>-changes.txt` (new / moved / dropped).

### Review lists and signals (export)
`arca-export.ts --keep-review <csv with outreach_priority, moritz_notes, review_status>` keeps hand-entered review columns (merged by LinkedIn URL) and splits people into lists: **main** (A/B), **tier_c**, **revisit_later** (under 12 months at the current company; revisit date = start + 12 months), **unlikely_to_leave** (low mobility: founder of a growing or just-YC'd startup, hot company; capped at C) and **thin_evidence** (fails the public-GitHub evidence floor; capped at C). Extra columns: `life_sci_signal`/`life_sci_reason` (bonus, never a filter), `ml_tag` (ml_leaning / fullstack / infra / mixed, informational), `moritz_connection` (1st-degree match from Connections.csv). Logic lives in `src/review/signals.ts`, `classify.ts` and `src/config/mobility.ts`. Tenure counts from the start of the stint at the same company (promotions are not new jobs).

### xAI alumni stream
Seeds are verified xAI alumni / staff (`src/xai/`): Exa people search finds LinkedIn profiles whose work history shows an xAI stint (company names: xAI, X.AI Corp, SpaceX Super Intelligence; stints before 2023-03 are the old x.ai scheduling startup and are ignored), `resolve.ts` accepts a GitHub handle only with evidence (same LinkedIn link, X handle, or full name plus xAI/employer in the bio), `seeds.ts` merges starter CSV + xai-org public members + GitHub bios saying xAI. `seeds.ts --bio-search --insert` writes them as depth-0 seeds (`xaiSeed`, `xaiStream`); `XAI_STREAM=1` restricts the scraper to the stream, crawls seed followers (capped at 1,000) and following, and `discover.ts --seeds <logins> --xai` adds ClickHouse peers (xai-org repos contribute PR/issue openers only). `tag.ts` writes `xai_connection`; `export.ts` writes `arca-xai.csv/.md` and the new non-xAI A/B list. Ex-xAI founders are `low` mobility only with measured growth (at least 15 people), a recent YC batch or an announced round. Exa replaces Serper for LinkedIn lookups when Serper is out of credits (`EXA_API_KEY`, `EXA_BUDGET_USD` hard stop) and is the fallback when the RapidAPI enrich call fails.

### Quadrillion stream and the just-joined rule
Seeds: `src/quadrillion/seeds.ts` (LinkedIn people -> Exa work history -> verified GitHub, else LinkedIn-only). `QUAD_STREAM=1` restricts the scraper to the stream; every discovered person carries `quadDistance` (0 seed, 1, 2, 3) and `quadPath` (who led to them; ClickHouse peers show the repo). `discover.ts --seeds <logins> --quad` adds PR/issue openers in repos the seeds touch and stargazers of the seeds' own repos. Branches whose parents rate under 50 are not expanded (depth >= 2 needs a parent >= 50). `LINKEDIN_VIA_EXA=1` reads LinkedIn work/education history from Exa (about $0.007) before spending RapidAPI credits. `quadrillion/export.ts` writes arca-quadrillion.md/csv.
Rule since Dec 1: under 11 months at the current company is a visible flag ("joined YYYY-MM, N months at current company (just joined)"), a mobility note and a `revisit_after` date, never a skip or a hidden list; people stay in the main list by quality. Stream runs (`XAI_STREAM`, `QUAD_STREAM`, `NO_REQUEUE`) no longer flip other streams' processed users back to pending.

### Stargazers are gone: use ClickHouse
GitHub's stargazers/watchers endpoints now return 404 (REST) or empty (GraphQL). The public ClickHouse playground
(`play.clickhouse.com`, user `play`, table `github_events`) mirrors GH Archive with minute-level freshness, so
`WatchEvent` rows are the star list. `src/discovery/clickhouse.ts` wraps it. Measured yields (sample of 200 each):
stars give about 2-3% NYC/SF, PR/issue openers 2-3%, REST contributors 5%, forks 2%, user search by location + keyword 100%
(but only 626 users). Location is the bottleneck, so the pool is the union, ranked by location first.

Env: `SERPER_API_KEY` (LinkedIn URL search; Brave still works), `RAPIDAPI_KEY`, `OPENAI_API_KEY`, `GITHUB_ACCESS_TOKEN`
(or `gh auth token`). Hard-filter and tier rules live in `src/config/arca-filters.ts`.

---


A graph-based developer network scraper that discovers and evaluates engineering talent by crawling GitHub connections. Fully configurable for any company's hiring criteria.

## Key Features

- **Best-first graph traversal** - Priority queue (not BFS/DFS) explores the most promising branches first. Priority = `(0.7 * parentRating + 0.3 * grandparentRating) * directionMultiplier / sqrt(depth)`. Strong lineages get explored first. Currently following-only (follower scraping disabled - too noisy).
- **Company insights for hireability** - Fetches real LinkedIn company data (headcount, growth trends, founding year) for all users with LinkedIn data. A founder at a company growing 100% YoY is unhireable; a founder of a stagnating 3-person company might be ready to move. Non-founders at shrinking companies also get a smaller bonus.
- **LinkedIn profile matching** - LLM-generated query to find LinkedIn profiles by searching Brave with queries built from GitHub/X/email/website data. Skips unsearchable profiles (e.g., first-name-only). Verifies fetched profiles against GitHub data and discards mismatches.
- **Contribution pattern filters** - Before expensive LinkedIn/LLM calls, filters out candidates based on GitHub activity: minimum contribution threshold, active in 8+ months of the year, and a weekday-coder detector (>85% weekday-only activity suggests they only code at work, not a passionate builder).
- **Structured LLM scoring** - Configurable weighted criteria scored 0-3 with per-criterion reasoning via OpenAI structured output.

## How It Works

The scraper uses a **priority-queue graph traversal** starting from seed GitHub profiles:

1. **Seed profiles** are added with maximum priority
2. Each user is scraped, enriched with LinkedIn/web data, and rated by an LLM against your criteria
3. High-scoring users' connections are discovered and added to the queue with computed priority
4. Priority formula: `effectiveRating * directionMultiplier / sqrt(depth)`, where `effectiveRating = 0.7 * parentRating + 0.3 * grandparentRating`
   - Currently following-only (follower scraping disabled). Following multiplier: 0.8
   - Lineage blending means a strong grandparent boosts priority even if the parent is mediocre
   - Queue selection also weights by best parent rating: `effectivePriority = priority + maxParentRating`
5. The scraper processes users in priority order, focusing effort on the most promising branches
6. Seed profiles (depth 0) bypass all filters and their connections get boosted priority

MongoDB serves as the persistent priority queue, enabling crash recovery and incremental runs.

## Configuration

All company-specific settings live in [`src/config/company.ts`](src/config/company.ts). To adapt for your company:

1. **Duplicate and edit** `company.ts` with your:
   - Company name, description, and GitHub org
   - **Scoring criteria** - define as many as you want, each scored 0-3 by the LLM with tier descriptions
   - **Engineer archetypes** - categories for classification (e.g., full-stack, backend, ML engineer)
   - **Seed profiles** - starting points for graph traversal
   - **Team members** - excluded from results
   - **Rating prompt** - the full LLM prompt with examples (use `{ARCHETYPES}` and `{CRITERIA}` placeholders)

2. The scoring system is fully dynamic - `maxTierSum` is computed automatically from your criteria count. Add or remove criteria and everything adjusts.

### Example criterion definition:

```typescript
{
  key: 'ai_agent_experience',
  label: 'AI / Agent Experience',
  tiers: {
    0: 'No AI/ML experience',
    1: 'General interest, courses, or minor AI/ML projects',
    2: 'Built AI-powered tools or applied ML/LLMs in a real product',
    3: 'Shipped AI agents, RAG systems, or research automation in production',
  },
}
```

## Setup

1. Copy `.env.example` to `.env` and configure:

   ```
   # Required
   GITHUB_ACCESS_TOKEN=your_github_token
   MONGODB_URI=your_mongodb_connection
   MONGODB_DB=your_db_name
   OPENAI_API_KEY=your_openai_key

   # For LinkedIn enrichment
   RAPIDAPI_KEY=your_rapidapi_key
   BRAVE_API_KEY=your_brave_key

   # Optional (backup web research)
   GOOGLE_API_KEY=your_google_key
   ```

2. Install dependencies:

   ```bash
   npm install
   ```

3. Start scraping:
   ```bash
   npm run scrape
   ```

## Key Scripts

- `npm run scrape` - Main graph scraper (one-shot)
- `npm run dev` - Main graph scraper with hot reload (tsx watch)
- `npm run rate` - Re-rate existing users with updated criteria
- `npm run graph-scoring` - Calculate network influence scores

### Review workflow

- `npm run queue` - Generate `output/review-queue.txt` with top unreviewed profiles
- `npm run review 10` - Open top 10 unreviewed LinkedIn profiles in browser
- `npm run links 10` - Print top 10 unreviewed LinkedIn URLs
- `npm run mark <user1> [user2 ...] --status outreach|discarded [--note 'reason']` - Mark users as reviewed

### Re-rating users

The re-rate script supports CLI flags:

```bash
# Re-rate all processed users
node dist/graph-scraper/scripts/re-rate-users.js

# Re-rate only the top 10 highest-scored users
node dist/graph-scraper/scripts/re-rate-users.js --top 10

# Force refetch LinkedIn data (needed after adding company URL extraction)
node dist/graph-scraper/scripts/re-rate-users.js --top 10 --force-refetch-linkedin
```

`--force-refetch-linkedin` re-fetches LinkedIn profiles, experience summaries, and company insights even if they already exist in the DB. Useful when the LinkedIn data extraction has been updated (e.g., new fields like company URLs).

## Architecture

```
src/config/company.ts                  # Company config, criteria, prompts
src/graph-scraper/
  core/
    scraper.ts                         # Main loop, config, stats (~250 lines)
    llm-rating.ts                      # OpenAI structured output rating
    scraper-helpers/
      process-user.ts                  # Scrape + rate + discover connections
      discover-connections.ts          # Priority computation, edge/user upsert
      linkedin-research.ts             # RapidAPI + Brave LinkedIn lookup
      scrape-user.ts                   # Full user scrape pipeline
      web-research.ts                  # OpenAI/Gemini web research
      fetch-connections.ts             # GitHub API pagination
      filters.ts                       # Contribution/profile filters
  scripts/
    re-rate-users.ts                   # Re-rate with updated criteria
    mark-reviewed.ts                   # Mark users as outreach/discarded
    review-batch.ts                    # Open LinkedIn profiles in browser
    print-links.ts                     # Print LinkedIn URLs
  output-gen/
    best_rated_to_txt.ts               # Export top unreviewed profiles
```

## API Services

- **OpenAI** - Profile rating (structured output with per-criterion reasoning) and web research
- **Brave Search** - LinkedIn profile URL discovery
- **RapidAPI** (Fresh LinkedIn Profile Data) - LinkedIn experience/education extraction and company insights (headcount, growth trends)
- **Google Gemini** - Backup web research

The scraper exits gracefully when RapidAPI credits are exhausted (HTTP 402/429).

## Output

Results are exported to `output/` as text files with ranked profiles, per-criterion scores, and reasoning.

## Iteration History

This section documents the key improvements made to the scraper over time, what problems they solved, and why. Useful context for anyone continuing work on this.

### Scoring improvements

**Criteria weight rebalancing** - Initial uniform weights didn't match actual hiring preferences. Rebalanced to heavily weight startup_experience (5x) and company_pedigree (4x), while disabling experience_level (0x) since it wasn't predictive.

**Profile bonus (computed, no LLM)** - Added bonus points for having a Twitter account (+3), high GitHub followers (+2 for >=200), and high follower/following ratio (+1 for >=5). These are strong signals the LLM can't assess from profile text alone. Max 6 points.

**Stagnation bonus** - Founders of old, non-growing companies are more hireable. Fetches company insights (headcount, growth, founding year) from RapidAPI's company insights endpoint. Founders get up to 6 bonus points (company age + shrinking headcount + tiny team). Later expanded to non-founders (max 3). Uses LinkedIn `start_year` as fallback when `founded_on.year` isn't available from the API.

**Queue post-rating filters** - Added minimum score requirements for specific criteria (startup_experience >= 1, hireability >= 1, builder_signal >= 2) to filter out profiles that pass overall but miss key requirements.

### Queue/priority improvements

**Following-only scraping** - Disabled follower scraping after analysis showed followers are too noisy. Anyone can follow a high-scorer, but who someone chooses to follow is a deliberate signal. This was the single biggest quality improvement.

**Parent rating gating** - The original `MIN_PRIORITY = 5` floor let ~1.1M users through. Analysis showed higher priority actually predicted WORSE quality because the multi-parent bonus was broken. Replaced with `MIN_BEST_PARENT_RATING = 50` - require at least one parent who scored well.

**Multi-parent bonus removed** - Initially boosted priority for users discovered by multiple parents. Data showed this predicted worse quality (users followed by many mediocre people are just popular). Replaced with max-parent-weighted effective priority: `priority + maxParentRating * weight`.

**Depth 1 free pass** - Direct connections of seed profiles bypass the `MIN_BEST_PARENT_RATING` gate since seeds are manually curated and may not score well on automated criteria.

**Seed priority boost** - Seeds often score low on our specific criteria but their connections are valuable. Depth 0 users now pass `Math.max(rating, 60)` as parent rating when discovering connections, so depth 1 users get priority ~48 instead of ~12 and aren't buried behind the existing queue.

**Re-queue filter** - Processed users with unscraped connections were re-queued regardless of score, wasting batch slots. Added `rating >= minRatingToScrapeConnections` to only re-queue high scorers.

### Reliability improvements

**RapidAPI retry logic** - LinkedIn fetch timeouts used to silently return null, causing users to be rated without LinkedIn context. Added retry logic (3 attempts, 5s delay) for transient errors (timeouts, connection resets). After retries exhausted, throws so the user gets re-queued as pending instead of rated with incomplete data.

**Transient error re-queuing** - `processUserFromBatch` now distinguishes transient errors (network timeouts) from permanent failures. Transient errors reset the user to "pending" for retry; permanent failures mark as "ignored".

**Background index building** - Compound index on `{status, parentRatings.rating, priority}` blocked scraper startup on the 1M+ doc collection. Fixed with `{ background: true }`.

**Socket timeout** - Increased MongoDB socket timeout from 45s to 120s to handle slow queries during DB initialization on large collections.
