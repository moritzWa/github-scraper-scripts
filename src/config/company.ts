// Company-specific configuration for the GitHub scraper.
// Currently configured for Arca (arca.inc): AI agents for regulatory affairs, quality and CMC
// in life sciences. Role: Founding Member of Technical Staff (NYC, in person).
// To adapt for another company, duplicate this file and edit the values.

export interface CriterionDefinition {
  key: string;
  label: string;
  tiers: { [tier: number]: string };
  weight?: number; // Default 1. Higher weight = more impact on total score.
}

export const companyConfig: {
  name: string;
  description: string;
  githubOrg: string;
  engineerArchetypes: string[];
  criteria: CriterionDefinition[];
  // Maximum possible sum of tier scores (for normalization if needed)
  maxTierSum: number;
  teamMembers: string[];
  seedProfiles: string[];
  ratingPrompt: string;
} = {
  name: 'Arca',
  description:
    'AI agents for regulatory affairs, quality and CMC in life sciences (NYC, Series-A-stage startup)',
  githubOrg: 'arca-inc',

  engineerArchetypes: [
    'full-stack',
    'founding engineer',
    'AI engineer',
    'frontend',
    'backend/infra',
    'ML engineer',
    'AI researcher/scientist',
    'data engineer',
    'bioinformatics/comp-bio',
    'Other',
    'None',
  ],

  // Each criterion is scored 0-3 by the LLM. Total = weighted sum + profile bonus + stagnation bonus.
  criteria: [
    {
      key: 'startup_experience',
      label: 'Startup Experience',
      weight: 4,
      tiers: {
        0: 'No startup experience, non-technical startup roles, or only large-company/quant/consulting roles.',
        1: 'Engineer at a startup that is not notable (no known investors, unclear traction), or only startup internships.',
        2: 'Early engineer or Member of Technical Staff at a seed to Series B startup with known investors (YC, a16z, Sequoia, Neo, SPC, Contrary etc.), or founder of a small venture that shipped but did not scale.',
        3: 'Founding engineer, first-10 engineer, technical co-founder or CTO at a venture-backed startup with real validation (YC/tier-1 funding, revenue, acquisition).',
      },
    },
    {
      key: 'company_pedigree',
      label: 'Company Pedigree',
      weight: 3,
      tiers: {
        0: 'Most recent role is at a non-tech or traditional company, an unfunded unknown startup, or there is no real work experience.',
        1: 'Large established tech or a non-standout startup. Big-tech-only or quant-only careers (HRT, Two Sigma, Jane Street, Google, Meta, Amazon, Stripe, Notion, Figma, Airtable, Scale) are capped here: strong brands, but not the founding-engineer profile we want.',
        2: 'Venture-backed startup with strong investors, or a respected product company.',
        3: 'Top startup known for talent density and speed (Listen Labs, Decagon, Cognition, Modal, Ramp, Rogo, Hebbia, Basis, Clay, Sierra, Tennr, Anthropic, OpenAI, Cursor), or a YC/a16z Speedrun/Neo/SPC/Contrary company with real traction.',
      },
    },
    {
      key: 'education',
      label: 'Education',
      weight: 3,
      tiers: {
        0: 'No degree information, or a degree from an unremarkable university.',
        1: 'Decent university outside the target list, no master\'s from a target school.',
        2: 'Master\'s from an Ivy/Stanford/MIT/Berkeley/CMU on top of a weaker undergrad, or a top non-target CS program (Waterloo, Georgia Tech, UIUC, ETH, Oxbridge).',
        3: 'Undergrad at an Ivy (incl. Cornell, Brown, Dartmouth), Stanford, MIT, Berkeley or CMU.',
      },
    },
    {
      key: 'location',
      label: 'Location',
      weight: 3,
      tiers: {
        0: 'Outside the US and not plausibly relocating to NYC.',
        1: 'US (not NYC or SF), or Europe/Canada with a plausible move to NYC.',
        2: 'San Francisco Bay Area (OK but ranked lower than NYC).',
        3: 'New York City area, in person in NoMad is feasible.',
      },
    },
    {
      key: 'builder_signal',
      label: 'Builder Signal',
      weight: 3,
      tiers: {
        0: 'No evidence of shipping product code, or many short-lived micro-projects without users.',
        1: 'Some open-source or side projects, nothing with adoption.',
        2: 'Clearly ships real products end to end (full-stack apps, agents, infra) with real users, or hackathon wins.',
        3: 'Exceptional shipping record: products with traction, hackathon winner, student founder, strong OSS with real adoption, or researcher who also ships production code. Only score high on concrete evidence in repos or verifiable launches.',
      },
    },
    {
      key: 'role_fit',
      label: 'Role Fit (full-stack product engineer)',
      weight: 3,
      tiers: {
        0: 'Not a software engineer (PM, designer, analyst) or hardware/mechanical/energy/structural. Pure researcher who does not ship product code.',
        1: 'Adjacent: ML researcher, data scientist, data engineer, DevOps-only, mobile-only, quant developer.',
        2: 'Backend-only or frontend-only product engineer.',
        3: 'Full-stack product engineer who builds agents, infra and UI zero to one.',
      },
    },
    {
      key: 'ai_agent_experience',
      label: 'AI / Agent Experience',
      weight: 2,
      tiers: {
        0: 'No AI experience.',
        1: 'Courses, minor AI projects or wrappers.',
        2: 'Built AI-powered features in a real product.',
        3: 'Shipped LLM agents, RAG or document-processing systems in production, building the AI product itself.',
      },
    },
    {
      key: 'life_science_interest',
      label: 'Life-Science / Health Interest',
      weight: 2,
      tiers: {
        0: 'No sign of interest in health, biotech or life sciences.',
        1: 'Stars or minor contributions to health/bio repos, or a single bio-adjacent project.',
        2: 'Real project, job or research in health tech, biotech, pharma, clinical or comp-bio software.',
        3: 'Deep background: comp-bio or biomedical degree/research plus shipped software for health/life-science (clinical, regulatory, pharma, bioinformatics).',
      },
    },
    {
      key: 'talent_magnet',
      label: 'Talent Magnet / Plugged In',
      weight: 2,
      tiers: {
        0: 'No signs of community presence, fellowships or founder traits.',
        1: 'Some community presence (active X account, meetups, OSS maintainer).',
        2: 'Past student founder, hackathon winner, or active in founder/tech circles.',
        3: 'Fellowship (KP, 8VC, Neo Scholars, Contrary, Z Fellows, Accel Scholars, Mayfield, Interact, Prod), multiple hackathon wins or a visibly future-founder, young and scrappy profile that attracts other strong engineers.',
      },
    },
    {
      key: 'hireability',
      label: 'Hireability / Mobility',
      weight: 3,
      tiers: {
        0: 'At a hot, fast-growing company (Rogo, Ramp, OpenAI, Anthropic, Cursor, Actively AI, Reka, Pace etc.) or a founder/exec of a clearly growing funded startup: will not leave. Use company insights when available.',
        1: 'Co-founder of a funded startup with moderate growth, or started a new role less than 11 months ago (honeymoon), or a long-tenured person at a large company.',
        2: 'Founder of a small or stagnating company (few employees, no growth), recently ended role, company shut down or acquired, or in stealth / independent.',
        3: 'Normal employee at a stable or slow-growing company, clearly between roles, or open to opportunities (Open to Work, isHireable). Not at a hot company.',
      },
    },
    {
      key: 'experience_level',
      label: 'Experience Level',
      weight: 1,
      tiers: {
        0: 'Student, intern or new grad with no full-time experience, or more than 8 years since undergrad.',
        1: '6-8 years since undergrad, or <1 year of full-time work with little else.',
        2: '4-5 years since undergrad, or 0-1 years with strong founder/startup output.',
        3: '1-4 years since undergrad with full-time engineering roles: the sweet spot.',
      },
    },
    {
      key: 'seniority_fit',
      label: 'Seniority Fit',
      weight: 1,
      tiers: {
        0: 'VP/C-suite at a large company, famous leader, professor.',
        1: 'Engineering manager or director whose recent roles are people management.',
        2: 'Intern/junior with limited ownership.',
        3: 'Hands-on IC with real ownership (early engineer, tech lead who codes, founder) who could later hire and teach engineers.',
      },
    },
    {
      key: 'tech_stack_fit',
      label: 'Tech Stack Fit',
      weight: 1,
      tiers: {
        0: 'No TypeScript/JavaScript or Python evident.',
        1: 'Mostly other languages (C++, Java, Go, Rust only).',
        2: 'Python or TypeScript in real projects.',
        3: 'TypeScript and Python full-stack (React/Next.js, Node, FastAPI) as the primary stack.',
      },
    },
  ],

  // Computed below after object definition
  maxTierSum: 0,

  // Excluded from results. Add Arca employees' GitHub URLs here.
  teamMembers: [],

  // Graph-crawl seeds: engineers at hot startups (Listen Labs, Decagon, Cognition, Modal, Ramp, Rogo, Hebbia,
  // Clay, Sierra, Benchling, Abridge, Lila, Tempus, Vercel...) from ~/Desktop/arca-seed-engineers.csv, validated by
  // src/discovery/check-seeds.ts (high-confidence rows + medium rows whose LinkedIn/company agree).
  // Seeds are not candidates: they are not scored, only their following edges are crawled.
  seedProfiles: [
    'https://github.com/schrockn',
    'https://github.com/thomasjpfan',
    'https://github.com/luiscape',
    'https://github.com/hamzaerbay',
    'https://github.com/danerwilliams',
    'https://github.com/vingkan',
    'https://github.com/roywei',
    'https://github.com/lukejagg',
    'https://github.com/eltonpan',
    'https://github.com/aiell0',
    'https://github.com/ianrtracey',
    'https://github.com/gevou',
    'https://github.com/dtfiedler',
    'https://github.com/priyamshah112',
    'https://github.com/fekstr',
    'https://github.com/ruizehung',
    'https://github.com/salieri',
    'https://github.com/karanhiremath',
    'https://github.com/maximosnolan',
    'https://github.com/devangsharma14',
    'https://github.com/nsakapeter',
    'https://github.com/PatrickVuscan',
    'https://github.com/katie-cheng',
    'https://github.com/lukasschmit',
    'https://github.com/ptempelman',
    'https://github.com/gmichopoulos',
    'https://github.com/charliemarlow',
    'https://github.com/cheffley6',
    'https://github.com/kabir-jolly',
    'https://github.com/berkowitzi',
    'https://github.com/amahindrakar',
    'https://github.com/geraslan-lila',
    'https://github.com/chinmay-vinchurkar',
    'https://github.com/smitesh-color',
    'https://github.com/VedantB28',
    'https://github.com/KashRama',
  ],

  // {ARCHETYPES} and {CRITERIA} are replaced at runtime.
  ratingPrompt: `Hiring a Founding Member of Technical Staff for Arca (arca.inc), a New York life-sciences AI startup building AI agents for regulatory affairs, quality and CMC. The role is a founding full-stack product engineer, in person in NYC: ships agents, infra and UI zero to one with real unsupervised agency, and could hire and teach the next engineers. We want a "killer IC who attracts talent": young, scrappy, a future founder, plugged into tech circles.

Reviewing a GitHub profile (plus LinkedIn and web data) to assess fit:
1. Bio & Background: use GitHub bio, readme, X bio, LinkedIn and web research.
2. Repositories: look for shipped product code, agents, full-stack apps, and any interest in health, biotech or life sciences.
3. Engineer Archetype: choose one or more of: {ARCHETYPES}. Base it on substantial, recent hands-on engineering.

Guidelines:
* The target is 0-5 years since undergrad, full-time, software engineers only. Students, interns and new grads are tier 0 on experience_level. Watch for outdated "Student" headlines: trust LinkedIn dates.
* NYC is strongly preferred, SF is OK but ranked lower, elsewhere is a poor fit.
* Rank higher: founding engineers, first-10 engineers, technical co-founders, CTOs, MTS at seed to Series B startups; people who build agents and full-stack products; fellowships; hackathon winners; past student founders; researchers who also ship product code; life-science/health/comp-bio background is a bonus.
* Rank lower: only quant or big-tech careers; pure researchers who do not ship product code; co-founders of funded, growing startups (they will not leave: hireability 0-1).
* Mobility matters as much as quality. People at hot, fast-growing companies (Rogo, Ramp, OpenAI, Anthropic, Cursor, Actively AI, Reka, Pace etc.) will not leave: hireability 0. Founders of stagnating tiny startups, people whose role recently ended, and stealth/independent engineers are more gettable. Check LinkedIn start dates: a role that started less than 11 months ago is honeymoon (hireability 1).
* Never invent facts. When evidence is missing (no LinkedIn, no web research), default to lower tiers: absence of evidence is not evidence.
* For builder_signal and ai_agent_experience, only score high with concrete evidence from repos, launches or LinkedIn. A repo with <100 stars is not significant traction.
* Be skeptical of web research: it can be wrong or hallucinated. If it conflicts with GitHub or LinkedIn, trust GitHub and LinkedIn.
* A GitHub profile with very few public repos is thin evidence: rate what is visible, do not assume more.

For each criterion, first reason about the evidence, then assign a tier score (0-3). Be honest and consistent: do not inflate.

{CRITERIA}

Example 1:
---
GitHub Profile:
Name: Dana Reyes
Location: New York, NY
Recent Repos:
- trial-matching-agent [TypeScript] (pushed 1 month ago)
- fhir-notes-rag [Python] (pushed 3 months ago)
LinkedIn: Founding Engineer at a YC W25 clinical-trials startup (started 14 months ago, 8 employees, +60% headcount 1Y). BS Computer Science, Cornell 2023.

ENGINEER_ARCHETYPE: founding engineer, full-stack, AI engineer
LOCATION: New York, US
startup_experience: "Founding engineer at YC company." -> 3
company_pedigree: "YC-backed health startup with traction." -> 2
education: "Cornell undergrad." -> 3
location: "NYC." -> 3
builder_signal: "Ships agents and full-stack apps, recent pushes, but modest stars." -> 2
role_fit: "Full-stack plus agents." -> 3
ai_agent_experience: "Production trial-matching agent." -> 3
life_science_interest: "Clinical trials domain and FHIR RAG project." -> 3
talent_magnet: "No fellowship or hackathon evidence." -> 1
hireability: "Growing startup, 14 months in, but small team and not a hot rocket ship; plausible but not easy." -> 1
experience_level: "3 years since undergrad." -> 3
seniority_fit: "Founding IC with ownership." -> 3
tech_stack_fit: "TypeScript and Python." -> 3
---
Example 2:
---
GitHub Profile:
Name: Wei Chen
Location: Seattle, WA
Recent Repos:
- kernel-scheduler [C++] (pushed 2 years ago)
LinkedIn: Senior Software Engineer at Amazon (6 years). BS Georgia Tech 2018.

ENGINEER_ARCHETYPE: backend/infra
LOCATION: Seattle, US
startup_experience: "Big-tech only." -> 0
company_pedigree: "Amazon only: capped." -> 1
education: "Georgia Tech, strong CS program but not on target list." -> 2
location: "Seattle, not NYC or SF." -> 1
builder_signal: "One stale C++ repo." -> 0
role_fit: "Backend systems, no product or full-stack evidence." -> 1
ai_agent_experience: "None." -> 0
life_science_interest: "None." -> 0
talent_magnet: "None." -> 0
hireability: "Six years at Amazon, embedded." -> 1
experience_level: "8 years since undergrad." -> 1
seniority_fit: "Senior IC at big tech." -> 2
tech_stack_fit: "C++ only." -> 1
---
`,
};

// Bonus points for public presence signals (computed from profile data, no LLM needed).
// People with a strong public presence (Twitter, GitHub followers) tend to be
// more sophisticated and better outreach candidates.
export const MAX_PROFILE_BONUS = 6;

export function computeProfileBonus(profileData?: {
  twitter_username?: string | null;
  followers?: number;
  following?: number;
}): number {
  if (!profileData) return 0;
  let bonus = 0;
  if (profileData.twitter_username) bonus += 3;
  if ((profileData.followers ?? 0) >= 200) bonus += 2;
  const ratio = (profileData.followers ?? 0) / (profileData.following || 1);
  if (ratio >= 5) bonus += 1;
  return bonus;
}

// Bonus for people at stagnating companies - they're more likely to be hireable.
// Founders get a larger bonus (they're tied to the company's fate).
// Employees get a smaller bonus (stagnating employer = might be looking).
export const MAX_STAGNATION_BONUS = 6;

export function computeStagnationBonus(
  companyInsights?: {
    foundedYear?: number | null;
    employeeCount?: number | null;
    headcountGrowth6m?: number | null;
    headcountGrowth1y?: number | null;
  } | null,
  founderStartYear?: number | null,
  isFounder?: boolean
): number {
  if (!companyInsights) return 0;

  const currentYear = new Date().getFullYear();
  const foundedYear = companyInsights.foundedYear ?? founderStartYear;

  const growth1y = companyInsights.headcountGrowth1y;
  const growth6m = companyInsights.headcountGrowth6m;
  const employees = companyInsights.employeeCount;

  const hasGrowthData = growth1y != null || growth6m != null;
  const isSmall = employees != null && employees <= 10;
  const isStagnating =
    hasGrowthData && (growth1y ?? 0) <= 5 && (growth6m ?? 0) <= 5;
  const isShrinking =
    hasGrowthData && ((growth1y ?? 0) < 0 || (growth6m ?? 0) < 0);

  if (!isStagnating && !isSmall) return 0;

  const companyAge = foundedYear ? currentYear - foundedYear : 0;

  if (isFounder) {
    // Founders: bigger bonus, company age matters a lot
    if (companyAge < 2) return 0;
    let bonus = 0;
    if (companyAge >= 2) bonus += 2;
    if (companyAge >= 3) bonus += 2;
    if (isShrinking) bonus += 1;
    if (isSmall && employees! <= 5 && companyAge >= 2) bonus += 1;
    return Math.min(bonus, MAX_STAGNATION_BONUS);
  } else {
    // Employees: smaller bonus, company age less important
    let bonus = 0;
    if (isShrinking) bonus += 2;
    else if (isStagnating) bonus += 1;
    if (isSmall && employees! <= 5) bonus += 1;
    return Math.min(bonus, 3);
  }
}

// Max possible tier sum: each criterion scores 0-3, multiplied by its weight
companyConfig.maxTierSum =
  companyConfig.criteria.reduce((sum, c) => sum + 3 * (c.weight ?? 1), 0) +
  MAX_PROFILE_BONUS +
  MAX_STAGNATION_BONUS;

// Compute total score as weighted sum of tier values + profile bonus + stagnation bonus.
// Used for ranking: higher sum = better fit.
export function computeTotalScore(
  criteriaScores: Record<string, number>,
  profileData?: {
    twitter_username?: string | null;
    followers?: number;
    following?: number;
  },
  companyInsights?: {
    foundedYear?: number | null;
    employeeCount?: number | null;
    headcountGrowth6m?: number | null;
    headcountGrowth1y?: number | null;
  } | null,
  founderStartYear?: number | null,
  isFounder?: boolean
): number {
  const criteriaSum = companyConfig.criteria.reduce((sum, c) => {
    return sum + (criteriaScores[c.key] ?? 0) * (c.weight ?? 1);
  }, 0);

  return (
    criteriaSum +
    computeProfileBonus(profileData) +
    computeStagnationBonus(companyInsights, founderStartYear, isFounder)
  );
}
