// Scores a person from LinkedIn data alone (no public GitHub): marked linkedin_only, capped at tier B in buildRow.
import { Collection } from "mongodb";
import { evaluateHardFilters } from "../config/arca-filters.js";
import { linkedinSlug } from "../discovery/dedupe.js";
import { rateUserV3 } from "../graph-scraper/core/llm-rating.js";
import { generateLinkedInExperienceSummary } from "../graph-scraper/core/scraper-helpers/linkedin-research.js";

export async function scoreLinkedInOnly(users: Collection<any>, linkedinUrl: string, profile: any, extra: Record<string, unknown> = {}): Promise<{ id: string; rating: number } | null> {
  const slug = linkedinSlug(linkedinUrl) ?? "unknown";
  const id = "li:" + slug;
  const hf = evaluateHardFilters(profile, new Date(), null);
  const summary = await generateLinkedInExperienceSummary(profile);
  const cur = profile.experiences?.find((e: any) => e.is_current);
  const user: any = {
    login: id, name: profile.full_name, bio: null, company: cur?.company ?? null, location: profile.location,
    followers: 0, following: 0, twitter_username: null, public_repos: 0, recentRepositories: [], profileReadme: null, websiteContent: null,
    xBio: null, xName: null, xLocation: null, linkedinUrl, linkedinExperience: profile, linkedinExperienceSummary: summary, currentCompanyInsights: null, normalizedLocation: null,
  };
  const rating = await rateUserV3(user, { openAI: { promptText: "", researchResult: "" }, gemini: null });
  await users.updateOne({ _id: id }, { $set: {
    _id: id, status: "processed", linkedinOnly: true, name: user.name, linkedinUrl, location: user.location, linkedinExperience: profile, linkedinExperienceSummary: summary,
    rating: rating.score, ratingReasoning: rating.reasoning, criteriaScores: rating.criteriaScores, criteriaReasonings: rating.criteriaReasonings,
    engineerArchetype: rating.engineerArchetype, arcaFilter: hf, ratedAt: new Date(), contributions: null, ...extra,
  } }, { upsert: true });
  return { id, rating: rating.score };
}
