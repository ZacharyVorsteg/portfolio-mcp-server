// Florida county discretionary sales surtax presets (2026-2027), matching the iOS apps.
export type CountyId =
  | "palm_beach"
  | "broward_2027"
  | "broward_pre_2027"
  | "miami_dade"
  | "martin"
  | "custom";

export const STATE_SALES_TAX_RATE = 0.06;
/** F.S. § 212.054(2)(b)1: discretionary surtax applies only to the first $5,000 of a single item of tangible personal property. */
export const SURTAX_ITEM_CAP = 5_000;
export const MAX_CUSTOM_SURTAX_PERCENT = 2.5;

export interface CountyInfo {
  id: CountyId;
  name: string;
  surtax_rate: number;
  combined_rate: number;
  max_surtax_per_item: number;
  effective: string;
}

const PRESETS: Record<Exclude<CountyId, "custom">, { name: string; rate: number; effective: string }> = {
  palm_beach: { name: "Palm Beach County", rate: 0.005, effective: "2026-2027" },
  broward_2027: { name: "Broward County (from Jan 1, 2027)", rate: 0.0125, effective: "from 2027-01-01" },
  broward_pre_2027: { name: "Broward County (before Jan 1, 2027)", rate: 0.01, effective: "through 2026-12-31" },
  miami_dade: { name: "Miami-Dade County", rate: 0.01, effective: "2026-2027" },
  martin: { name: "Martin County", rate: 0.005, effective: "2026-2027" },
};

export const COUNTY_IDS: CountyId[] = [
  "palm_beach",
  "broward_2027",
  "broward_pre_2027",
  "miami_dade",
  "martin",
  "custom",
];

export function countyInfo(id: CountyId, customSurtaxPercent = 0): CountyInfo {
  if (id === "custom") {
    const pct = Math.min(sanitizePct(customSurtaxPercent), MAX_CUSTOM_SURTAX_PERCENT);
    const rate = pct / 100;
    return {
      id,
      name: "Custom Florida county",
      surtax_rate: rate,
      combined_rate: round6(STATE_SALES_TAX_RATE + rate),
      max_surtax_per_item: roundCentsLocal(SURTAX_ITEM_CAP * rate),
      effective: "caller-specified",
    };
  }
  const p = PRESETS[id];
  return {
    id,
    name: p.name,
    surtax_rate: p.rate,
    combined_rate: round6(STATE_SALES_TAX_RATE + p.rate),
    max_surtax_per_item: roundCentsLocal(SURTAX_ITEM_CAP * p.rate),
    effective: p.effective,
  };
}

function sanitizePct(v: number): number {
  if (!Number.isFinite(v) || v <= 0) return 0;
  return v;
}
function round6(v: number): number {
  return Math.round(v * 1e6) / 1e6;
}
function roundCentsLocal(v: number): number {
  return Math.round(Math.round(v * 1e8) / 1e6) / 100;
}

export function countyTable(): CountyInfo[] {
  return (Object.keys(PRESETS) as Exclude<CountyId, "custom">[]).map((id) => countyInfo(id));
}
