import { Octokit } from "@octokit/core";
import dotenv from "dotenv";
import { Collection, MongoClient } from "mongodb";
import { DbGraphUser } from "../types.js";
import { creditsUsed, saveUsage, usage, usageSummary } from "../../utils/usage.js";
import { topProfiles } from "./profils.js";
import { RapidAPICreditsExhaustedError } from "./scraper-helpers/linkedin-research.js";
import {
  processUserFromBatch,
  ScraperConfig,
} from "./scraper-helpers/process-user.js";

dotenv.config();

const octokit = new Octokit({ auth: process.env.GITHUB_ACCESS_TOKEN });
const mongoUri = process.env.MONGODB_URI || "mongodb://localhost:27017";
const dbName = process.env.MONGODB_DB;

// --- Configuration ---
const CONCURRENCY = Number(process.env.CONCURRENCY ?? 6);
const MAX_USERS = Number(process.env.MAX_USERS ?? Infinity); // pilot runs: stop after N users
const MAX_CREDITS = Number(process.env.MAX_CREDITS ?? Infinity); // stop the run after this many RapidAPI credits
const MAX_DEPTH = Number(process.env.MAX_DEPTH ?? 20);
const MIN_PRIORITY = 0; // effectively no floor - queue is gated by MIN_BEST_PARENT_RATING instead
const MIN_BEST_PARENT_RATING = 50; // require at least one parent scored >= 50
const STATS_INTERVAL = 10;
const SEED_PRIORITY = 1000; // above any child's priority + parent-rating boost, so seeds always go first
const SEED_RATING = 60;

// Queue selection: prioritize users whose BEST parent is high-rated
const MAX_PARENT_WEIGHT = 1; // weight of max parent rating in effective priority
const CANDIDATE_POOL_SIZE = 500; // top N by raw priority to re-rank

const SCRAPER_CONFIG: ScraperConfig = {
  maxDepth: MAX_DEPTH,
  minRatingToScrapeConnections: Number(process.env.MIN_EXPAND_RATING ?? 25), // only rated-well users get their connections expanded
  minRatingToScrapeFollowers: 30,
};

// --- Stats ---
async function printStats(usersCol: Collection<DbGraphUser>) {
  const [
    queueSize,
    belowThreshold,
    processing,
    processed,
    ignored,
    highScorers,
    totalDiscovered,
  ] = await Promise.all([
    usersCol.countDocuments({
      status: "pending",
      priority: { $gte: MIN_PRIORITY },
    } as any),
    usersCol.countDocuments({
      status: "pending",
      $or: [
        { priority: { $lt: MIN_PRIORITY } },
        { priority: { $exists: false } },
      ],
    }),
    usersCol.countDocuments({ status: "processing" }),
    usersCol.countDocuments({ status: "processed" }),
    usersCol.countDocuments({ status: "ignored" }),
    usersCol.countDocuments({
      status: "processed",
      rating: { $gte: 12 },
    }),
    usersCol.countDocuments({}),
  ]);

  const topScorers = await usersCol
    .find({ status: "processed", rating: { $gte: 12 } })
    .sort({ rating: -1 })
    .limit(5)
    .project({ _id: 1, rating: 1 })
    .toArray();
  const topStr = topScorers
    .map((u) => `${u._id}(${u.rating})`)
    .join(", ");

  console.log(`\n========== STATS ==========`);
  console.log(`Queue (processable):  ${queueSize}`);
  console.log(`Below threshold:      ${belowThreshold}`);
  console.log(`Processing:           ${processing}`);
  console.log(`Processed:            ${processed}`);
  console.log(`Ignored:              ${ignored}`);
  console.log(`Total discovered:     ${totalDiscovered}`);
  console.log(
    `High scorers (>=12):  ${highScorers}${topStr ? ` - top: ${topStr}` : ""}`
  );
  console.log(`===========================\n`);
}

// --- Startup ---
async function initializeDatabase(usersCol: Collection<DbGraphUser>) {
  console.log("Ensuring indexes...");
  await Promise.all([
    usersCol.createIndex({ status: 1, priority: -1 }),
    usersCol.createIndex({ status: 1, "parentRatings.rating": -1, priority: -1 }, { background: true }),
    usersCol.createIndex({ rating: 1 }),
  ]);
  console.log("Indexes ready.");

  // Insert seed users
  for (const profile of topProfiles) {
    const username = profile.replace("https://github.com/", "");
    await usersCol.updateOne(
      { _id: username },
      {
        $setOnInsert: {
          _id: username,
          status: "pending" as const,
          depth: 0,
          priority: SEED_PRIORITY,
          // Seeds are never scored (saves LinkedIn credits + LLM); this rating only feeds child priority.
          rating: SEED_RATING,
          ratingReasoning: "seed (not scored)",
          parentRatings: [],
          scrapedConnections: { followers: false, following: false },
        },
      },
      { upsert: true }
    );
  }

  // Recovery: reset interrupted "processing" users
  const recovered = await usersCol.updateMany(
    { status: "processing" },
    { $set: { status: "pending" } }
  );
  if (recovered.modifiedCount > 0) {
    console.log(
      `Recovered ${recovered.modifiedCount} interrupted users back to pending.`
    );
  }

  // Assign default priority to legacy pending users without it
  const migrated = await usersCol.updateMany(
    { status: "pending", priority: { $exists: false } } as any,
    { $set: { priority: 0 } }
  );
  if (migrated.modifiedCount > 0) {
    console.log(
      `Assigned default priority to ${migrated.modifiedCount} legacy pending users.`
    );
  }

  // Re-queue processed users whose connections weren't scraped (only if rated well enough).
  // Stream runs (XAI_STREAM / QUAD_STREAM) must not flip other streams' processed users back to pending.
  const streamRun = !!(process.env.XAI_STREAM || process.env.QUAD_STREAM || process.env.DEEP_STREAM || process.env.NO_REQUEUE);
  const requeued = streamRun ? { modifiedCount: 0 } : await usersCol.updateMany(
    {
      status: "processed",
      rating: { $gte: SCRAPER_CONFIG.minRatingToScrapeConnections },
      depth: { $lt: MAX_DEPTH },
      "scrapedConnections.following": { $ne: true },
    },
    { $set: { status: "pending" } }
  );
  if (requeued.modifiedCount > 0) {
    console.log(
      `Re-queued ${requeued.modifiedCount} processed users with unscraped connections.`
    );
  }
}

// --- Main Loop ---
// Workers claim one pending user at a time (highest effective priority first) and keep going as
// soon as they finish, instead of waiting for the slowest user of a fixed batch.
function nextUserPipeline(): any[] {
  return [
    {
      $match: {
        status: "pending",
        ...(process.env.XAI_STREAM ? { xaiStream: true } : {}),
        ...(process.env.QUAD_STREAM ? { quadStream: true } : {}),
        ...(process.env.DEEP_STREAM ? { deepStream: true } : {}),
        ...(process.env.XAI_SEEDS_ONLY ? { xaiSeed: true } : {}),
        ...(process.env.ONLY_FLAG ? { [process.env.ONLY_FLAG]: true } : {}),
        priority: { $gte: MIN_PRIORITY },
        $or: [
          { depth: { $lte: 1 } }, // seeds + their direct connections get a free pass
          { "parentRatings.rating": { $gte: MIN_BEST_PARENT_RATING } },
        ],
      },
    },
    { $sort: { priority: -1 } },
    { $limit: CANDIDATE_POOL_SIZE },
    {
      $addFields: {
        _effectivePriority: {
          $add: [
            "$priority",
            { $multiply: [{ $ifNull: [{ $max: "$parentRatings.rating" }, 0] }, MAX_PARENT_WEIGHT] },
          ],
        },
      },
    },
    { $sort: { _effectivePriority: -1 } },
    { $limit: 1 },
  ];
}

async function main() {
  const client = new MongoClient(mongoUri, {
    maxPoolSize: 20,
    serverSelectionTimeoutMS: 5000,
    socketTimeoutMS: 120000,
  });
  await client.connect();
  console.log(`Connected to MongoDB (${dbName})`);
  const db = client.db(dbName);
  const usersCol = db.collection<DbGraphUser>("users");
  const edgesCol = db.collection("edges");

  await initializeDatabase(usersCol);
  await printStats(usersCol);

  let claimed = 0;
  let stop = false;
  let claimLock: Promise<unknown> = Promise.resolve();

  // Serialized so two workers never pick the same user.
  const claimNext = (): Promise<DbGraphUser | null> => {
    const run = claimLock.then(async () => {
      if (stop || claimed >= MAX_USERS) return null;
      if (usage.llm.usd >= Number(process.env.MAX_LLM_USD ?? Infinity)) {
        if (!stop) console.log(`LLM budget reached (${usage.llm.usd.toFixed(2)}). Stopping.`);
        stop = true;
        return null;
      }
      if (creditsUsed() >= MAX_CREDITS) {
        if (!stop) console.log(`Credit budget reached (${creditsUsed()} >= ${MAX_CREDITS}). Stopping.`);
        stop = true;
        return null;
      }
      const [next] = await usersCol.aggregate(nextUserPipeline()).toArray();
      if (!next) return null;
      const res = await usersCol.updateOne({ _id: next._id, status: "pending" } as any, { $set: { status: "processing" } });
      if (res.modifiedCount === 0) return null;
      claimed++;
      return next as DbGraphUser;
    });
    claimLock = run.catch(() => {});
    return run;
  };

  async function worker(id: number) {
    while (!stop) {
      const userDoc = await claimNext();
      if (!userDoc) return;
      console.log(`[w${id}] ${userDoc._id} (depth ${userDoc.depth}, priority ${userDoc.priority?.toFixed?.(1) ?? "?"})`);
      try {
        await processUserFromBatch(userDoc, octokit, usersCol, edgesCol, SCRAPER_CONFIG);
      } catch (err) {
        if (err instanceof RapidAPICreditsExhaustedError) {
          console.error("\nRAPIDAPI QUOTA/BILLING ERROR - stopping the run: " + (err as Error).message.slice(0, 400));
          stop = true;
          await usersCol.updateOne({ _id: userDoc._id } as any, { $set: { status: "pending" } });
          return;
        }
        throw err;
      }
      if (claimed % STATS_INTERVAL === 0) await printStats(usersCol);
    }
  }

  await Promise.all(Array.from({ length: CONCURRENCY }, (_, i) => worker(i + 1)));
  await usersCol.updateMany({ status: "processing" }, { $set: { status: "pending" } });
  await printStats(usersCol);
  console.log(usageSummary());
  saveUsage();
  console.log(claimed >= MAX_USERS ? `Stopped after MAX_USERS=${MAX_USERS}.` : "Queue empty or stopped. Done.");
  await client.close();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
