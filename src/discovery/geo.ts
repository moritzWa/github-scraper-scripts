const NYC = /\b(new york|nyc|manhattan|brooklyn|queens|bronx|jersey city|hoboken|new york city|ny, ?us|, ny\b|^ny$)/i;
const SF = /\b(san francisco|sf bay|bay area|\bsf\b|oakland|berkeley|palo alto|mountain view|menlo park|san mateo|south san francisco|redwood city|sunnyvale|san jose|cupertino|los altos)\b/i;

export type Region = "NYC" | "SF" | "OTHER" | "UNKNOWN";

export function regionOf(location?: string | null): Region {
  if (!location || !location.trim()) return "UNKNOWN";
  if (NYC.test(location)) return "NYC";
  if (SF.test(location)) return "SF";
  return "OTHER";
}
