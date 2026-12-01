import { Octokit } from "@octokit/core";
import { Collection } from "mongodb";
import { fetchContributions } from "../../../utils/prime-scraper-api-utils.js";
import { companyConfig } from "../../../config/company.js";
import { snippetLocationMismatch } from "./linkedin-snippet.js";
import { evaluateHardFilters } from "../../../config/arca-filters.js";
import { fetchUserEmailFromEvents } from "../../../utils/profile-data-fetchers.js";
import { ContributionData, DbGraphUser, GraphUser, IgnoredReason } from "../../types.js";
import { rateUserV3 } from "../llm-rating.js";
import {
  fetchAdditionalUserData,
  fetchBasicUserData,
} from "./fetch-user-data.js";
import { checkUserFilters } from "./filters.js";
import {
  fetchCurrentEmployerInsights,
  fetchLinkedInData,
  RapidAPICreditsExhaustedError,
} from "./linkedin-research.js";
import { fetchWebResearchInfo } from "./web-research.js";

function createIgnoredUser(
  basicUserData: Omit<GraphUser, "status" | "ignoredReason">,
  reason: IgnoredReason,
  contributions?: ContributionData | null
): { user: GraphUser } {
  return {
    user: {
      ...basicUserData,
      contributions: contributions ?? null,
      status: "ignored",
      ignoredReason: reason,
    },
  };
}

async function calculateUserRating(user: GraphUser, webResearchInfo: any) {
  console.log(`[${user.login}] Calling rateUserV3...`);
  // RATING_PREFILTER=<min score>: cheap gpt-4o-mini pass first; gpt-4.1 only for people the cheap pass does not rule out
  let ratingData = await rateUserV3(user, webResearchInfo, process.env.RATING_PREFILTER ? "gpt-4o-mini" : "gpt-4.1");
  let ratingModel = process.env.RATING_PREFILTER ? "gpt-4o-mini" : "gpt-4.1";
  if (process.env.RATING_PREFILTER && ratingData.score >= Number(process.env.RATING_PREFILTER)) {
    const strong = await rateUserV3(user, webResearchInfo, "gpt-4.1");
    ratingData = { ...strong };
    ratingModel = "gpt-4.1";
  }
  (user as any).ratingModel = ratingModel;

  // Add rating data to the user object
  user.rating = ratingData.score;
  user.ratingReasoning = ratingData.reasoning;
  user.criteriaScores = ratingData.criteriaScores;
  user.criteriaReasonings = ratingData.criteriaReasonings;
  user.webResearchInfoOpenAI = ratingData.webResearchInfoOpenAI;
  user.webResearchInfoGemini = ratingData.webResearchInfoGemini;
  user.webResearchPromptText = ratingData.webResearchPromptText;
  user.engineerArchetype = ratingData.engineerArchetype;
  user.inferredLocation = ratingData.inferredLocation;
  user.ratedAt = new Date();

  console.log(`[${user.login}] Rating: ${ratingData.score}/${companyConfig.maxTierSum}${ratingData.inferredLocation ? ` (${ratingData.inferredLocation})` : ""}`);
}

export async function scrapeUser(
  octokit: Octokit,
  username: string,
  depth: number,
  bypassFilters: boolean = false,
  usersCol?: Collection<DbGraphUser>,
  overrides: { linkedinUrl?: string } = {}
): Promise<{ user: GraphUser | null }> {
  try {
    console.log(
      `[ScrapeUser] Starting scrape for ${username} (depth: ${depth}, bypassFilters: ${bypassFilters})`
    );

    // Fetch basic user data
    const basicUserData = await fetchBasicUserData(octokit, username, depth);
    console.log(`[ScrapeUser] Fetched basic data for ${username}`);

    // Fetch contributions
    let contributions: ContributionData | null | undefined = undefined;
    try {
      contributions = await fetchContributions(username);
      console.log(
        `[ScrapeUser] Fetched contributions for ${username}: ${
          contributions?.totalSum ?? "N/A"
        }`
      );
    } catch (error) {
      console.log(
        `[ScrapeUser] Could not fetch contributions for ${username}. Error: ${error}`
      );
      if (!bypassFilters) {
        console.log(
          `[ScrapeUser] ${username} rejected due to missing contributions (bypassFilters: ${bypassFilters})`
        );
        return createIgnoredUser(
          basicUserData,
          IgnoredReason.COULD_NOT_FETCH_CONTRIBUTIONS
        );
      }
    }

    // Check filters if not bypassing
    if (!bypassFilters) {
      console.log(`[ScrapeUser] Running filter check for ${username}`);
      const filterResult = await checkUserFilters(basicUserData, contributions);
      if (filterResult.shouldIgnore && filterResult.reason) {
        console.log(
          `[ScrapeUser] ${username} rejected by filters: ${filterResult.reason}`
        );
        return createIgnoredUser(
          basicUserData,
          filterResult.reason,
          contributions
        );
      }
    } else {
      console.log(
        `[ScrapeUser] Skipping filters for ${username} (bypassFilters: true)`
      );
    }

    // If we get here, the user passed all filters or bypassFilters is true
    console.log(
      `[ScrapeUser] Proceeding with full scrape for ${username} (contributions: ${
        contributions?.totalSum ?? "N/A"
      })`
    );

    // Only fetch additional data if user passed filters
    const additionalData = await fetchAdditionalUserData(
      username,
      basicUserData,
      octokit
    );

    // Create the user object with all the fetched data
    const user: GraphUser = {
      ...basicUserData,
      xUrl: basicUserData.twitter_username
        ? `https://x.com/${basicUserData.twitter_username}`
        : null,
      xBio: additionalData.xProfile?.bio || null,
      xName: additionalData.xProfile?.name || null,
      xLocation: additionalData.xProfile?.location || null,
      contributions: contributions || null,
      profileReadme: additionalData.profileReadme || null,
      websiteContent: additionalData.websiteContent || null,
      recentRepositories: additionalData.recentRepositories || null,
      status: "processed",
    };

    // Skip users without a real name (first + last) from GitHub or X
    if (!bypassFilters) {
      const hasRealName = [user.name, user.xName].some(
        (n) => n && n.trim().includes(" ")
      );
      if (!hasRealName) {
        console.log(
          `[${username}] No real name found (name: ${user.name || "null"}, xName: ${user.xName || "null"}). Skipping.`
        );
        return createIgnoredUser(
          basicUserData,
          IgnoredReason.NO_REAL_NAME,
          contributions
        );
      }
    }

    // Calculate rating
    try {
      // First, ensure we have the email
      if (!user.email) {
        console.log(`[${username}] Fetching email...`);
        const userEmail = await fetchUserEmailFromEvents(username, octokit);
        user.email = userEmail;
        console.log(
          `[${username}] Fetched email: ${userEmail || "not found"}`
        );
      }

      if (overrides.linkedinUrl) user.linkedinUrl = overrides.linkedinUrl;

      // Reuse LinkedIn / web research already paid for in an earlier run (re-queued users, retries)
      const prev = usersCol
        ? await usersCol.findOne(
            { _id: username } as any,
            { projection: { linkedinSeedUrl: 1, linkedinUrl: 1, linkedinExperience: 1, linkedinExperienceSummary: 1, currentCompanyInsights: 1, webResearchInfoOpenAI: 1, webResearchInfoGemini: 1, webResearchPromptText: 1 } }
          )
        : null;
      // A LinkedIn URL verified earlier (Exa work history + name agreement) beats a fresh search
      if ((prev as any)?.linkedinSeedUrl && !user.linkedinUrl) user.linkedinUrl = (prev as any).linkedinSeedUrl;
      if (prev?.linkedinExperience) {
        const { _id, ...cached } = prev as any;
        Object.assign(user, cached);
      }

      // Fetch LinkedIn data
      await fetchLinkedInData(user, usersCol, { skipCompanyInsights: true });

      if (!user.linkedinExperience && snippetLocationMismatch(user.linkedinSnippet?.location)) {
        const reason = `location outside NYC/SF (LinkedIn search snippet: ${user.linkedinSnippet?.location})`;
        user.arcaFilter = { ...evaluateHardFilters(null), skipReasons: [reason] };
        return { user: { ...user, status: "ignored", ignoredReason: IgnoredReason.ARCA_FILTER } };
      }

      // Hard filters (school, location, YOE, tenure, role) run before any LLM spend
      const hard = evaluateHardFilters(user.linkedinExperience, new Date(), user.location);
      user.arcaFilter = hard;
      if (hard.skipReasons.length > 0 && !bypassFilters) {
        console.log(`[${username}] Arca hard filter: ${hard.skipReasons.join("; ")}`);
        return { user: { ...user, status: "ignored", ignoredReason: IgnoredReason.ARCA_FILTER } };
      }
      if (user.linkedinExperience && !user.currentCompanyInsights && !process.env.SKIP_COMPANY_INSIGHTS) {
        user.currentCompanyInsights = await fetchCurrentEmployerInsights(user, usersCol);
      }

      // Get web research info
      const webResearchInfo = await fetchWebResearchInfo(user);

      // Calculate rating
      await calculateUserRating(user, webResearchInfo);
    } catch (error) {
      if (error instanceof RapidAPICreditsExhaustedError) throw error;
      console.error(`[${username}] Error calculating rating:`, error);
      // Continue without rating data if there's an error
    }

    return { user };
  } catch (error) {
    if (error instanceof RapidAPICreditsExhaustedError) throw error;
    console.error(`Error scraping user ${username}:`, error);
    return {
      user: null,
    };
  }
}
