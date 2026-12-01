import fs from "fs";
import os from "os";
import path from "path";

// Previously sourced people (Moritz's CSVs on the Desktop). Matched by LinkedIn slug or normalized name.
export const DEFAULT_FILES = [
  "~/Desktop/arca-eng-candidates.csv",
  "~/Desktop/arca-hiring-network-matches.csv",
  "~/Desktop/arca-checkpoint500.csv",
  "~/Desktop/arca-github-pilot.csv",
];

// Calibration profiles: never list as candidates.
const CALIBRATION_SLUGS = ["arunjmoorthy", "rdlx", "spenceryen", "rakesh-nori-18371715a"];

export function normalizeName(n?: string | null): string {
  return (n ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function linkedinSlug(url?: string | null): string | null {
  const m = url?.match(/linkedin\.com\/in\/([^/?#\s]+)/i);
  return m ? decodeURIComponent(m[1]).toLowerCase().replace(/\/$/, "") : null;
}

// Minimal RFC-4180 CSV parser (handles quoted commas and newlines).
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQ = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') inQ = false;
      else cell += c;
    } else if (c === '"') inQ = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); cell = "";
      if (row.some((x) => x !== "")) rows.push(row);
      row = [];
    } else cell += c;
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

export interface DedupeIndex {
  names: Set<string>;
  slugs: Set<string>;
  isKnown(opts: { name?: string | null; linkedin?: string | null }): string | null;
}

export function loadDedupe(files: string[] = DEFAULT_FILES): DedupeIndex {
  const names = new Set<string>();
  const slugs = new Set<string>(CALIBRATION_SLUGS);
  for (const f of files) {
    const p = f.startsWith("~") ? path.join(os.homedir(), f.slice(1)) : f;
    if (!fs.existsSync(p)) continue;
    const [header, ...rows] = parseCsv(fs.readFileSync(p, "utf8"));
    const iName = header.indexOf("name");
    const iLi = header.findIndex((h) => h.startsWith("linkedin"));
    for (const r of rows) {
      const n = normalizeName(r[iName]);
      if (n.includes(" ")) names.add(n);
      const s = linkedinSlug(r[iLi]);
      if (s) slugs.add(s);
    }
  }
  return {
    names,
    slugs,
    isKnown({ name, linkedin }) {
      const s = linkedinSlug(linkedin);
      if (s && slugs.has(s)) return "linkedin";
      const n = normalizeName(name);
      if (n.includes(" ") && names.has(n)) return "name";
      return null;
    },
  };
}
