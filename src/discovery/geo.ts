const NYC = /\b(new york|nyc|manhattan|brooklyn|queens|bronx|jersey city|hoboken|new york city|ny, ?us|, ny\b|^ny$)/i;
const SF = /\b(san francisco|sf bay|bay area|\bsf\b|oakland|berkeley|palo alto|mountain view|menlo park|san mateo|south san francisco|redwood city|sunnyvale|san jose|cupertino|los altos)\b/i;

export type Region = "NYC" | "SF" | "OTHER" | "UNKNOWN";

// A bare country says nothing about the city (LinkedIn often shows just "United States").
const GENERIC_PLACE = /^(united states( of america)?|usa|u\.?s\.?a?\.?|america|remote|worldwide|earth|anywhere)$/i;

export function regionOf(location?: string | null): Region {
  if (!location || !location.trim()) return "UNKNOWN";
  if (GENERIC_PLACE.test(location.trim())) return "UNKNOWN";
  if (NYC.test(location)) return "NYC";
  if (SF.test(location)) return "SF";
  return "OTHER";
}
