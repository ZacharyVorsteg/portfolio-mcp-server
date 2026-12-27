// Aircraft catalog, aircraft sales tax, hangar storage tax and hangar fit.
// 1:1 with Jet & Hangar Spec + Tax Calc iOS engines. Public OEM type specs only; never a specific airframe.
import { roundCents, roundTo, sanitize } from "../money";
import { CountyId, SURTAX_ITEM_CAP, STATE_SALES_TAX_RATE, countyInfo } from "../counties";

export interface AircraftSpec {
  id: string;
  maker: string;
  model: string;
  class: string;
  range_nm: number;
  cruise_ktas: number;
  cabin_height_ft: number;
  cabin_width_ft: number;
  cabin_length_ft: number;
  max_passengers: number;
  wingspan_ft: number;
  length_ft: number;
  tail_height_ft: number;
  takeoff_distance_ft: number;
  doc_per_hour_usd: [number, number];
  reference_price_usd: number;
}

export const AIRCRAFT: AircraftSpec[] = [
  { id: "phenom300e", maker: "Embraer", model: "Phenom 300E", class: "Light", range_nm: 2010, cruise_ktas: 464, cabin_height_ft: 4.9, cabin_width_ft: 5.1, cabin_length_ft: 17.2, max_passengers: 10, wingspan_ft: 52.2, length_ft: 51.2, tail_height_ft: 16.7, takeoff_distance_ft: 3209, doc_per_hour_usd: [2400, 3100], reference_price_usd: 10500000 },
  { id: "latitude", maker: "Cessna", model: "Citation Latitude", class: "Midsize", range_nm: 2700, cruise_ktas: 446, cabin_height_ft: 6.0, cabin_width_ft: 6.4, cabin_length_ft: 21.8, max_passengers: 9, wingspan_ft: 72.3, length_ft: 62.3, tail_height_ft: 20.9, takeoff_distance_ft: 3580, doc_per_hour_usd: [3200, 4000], reference_price_usd: 16500000 },
  { id: "longitude", maker: "Cessna", model: "Citation Longitude", class: "Super-Midsize", range_nm: 3500, cruise_ktas: 483, cabin_height_ft: 6.0, cabin_width_ft: 6.4, cabin_length_ft: 25.2, max_passengers: 12, wingspan_ft: 68.9, length_ft: 73.2, tail_height_ft: 19.4, takeoff_distance_ft: 4810, doc_per_hour_usd: [3800, 4700], reference_price_usd: 26000000 },
  { id: "challenger3500", maker: "Bombardier", model: "Challenger 3500", class: "Super-Midsize", range_nm: 3400, cruise_ktas: 470, cabin_height_ft: 6.0, cabin_width_ft: 7.2, cabin_length_ft: 25.2, max_passengers: 10, wingspan_ft: 69.0, length_ft: 68.7, tail_height_ft: 20.0, takeoff_distance_ft: 4835, doc_per_hour_usd: [4200, 5200], reference_price_usd: 27000000 },
  { id: "challenger650", maker: "Bombardier", model: "Challenger 650", class: "Large Cabin", range_nm: 4000, cruise_ktas: 470, cabin_height_ft: 6.0, cabin_width_ft: 7.9, cabin_length_ft: 25.6, max_passengers: 12, wingspan_ft: 64.3, length_ft: 68.4, tail_height_ft: 20.7, takeoff_distance_ft: 5640, doc_per_hour_usd: [4900, 6000], reference_price_usd: 32000000 },
  { id: "g280", maker: "Gulfstream", model: "G280", class: "Super-Midsize", range_nm: 3600, cruise_ktas: 482, cabin_height_ft: 6.3, cabin_width_ft: 7.2, cabin_length_ft: 25.8, max_passengers: 10, wingspan_ft: 63.0, length_ft: 66.8, tail_height_ft: 21.3, takeoff_distance_ft: 4750, doc_per_hour_usd: [4100, 5000], reference_price_usd: 25000000 },
  { id: "g500", maker: "Gulfstream", model: "G500", class: "Large Cabin", range_nm: 5300, cruise_ktas: 516, cabin_height_ft: 6.2, cabin_width_ft: 7.6, cabin_length_ft: 41.5, max_passengers: 19, wingspan_ft: 86.3, length_ft: 91.2, tail_height_ft: 25.5, takeoff_distance_ft: 5300, doc_per_hour_usd: [6000, 7400], reference_price_usd: 48000000 },
  { id: "g650er", maker: "Gulfstream", model: "G650ER", class: "Ultra-Long-Range", range_nm: 7500, cruise_ktas: 516, cabin_height_ft: 6.3, cabin_width_ft: 8.2, cabin_length_ft: 46.8, max_passengers: 19, wingspan_ft: 99.6, length_ft: 99.8, tail_height_ft: 25.7, takeoff_distance_ft: 6299, doc_per_hour_usd: [6800, 8500], reference_price_usd: 65000000 },
  { id: "global7500", maker: "Bombardier", model: "Global 7500", class: "Ultra-Long-Range", range_nm: 7700, cruise_ktas: 516, cabin_height_ft: 6.2, cabin_width_ft: 8.0, cabin_length_ft: 54.4, max_passengers: 19, wingspan_ft: 104.0, length_ft: 111.0, tail_height_ft: 27.0, takeoff_distance_ft: 5760, doc_per_hour_usd: [7200, 9000], reference_price_usd: 73000000 },
  { id: "kingair360", maker: "Beechcraft", model: "King Air 360", class: "Turboprop", range_nm: 1806, cruise_ktas: 312, cabin_height_ft: 4.8, cabin_width_ft: 4.5, cabin_length_ft: 19.5, max_passengers: 11, wingspan_ft: 57.9, length_ft: 46.7, tail_height_ft: 14.3, takeoff_distance_ft: 3300, doc_per_hour_usd: [1650, 2200], reference_price_usd: 9200000 },
];

export const AIRPORTS = [
  { code: "PBI", name: "Palm Beach International", runway_ft: 10000 },
  { code: "BCT", name: "Boca Raton Airport", runway_ft: 6276 },
  { code: "SUA", name: "Witham Field, Stuart", runway_ft: 5828 },
  { code: "FXE", name: "Fort Lauderdale Executive", runway_ft: 6002 },
  { code: "F45", name: "North Palm Beach County General Aviation", runway_ft: 4300 },
];

/** Suitable needs at least 15% more runway than the sea-level ISA takeoff distance. Integer math keeps the boundary exact. */
export function runwaySuitability(runwayFt: number, takeoffFt: number): "suitable" | "marginal" | "insufficient" {
  if (Math.round(runwayFt * 100) >= Math.round(takeoffFt * 115)) return "suitable";
  return runwayFt >= takeoffFt ? "marginal" : "insufficient";
}

export class AmbiguousAircraftError extends Error {
  constructor(public candidates: string[]) {
    super("Ambiguous aircraft. Candidates: " + candidates.join(", "));
  }
}

/** Exact id/model match first; partial match only if exactly one candidate. Throws AmbiguousAircraftError otherwise. */
export function findAircraft(key: string): AircraftSpec | undefined {
  const k = key.trim().toLowerCase();
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  const exact = AIRCRAFT.find((a) => a.id === k) ?? AIRCRAFT.find((a) => norm(a.model) === norm(k) || norm(a.maker + a.model) === norm(k));
  if (exact) return exact;
  if (norm(k).length < 3) return undefined;
  const partial = AIRCRAFT.filter((a) => norm(a.maker + a.model).includes(norm(k)));
  if (partial.length > 1) throw new AmbiguousAircraftError(partial.map((a) => a.id));
  return partial[0];
}

export function aircraftTax(args: {
  purchase_price: number;
  trade_in_credit?: number;
  county: CountyId;
  custom_surtax_percent?: number;
  fly_away_exemption?: boolean;
  fly_away_confirmed?: boolean;
}) {
  const c = countyInfo(args.county, args.custom_surtax_percent ?? 0);
  const price = sanitize(args.purchase_price);
  const tradeIn = Math.min(price, sanitize(args.trade_in_credit ?? 0));
  // F.S. § 212.09: an eligible trade-in reduces the taxable price.
  const net = Math.max(0, price - tradeIn);
  const surtaxBase = Math.min(net, SURTAX_ITEM_CAP);
  const state = roundCents(net * STATE_SALES_TAX_RATE);
  const surtax = roundCents(surtaxBase * c.surtax_rate);
  const exempt = args.fly_away_exemption === true && args.fly_away_confirmed === true;
  const due = exempt ? 0 : roundCents(state + surtax);
  return {
    county: c,
    purchase_price: price,
    trade_in_credit: tradeIn,
    net_taxable_price: roundCents(net),
    surtax_base: surtaxBase,
    state_tax: exempt ? 0 : state,
    county_surtax: exempt ? 0 : surtax,
    total_tax_due: due,
    effective_tax_rate_percent: price > 0 ? roundTo((due / price) * 100, 4) : 0,
    total_delivered_cost: roundCents(net + due),
    fly_away_exemption_applied: exempt,
    fly_away_tax_avoided: exempt ? roundCents(state + surtax) : 0,
    fly_away_note:
      args.fly_away_exemption && !exempt
        ? "Fly-away exemption requested but not confirmed; tax shown without exemption. It applies only when every F.S. § 212.05(1)(a)2 condition is met and confirmed by the caller."
        : "Fly-away exemption (F.S. § 212.05(1)(a)2) applies only to qualifying nonresident purchases by or through a Florida registered dealer meeting removal and documentation deadlines.",
    citations: [
      "F.S. § 212.05: 6% Florida state sales and use tax.",
      "F.S. § 212.054(2)(b)1: county discretionary surtax applies only to the first $5,000 of a single item.",
      "FL DOR Aircraft Sales and Use Tax Return DR-15AIR.",
    ],
  };
}

export type HangarUse = "storage" | "exclusive_paint_repair";

export function hangarTax(monthlyRent: number, county: CountyId, customPct: number, use: HangarUse) {
  const c = countyInfo(county, customPct);
  const rent = roundCents(sanitize(monthlyRent));
  const exclusive = use === "exclusive_paint_repair";
  const combined = exclusive ? 0 : c.combined_rate;
  const tax = roundCents(rent * combined);
  const state = exclusive ? 0 : roundCents(rent * STATE_SALES_TAX_RATE);
  const surtax = exclusive ? 0 : roundCents(tax - state);
  return {
    county: c,
    hangar_use: use,
    monthly_base_rent: rent,
    combined_rate: combined,
    monthly_state_tax: state,
    monthly_county_surtax: surtax,
    monthly_tax: tax,
    monthly_total: roundCents(rent + tax),
    annual_base_rent: roundCents(rent * 12),
    annual_tax: roundCents(tax * 12),
    annual_total: roundCents((rent + tax) * 12),
    note: exclusive
      ? "TAA 25A-010: a hangar rented only to paint or repair aircraft, with no parking or storage, was treated as commercial rent (F.S. § 212.031, repealed Oct 1, 2025), not § 212.03(6) storage. That ruling binds DOR only on its own facts."
      : "Aircraft hangar, tie-down and airport storage rent stays taxable under F.S. § 212.03(6). The Oct 1, 2025 repeal of Florida commercial rent sales tax (F.S. § 212.031) did not repeal it. The $5,000 surtax cap applies to sales of tangible personal property, not to rent.",
    citations: exclusive
      ? ["FL DOR TAA 25A-010", "F.S. § 212.031 (repealed effective Oct 1, 2025)"]
      : ["F.S. § 212.03(6)", "F.S. § 212.12(10) (rounding per invoice)"],
  };
}

export type FitStatus = "fits" | "tight" | "no_fit";
const RANK: Record<FitStatus, number> = { fits: 0, tight: 1, no_fit: 2 };

export interface AxisResult {
  axis: string;
  available_ft: number;
  required_ft: number;
  clearance_ft: number;
  safety_margin_ft: number;
  status: FitStatus;
}

export function axisCheck(axis: string, available: number, required: number, margin: number): AxisResult {
  const a = sanitize(available);
  const r = sanitize(required);
  const m = sanitize(margin);
  const clearance = a - r;
  // Compare unrounded values; the tolerance only absorbs binary floating-point noise (~1e-9 ft).
  const eps = 1e-9;
  const status: FitStatus = clearance < -eps ? "no_fit" : clearance < m - eps ? "tight" : "fits";
  return {
    axis,
    available_ft: a,
    required_ft: r,
    clearance_ft: roundTo(clearance, 2),
    safety_margin_ft: m,
    status,
  };
}

/** Worst axis = highest status rank, then least slack beyond its margin (mirrors HangarFitEngine). */
export function worstAxis(axes: AxisResult[]): AxisResult {
  return axes.reduce((cur, next) => {
    const a = RANK[next.status] - RANK[cur.status];
    if (a > 0) return next;
    if (a < 0) return cur;
    return next.clearance_ft - next.safety_margin_ft < cur.clearance_ft - cur.safety_margin_ft ? next : cur;
  });
}

export function hangarFit(
  hangar: { door_width_ft: number; door_height_ft: number; depth_ft: number },
  aircraft: { wingspan_ft: number; tail_height_ft: number; length_ft: number },
  margins = { wingtip_ft: 5, tail_ft: 2, depth_ft: 5 },
) {
  const axes = [
    axisCheck("wingtip_door_width", hangar.door_width_ft, aircraft.wingspan_ft, margins.wingtip_ft),
    axisCheck("tail_door_height", hangar.door_height_ft, aircraft.tail_height_ft, margins.tail_ft),
    axisCheck("length_hangar_depth", hangar.depth_ft, aircraft.length_ft, margins.depth_ft),
  ];
  const worst = worstAxis(axes);
  return {
    status: worst.status,
    bottleneck_axis: worst.axis,
    axes,
    safety_margins_ft: margins,
    note: "fits = clearance meets the safety margin on every axis; tight = clears but below the margin; no_fit = aircraft exceeds an opening. Preliminary check; confirm with the hangar operator.",
  };
}
