import { rest } from "./github.js";

// GitHub topics that mark a repo as health / biotech / life-science.
export const LIFE_SCI_TOPICS = [
  "bioinformatics", "computational-biology", "genomics", "single-cell", "proteomics",
  "drug-discovery", "cheminformatics", "healthcare", "health", "digital-health",
  "medical-imaging", "fhir", "hl7", "electronic-health-records", "clinical-trials",
  "biotech", "life-sciences", "pharma", "medical", "protein-structure",
  "biomedical", "clinical-nlp", "healthtech", "bioimaging", "systems-biology",
];

export interface RepoRef {
  fullName: string;
  stars: number;
  topic: string;
  pushedAt: string;
}

// Top repos per topic (search is capped at 30 req/min; 1 call per topic here).
export async function findTopicRepos(
  topics: string[] = LIFE_SCI_TOPICS,
  perTopic = 30,
  minStars = 150
): Promise<RepoRef[]> {
  const seen = new Map<string, RepoRef>();
  const yearAgo = new Date(Date.now() - 365 * 864e5).toISOString().slice(0, 10);
  for (const topic of topics) {
    const data: any = await rest("GET /search/repositories", {
      q: `topic:${topic} stars:>=${minStars} pushed:>${yearAgo} fork:false`,
      sort: "stars",
      order: "desc",
      per_page: perTopic,
    });
    for (const r of data?.items ?? []) {
      if (!seen.has(r.full_name))
        seen.set(r.full_name, { fullName: r.full_name, stars: r.stargazers_count, topic, pushedAt: r.pushed_at });
    }
    await new Promise((res) => setTimeout(res, 2200));
  }
  return [...seen.values()];
}
