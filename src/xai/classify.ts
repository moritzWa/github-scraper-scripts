// Classifies a GitHub profile's own words about xAI, and builds seed records. Pure functions (unit tested).
import { XAI_TEXT } from "./resolve.js";

const EX_BEFORE = /\b(ex|former(ly)?|previously|prev\.?|past|alum(?:nus|ni)?|left)\b[\s\-:@(]*(?:@)?(xAI|x\.ai|spacex ?super ?intelligence)/i;
const EX_AFTER = /(xAI|x\.ai)\s*(?:\(|\[)?\s*(?:alum(?:nus|ni)?|20\d\d\s*[-–]\s*20\d\d)/i;
const EXPLAINABLE = /explainab|interpretab|\bXAI\b.*\b(ml|model|shap|lime)\b/i;

export type XaiSelf = "ex" | "current" | null;

// Looks at bio + company only (what the person wrote about themselves).
export function selfDeclaredXai(bio: string | null | undefined, company: string | null | undefined): XaiSelf {
  const text = `${bio ?? ""} | ${company ?? ""}`;
  if (!XAI_TEXT.test(text) && !EX_BEFORE.test(text)) return null;
  if (EXPLAINABLE.test(text)) return null;
  if (EX_BEFORE.test(text) || EX_AFTER.test(text)) return "ex";
  return "current";
}

const SENIOR_TITLE = /\b((?<!technical )staff|principal|distinguished|director|head of|vp|vice president|chief|co-?founder|founder|manager|president|lead scientist)\b/i;

export function isSeniorXai(title: string | null | undefined, careerStartYear: number | null, now = new Date()): boolean {
  if (title && SENIOR_TITLE.test(title) && !/^founding/i.test(title)) return true;
  return careerStartYear != null && now.getFullYear() - careerStartYear > 10;
}

export type XaiConnection = "ex-xAI" | "current xAI" | "follows-xai-alum" | "none";

export function xaiConnection(u: { xai?: { status?: string } | null; xaiParents?: string[] }): XaiConnection {
  if (u.xai?.status === "ex") return "ex-xAI";
  if (u.xai?.status === "current") return "current xAI";
  if ((u.xaiParents ?? []).length) return "follows-xai-alum";
  return "none";
}
