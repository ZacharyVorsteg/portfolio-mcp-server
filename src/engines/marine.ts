// Florida boat/yacht sales tax ($18,000 cap), dockage tax and slip fit.
// Mirrors the Florida Marine & Slip Calc engineering brief (BoatTaxEngine, SlipEngine, SlipFitEngine).
import { roundCents, roundTo, sanitize } from "../money";
import { CountyId, STATE_SALES_TAX_RATE, SURTAX_ITEM_CAP, countyInfo } from "../counties";
import { AxisResult, axisCheck, worstAxis } from "./aircraft";

export const BOAT_TAX_CAP = 18_000;

export function boatTax(args: {
  purchase_price: number;
  trade_in_credit?: number;
  county: CountyId;
  custom_surtax_percent?: number;
  nonresident_removal_exemption?: boolean;
  nonresident_compliance_confirmed?: boolean;
}) {
  const c = countyInfo(args.county, args.custom_surtax_percent ?? 0);
  const price = sanitize(args.purchase_price);
  const tradeIn = Math.min(price, sanitize(args.trade_in_credit ?? 0));
  const net = Math.max(0, price - tradeIn);
  const state = roundCents(net * STATE_SALES_TAX_RATE);
  const surtaxBase = Math.min(net, SURTAX_ITEM_CAP);
  const surtax = roundCents(surtaxBase * c.surtax_rate);
  const uncapped = roundCents(state + surtax);
  const capped = Math.min(uncapped, BOAT_TAX_CAP);
  const exempt = args.nonresident_removal_exemption === true && args.nonresident_compliance_confirmed === true;
  const due = exempt ? 0 : capped;

  // Algebraic price where 6% x price + max county surtax = $18,000 (price above $5,000).
  const algebraic = (BOAT_TAX_CAP - c.max_surtax_per_item) / STATE_SALES_TAX_RATE;
  // First cent-rounded price at which the rounded uncapped tax reaches $18,000.
  let firstCent = Math.floor(algebraic * 100) / 100;
  const uncappedAt = (p: number) =>
    roundCents(roundCents(p * STATE_SALES_TAX_RATE) + roundCents(Math.min(p, SURTAX_ITEM_CAP) * c.surtax_rate));
  while (uncappedAt(firstCent) < BOAT_TAX_CAP) firstCent = roundCents(firstCent + 0.01);
  while (firstCent > 0.01 && uncappedAt(roundCents(firstCent - 0.01)) >= BOAT_TAX_CAP) firstCent = roundCents(firstCent - 0.01);

  return {
    county: c,
    purchase_price: price,
    trade_in_credit: roundCents(tradeIn),
    net_taxable_price: roundCents(net),
    state_tax_uncapped: state,
    surtax_base: surtaxBase,
    county_surtax_uncapped: surtax,
    uncapped_total_tax: uncapped,
    statutory_cap: BOAT_TAX_CAP,
    cap_applied: uncapped > BOAT_TAX_CAP,
    cap_savings: roundCents(Math.max(0, uncapped - capped)),
    nonresident_exemption_applied: exempt,
    total_tax_due: roundCents(due),
    effective_tax_rate_percent: price > 0 ? roundTo((due / price) * 100, 4) : 0,
    total_acquisition_cost: roundCents(price + due),
    net_cash_after_trade_in: roundCents(net + due),
    cap_threshold: {
      algebraic_price: roundTo(algebraic, 2),
      first_cent_rounded_price: firstCent,
      explanation:
        "At or above the first cent-rounded price, Florida tax on the boat equals the $18,000 cap (F.S. § 212.05(5)); the algebraic price is where 6% of price plus the maximum county surtax equals $18,000 before cent rounding.",
    },
    citations: [
      "F.S. § 212.05(5): combined Florida state sales/use tax and discretionary sales surtax on the sale or use of a boat is limited to $18,000.",
      "F.S. § 212.054(2)(b)1: discretionary surtax applies only to the first $5,000 of a single item.",
      "F.S. § 212.09: eligible trade-in credit reduces the taxable price.",
    ],
  };
}

export function dockageTax(args: {
  county: CountyId;
  custom_surtax_percent?: number;
  monthly_dockage?: number;
  vessel_loa_ft?: number;
  rate_per_foot_per_month?: number;
  shore_power_monthly?: number;
  fees_monthly?: number;
}) {
  const c = countyInfo(args.county, args.custom_surtax_percent ?? 0);
  const perFoot = args.monthly_dockage === undefined && args.rate_per_foot_per_month !== undefined;
  const base = perFoot
    ? roundCents(sanitize(args.vessel_loa_ft ?? 0) * sanitize(args.rate_per_foot_per_month ?? 0))
    : roundCents(sanitize(args.monthly_dockage ?? 0));
  const power = roundCents(sanitize(args.shore_power_monthly ?? 0));
  const fees = roundCents(sanitize(args.fees_monthly ?? 0));
  const subtotal = roundCents(base + power + fees);
  const tax = roundCents(subtotal * c.combined_rate);
  const total = roundCents(subtotal + tax);
  const loa = sanitize(args.vessel_loa_ft ?? 0);
  return {
    county: c,
    billing_mode: perFoot ? "per_foot" : "flat_monthly",
    monthly_base_dockage: base,
    shore_power_monthly: power,
    fees_monthly: fees,
    monthly_pretax_subtotal: subtotal,
    combined_rate: c.combined_rate,
    monthly_tax: tax,
    monthly_total_all_in: total,
    annual_pretax: roundCents(subtotal * 12),
    annual_tax: roundCents(tax * 12),
    annual_total_all_in: roundCents(total * 12),
    effective_all_in_per_foot: loa > 0 ? roundCents(total / loa) : null,
    note: "Boat docking and storage at docks or marinas remain taxable under F.S. § 212.03(6) after the Oct 1, 2025 repeal of commercial rent tax (F.S. § 212.031). The $5,000 surtax cap applies to tangible personal property sales, not dockage charges.",
    citations: ["F.S. § 212.03(6)", "F.S. § 212.031 (repealed effective Oct 1, 2025; FL DOR TIP 25A01-04)"],
  };
}

export function slipFit(
  vessel: { loa_ft: number; beam_ft: number; draft_ft: number; air_draft_ft?: number },
  slip: { length_ft: number; width_ft: number; depth_mlw_ft: number; bridge_clearance_mhw_ft?: number },
  margins = { length_ft: 2, beam_ft: 2, depth_ft: 1.5, air_draft_ft: 2 },
) {
  const axes: AxisResult[] = [
    axisCheck("length", slip.length_ft, vessel.loa_ft, margins.length_ft),
    axisCheck("beam", slip.width_ft, vessel.beam_ft, margins.beam_ft),
    axisCheck("under_keel_depth_mlw", slip.depth_mlw_ft, vessel.draft_ft, margins.depth_ft),
  ];
  if (slip.bridge_clearance_mhw_ft !== undefined && vessel.air_draft_ft !== undefined) {
    axes.push(axisCheck("air_draft_bridge_mhw", slip.bridge_clearance_mhw_ft, vessel.air_draft_ft, margins.air_draft_ft));
  }
  const worst = worstAxis(axes);
  return {
    status: worst.status,
    bottleneck_axis: worst.axis,
    axes,
    safety_margins_ft: margins,
    note: "fits = clearance meets the safety margin on every axis; tight = clears but below the margin; no_fit = vessel exceeds an available dimension. Depth is controlling depth at mean low water. Preliminary check; confirm with the marina.",
  };
}

export const VESSEL_CLASSES = [
  { class: "40' Express Cruiser", loa_ft: 40, beam_ft: 13, draft_ft: 3.5, air_draft_ft: 14 },
  { class: "55' Sportfish", loa_ft: 55, beam_ft: 17.5, draft_ft: 4.8, air_draft_ft: 28 },
  { class: "72' Motor Yacht", loa_ft: 72, beam_ft: 18.5, draft_ft: 5.2, air_draft_ft: 24 },
  { class: "95' Raised Pilothouse", loa_ft: 95, beam_ft: 22, draft_ft: 6.2, air_draft_ft: 30 },
  { class: "115' Tri-Deck", loa_ft: 115, beam_ft: 24.5, draft_ft: 7.0, air_draft_ft: 38 },
  { class: "130'+ Superyacht", loa_ft: 132, beam_ft: 26.5, draft_ft: 7.5, air_draft_ft: 44 },
];

export function findVesselClass(key: string) {
  const k = key.trim().toLowerCase().replace(/[^a-z0-9]/g, "");
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  const exact = VESSEL_CLASSES.find((v) => norm(v.class) === k);
  if (exact) return exact;
  const partial = k.length >= 4 ? VESSEL_CLASSES.filter((v) => norm(v.class).includes(k)) : [];
  return partial.length === 1 ? partial[0] : undefined;
}
