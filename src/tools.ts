import { NEW_TOOLS } from "./newtools";
import { COUNTY_IDS, CountyId } from "./counties";
import { MAX_AMOUNT } from "./money";
import { RentException, amendment3, underwrite } from "./engines/cre";
import {
  AIRCRAFT,
  AIRPORTS,
  aircraftTax,
  AmbiguousAircraftError,
  findAircraft,
  hangarFit,
  hangarTax,
  runwaySuitability,
} from "./engines/aircraft";
import { boatTax, dockageTax, findVesselClass, slipFit, VESSEL_CLASSES } from "./engines/marine";
import { lookupSpecialist } from "./directory";

export const VERSION = "1.1.0";
export const MCP_ENDPOINT = "https://mcp.zachvorsteg.com/mcp";

export class ToolInputError extends Error {}

export type Args = Record<string, unknown>;

export function num(a: Args, key: string, opts: { required?: boolean; min?: number; max?: number; def?: number } = {}): number | undefined {
  const v = a[key];
  if (v === null) throw new ToolInputError("'" + key + "' must not be null.");
  if (v === undefined) {
    if (opts.required) throw new ToolInputError("Missing required number '" + key + "'.");
    return opts.def;
  }
  let n: unknown = v;
  if (typeof v === "string") {
    const cleaned = v.replace(/[$,\s]/g, "");
    if (!/^-?(\d+\.?\d*|\.\d+)(e-?\d+)?$/i.test(cleaned)) throw new ToolInputError("'" + key + "' must be a finite number.");
    n = Number(cleaned);
  }
  if (typeof n !== "number" || !Number.isFinite(n)) throw new ToolInputError("'" + key + "' must be a finite number.");
  if (opts.min !== undefined && n < opts.min) throw new ToolInputError("'" + key + "' must be >= " + opts.min + ".");
  const max = opts.max ?? (opts.min !== undefined && opts.min >= 0 ? MAX_AMOUNT : undefined);
  if (max !== undefined && (n as number) > max) throw new ToolInputError("'" + key + "' must be <= " + max + ".");
  return n as number;
}
export function bool(a: Args, key: string, def = false): boolean {
  const v = a[key];
  if (v === undefined) return def;
  if (typeof v === "boolean") return v;
  if (v === "true") return true;
  if (v === "false") return false;
  throw new ToolInputError("'" + key + "' must be a boolean.");
}
export function str(a: Args, key: string, allowed?: readonly string[]): string | undefined {
  const v = a[key];
  if (v === undefined) return undefined;
  if (typeof v !== "string") throw new ToolInputError("'" + key + "' must be a string.");
  if (allowed && !allowed.includes(v)) throw new ToolInputError("'" + key + "' must be one of: " + allowed.join(", ") + ".");
  return v;
}
function county(a: Args): CountyId {
  const c = (str(a, "county", COUNTY_IDS) as CountyId | undefined) ?? "palm_beach";
  if (c === "custom" && a.custom_surtax_percent === undefined)
    throw new ToolInputError("'county' = 'custom' requires 'custom_surtax_percent'.");
  return c;
}
export function rejectUnknown(a: Args, allowed: string[]) {
  const unknown = Object.keys(a).filter((k) => !allowed.includes(k));
  if (unknown.length) throw new ToolInputError("Unknown argument(s): " + unknown.join(", ") + ". Allowed: " + allowed.join(", ") + ".");
}

export interface Attribution {
  author: string;
  license: string;
  canonical_url: string;
  specialist_url: string;
  mcp_endpoint: string;
  effective_year: string;
  citations: string[];
}

export function attribution(specialist: string, citations: string[]): Attribution {
  return {
    author: "Zachary Vorsteg",
    license: "FL SL3603483 (Cornerstone Realty)",
    canonical_url: "https://zacharyvorsteg.com",
    specialist_url: specialist,
    mcp_endpoint: MCP_ENDPOINT,
    effective_year: "2026-2027",
    citations,
  };
}

const MONEY = { type: "number", minimum: 0, maximum: 1_000_000_000_000 };
const COUNTY_PROP = {
  type: "string",
  enum: COUNTY_IDS,
  default: "palm_beach",
  description: "County surtax preset: palm_beach 0.5%, broward_2027 1.25% (from Jan 1, 2027), broward_pre_2027 1.0%, miami_dade 1.0%, martin 0.5%, custom (use custom_surtax_percent).",
};
const READONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

export interface ToolDef {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: typeof READONLY & { title: string };
  run: (args: Args) => Record<string, unknown> | Promise<Record<string, unknown>>;
}

export const tool = (t: Omit<ToolDef, "annotations">): ToolDef => ({ ...t, annotations: { title: t.title, ...READONLY } });

export const TOOLS: ToolDef[] = [
  tool({
    name: "calculate_cre_underwrite",
    title: "CRE Underwrite + Florida Closing Taxes",
    description:
      "Deterministic commercial real estate underwriting: NOI, cap rate, debt service, DSCR, debt yield, cash-on-cash, plus optional Florida closing taxes (deed doc stamps F.S. § 201.02, mortgage doc stamps § 201.08, 2-mill intangible tax § 199.133) and Florida commercial rent sales tax (0% since Oct 1, 2025; storage exceptions under § 212.03(6)). Provide gross_scheduled_income or net_operating_income.",
    inputSchema: {
      type: "object",
      properties: {
        purchase_price: { ...MONEY, description: "Purchase price in USD." },
        gross_scheduled_income: { ...MONEY, description: "Annual gross scheduled income (before vacancy)." },
        net_operating_income: { type: "number", description: "Annual NOI, if already known (used when gross_scheduled_income is omitted)." },
        vacancy_percent: { type: "number", minimum: 0, maximum: 100, default: 0 },
        operating_expenses: { ...MONEY, description: "Annual operating expenses in USD." },
        operating_expense_percent: { type: "number", minimum: 0, description: "Operating expenses as % of EGI (used if operating_expenses omitted)." },
        loan_amount: { ...MONEY },
        ltv_percent: { type: "number", minimum: 0, maximum: 100, description: "Used if loan_amount omitted." },
        interest_rate_percent: { type: "number", minimum: 0, maximum: 100, default: 0 },
        amortization_years: { type: "integer", minimum: 1, maximum: 50, default: 25 },
        interest_only: { type: "boolean", default: false },
        building_sf: { type: "number", minimum: 0 },
        include_closing_taxes: { type: "boolean", default: true },
        buyer_pays_deed_stamps: { type: "boolean", default: false, description: "Deed stamps are customarily a seller cost." },
        collateral_value: { ...MONEY, description: "Florida collateral value for intangible tax; defaults to purchase_price." },
        monthly_rent: { ...MONEY, description: "Optional monthly rent to compute Florida rent/storage sales tax." },
        rent_exception: {
          type: "string",
          enum: ["aircraft_storage", "boat_dockage_storage", "vehicle_parking_storage"],
          description: "Set only for charges that remain taxable under F.S. § 212.03(6).",
        },
      },
      required: ["purchase_price"],
      anyOf: [{ required: ["gross_scheduled_income"] }, { required: ["net_operating_income"] }],
      additionalProperties: false,
    },
    run: (a) => {
      const keys = ["purchase_price", "gross_scheduled_income", "net_operating_income", "vacancy_percent", "operating_expenses", "operating_expense_percent", "loan_amount", "ltv_percent", "interest_rate_percent", "amortization_years", "interest_only", "building_sf", "include_closing_taxes", "buyer_pays_deed_stamps", "collateral_value", "monthly_rent", "rent_exception"];
      rejectUnknown(a, keys);
      if (a.gross_scheduled_income === undefined && a.net_operating_income === undefined)
        throw new ToolInputError("Provide 'gross_scheduled_income' or 'net_operating_income'.");
      const amort = num(a, "amortization_years", { min: 1, max: 50 });
      if (amort !== undefined && !Number.isInteger(amort)) throw new ToolInputError("'amortization_years' must be an integer.");
      const result = underwrite({
        purchase_price: num(a, "purchase_price", { required: true, min: 0 })!,
        gross_scheduled_income: num(a, "gross_scheduled_income", { min: 0 }),
        net_operating_income: num(a, "net_operating_income", { min: -MAX_AMOUNT, max: MAX_AMOUNT }),
        vacancy_percent: num(a, "vacancy_percent", { min: 0, max: 100 }),
        operating_expenses: num(a, "operating_expenses", { min: 0 }),
        operating_expense_percent: num(a, "operating_expense_percent", { min: 0 }),
        loan_amount: num(a, "loan_amount", { min: 0 }),
        ltv_percent: num(a, "ltv_percent", { min: 0, max: 100 }),
        interest_rate_percent: num(a, "interest_rate_percent", { min: 0, max: 100 }),
        amortization_years: amort,
        interest_only: bool(a, "interest_only"),
        building_sf: num(a, "building_sf", { min: 0 }),
        include_closing_taxes: bool(a, "include_closing_taxes", true),
        buyer_pays_deed_stamps: bool(a, "buyer_pays_deed_stamps"),
        collateral_value: num(a, "collateral_value", { min: 0 }),
        monthly_rent: num(a, "monthly_rent", { min: 0 }),
        rent_exception: (str(a, "rent_exception", ["aircraft_storage", "boat_dockage_storage", "vehicle_parking_storage"]) as RentException | undefined) ?? null,
      });
      return {
        tool: "calculate_cre_underwrite",
        ...result,
        _attribution: attribution("https://palmbeachinvestmentsales.com/", [
          "F.S. § 201.02", "F.S. § 201.08", "F.S. § 199.133", "F.S. § 212.031 (repealed Oct 1, 2025; FL DOR TIP 25A01-04)",
        ]),
      };
    },
  }),
  tool({
    name: "calculate_fl_amendment3_cap",
    title: "Florida Amendment 3 Non-Homestead Assessment Cap",
    description:
      "Projects Florida non-homestead (including commercial) assessed value and non-school tax under the prior 10% annual cap vs the 5% cap from Amendment 3 (effective Jan 1, 2027; Fla. Const. Art. VII § 4(g)/(h)), with optional change-of-ownership reset (F.S. § 193.1554 / § 193.1555). Year 1 = tax year 2027.",
    inputSchema: {
      type: "object",
      properties: {
        starting_value: { ...MONEY, description: "Starting assessed/just value at Jan 1 before tax year 2027 (year 0)." },
        appreciation_percent: { type: "number", minimum: -100, maximum: 100, default: 3, description: "Annual just-value growth %." },
        non_school_millage: { type: "number", minimum: 0, maximum: 100, default: 0, description: "Non-school millage (mills)." },
        school_millage: { type: "number", minimum: 0, maximum: 100, default: 0 },
        years: { type: "integer", minimum: 1, maximum: 30, default: 5 },
        resets_on_acquisition: { type: "boolean", default: false, description: "True if a change of ownership/control resets assessed value to just value for tax year 2027." },
      },
      required: ["starting_value"],
      additionalProperties: false,
    },
    run: (a) => {
      rejectUnknown(a, ["starting_value", "appreciation_percent", "non_school_millage", "school_millage", "years", "resets_on_acquisition"]);
      const years = num(a, "years", { min: 1, max: 30 });
      if (years !== undefined && !Number.isInteger(years)) throw new ToolInputError("'years' must be an integer.");
      const result = amendment3({
        starting_value: num(a, "starting_value", { required: true, min: 0 })!,
        appreciation_percent: num(a, "appreciation_percent", { min: -100, max: 100 }),
        non_school_millage: num(a, "non_school_millage", { min: 0, max: 100 }),
        school_millage: num(a, "school_millage", { min: 0, max: 100 }),
        years,
        resets_on_acquisition: bool(a, "resets_on_acquisition"),
      });
      return {
        tool: "calculate_fl_amendment3_cap",
        ...result,
        _attribution: attribution("https://palmbeachinvestmentsales.com/florida-property-tax-reset-and-1031-calculator/", [
          "Fla. Const. Art. VII § 4(g)/(h)", "F.S. § 193.1554", "F.S. § 193.1555",
        ]),
      };
    },
  }),
  tool({
    name: "calculate_aircraft_hangar_tax_and_fit",
    title: "Florida Aircraft Tax, Hangar Tax & Hangar Fit",
    description:
      "Florida aircraft sales/use tax (6% state + county surtax on first $5,000; DR-15AIR; optional fly-away exemption), hangar storage tax (F.S. § 212.03(6), 6.5% Palm Beach County; TAA 25A-010 exclusive painting/repair hangar 0%), and hangar clearance fit (wingspan/tail height/length vs door width/height/depth) using public OEM specs. Any section is computed when its inputs are given; with no inputs returns the OEM catalog.",
    inputSchema: {
      type: "object",
      properties: {
        aircraft: { type: "string", description: "Catalog id or model, e.g. 'phenom300e', 'Citation Latitude', 'G650ER'. Catalog: " + AIRCRAFT.map((x) => x.id).join(", ") },
        purchase_price: { ...MONEY },
        trade_in_credit: { ...MONEY },
        county: COUNTY_PROP,
        custom_surtax_percent: { type: "number", minimum: 0, maximum: 2.5 },
        fly_away_exemption: { type: "boolean", default: false },
        fly_away_confirmed: { type: "boolean", default: false, description: "Exemption applies only if claimed AND confirmed." },
        monthly_hangar_rent: { ...MONEY },
        hangar_use: { type: "string", enum: ["storage", "exclusive_paint_repair"], default: "storage" },
        wingspan_ft: { type: "number", minimum: 0 },
        tail_height_ft: { type: "number", minimum: 0 },
        length_ft: { type: "number", minimum: 0 },
        hangar_door_width_ft: { type: "number", minimum: 0 },
        hangar_door_height_ft: { type: "number", minimum: 0 },
        hangar_depth_ft: { type: "number", minimum: 0 },
        wingtip_margin_ft: { type: "number", minimum: 0, default: 5 },
        tail_margin_ft: { type: "number", minimum: 0, default: 2 },
        depth_margin_ft: { type: "number", minimum: 0, default: 5 },
        include_runway_check: { type: "boolean", default: false },
      },
      additionalProperties: false,
    },
    run: (a) => {
      rejectUnknown(a, ["aircraft", "purchase_price", "trade_in_credit", "county", "custom_surtax_percent", "fly_away_exemption", "fly_away_confirmed", "monthly_hangar_rent", "hangar_use", "wingspan_ft", "tail_height_ft", "length_ft", "hangar_door_width_ft", "hangar_door_height_ft", "hangar_depth_ft", "wingtip_margin_ft", "tail_margin_ft", "depth_margin_ft", "include_runway_check"]);
      const c = county(a);
      const custom = num(a, "custom_surtax_percent", { min: 0, max: 2.5 }) ?? 0;
      for (const k of ["trade_in_credit", "wingspan_ft", "tail_height_ft", "length_ft", "hangar_door_width_ft", "hangar_door_height_ft", "hangar_depth_ft", "wingtip_margin_ft", "tail_margin_ft", "depth_margin_ft"]) num(a, k, { min: 0 });
      bool(a, "fly_away_exemption"); bool(a, "fly_away_confirmed"); bool(a, "include_runway_check");
      str(a, "hangar_use", ["storage", "exclusive_paint_repair"]);
      const key = str(a, "aircraft");
      let spec;
      try {
        spec = key ? findAircraft(key) : undefined;
      } catch (e) {
        if (e instanceof AmbiguousAircraftError) throw new ToolInputError("Ambiguous aircraft '" + key + "'. Candidates: " + e.candidates.join(", "));
        throw e;
      }
      if (key && !spec) throw new ToolInputError("Unknown aircraft '" + key + "'. Catalog: " + AIRCRAFT.map((x) => x.id).join(", "));
      const out: Record<string, unknown> = { tool: "calculate_aircraft_hangar_tax_and_fit" };
      if (spec) {
        out.aircraft = { id: spec.id, name: spec.maker + " " + spec.model, class: spec.class, wingspan_ft: spec.wingspan_ft, length_ft: spec.length_ft, tail_height_ft: spec.tail_height_ft, takeoff_distance_ft: spec.takeoff_distance_ft, source: "Published manufacturer figures for the aircraft type." };
      }
      const price = num(a, "purchase_price", { min: 0 });
      if (price !== undefined) {
        out.aircraft_purchase_tax = aircraftTax({
          purchase_price: price,
          trade_in_credit: num(a, "trade_in_credit", { min: 0 }),
          county: c,
          custom_surtax_percent: custom,
          fly_away_exemption: bool(a, "fly_away_exemption"),
          fly_away_confirmed: bool(a, "fly_away_confirmed"),
        });
      }
      const rent = num(a, "monthly_hangar_rent", { min: 0 });
      if (rent !== undefined) {
        out.hangar_tax = hangarTax(rent, c, custom, (str(a, "hangar_use", ["storage", "exclusive_paint_repair"]) as "storage" | "exclusive_paint_repair") ?? "storage");
      }
      const dims = {
        wingspan_ft: num(a, "wingspan_ft", { min: 0 }) ?? spec?.wingspan_ft,
        tail_height_ft: num(a, "tail_height_ft", { min: 0 }) ?? spec?.tail_height_ft,
        length_ft: num(a, "length_ft", { min: 0 }) ?? spec?.length_ft,
      };
      const hangarGiven = ["hangar_door_width_ft", "hangar_door_height_ft", "hangar_depth_ft"].some((k) => a[k] !== undefined);
      if (hangarGiven) {
        for (const k of ["hangar_door_width_ft", "hangar_door_height_ft", "hangar_depth_ft"]) if (a[k] === undefined) throw new ToolInputError("Hangar fit needs hangar_door_width_ft, hangar_door_height_ft and hangar_depth_ft.");
        if (dims.wingspan_ft === undefined || dims.tail_height_ft === undefined || dims.length_ft === undefined)
          throw new ToolInputError("Hangar fit needs 'aircraft' from the catalog or wingspan_ft, tail_height_ft and length_ft.");
        out.hangar_fit = hangarFit(
          { door_width_ft: num(a, "hangar_door_width_ft", { min: 0 })!, door_height_ft: num(a, "hangar_door_height_ft", { min: 0 })!, depth_ft: num(a, "hangar_depth_ft", { min: 0 })! },
          { wingspan_ft: dims.wingspan_ft, tail_height_ft: dims.tail_height_ft, length_ft: dims.length_ft },
          { wingtip_ft: num(a, "wingtip_margin_ft", { min: 0 }) ?? 5, tail_ft: num(a, "tail_margin_ft", { min: 0 }) ?? 2, depth_ft: num(a, "depth_margin_ft", { min: 0 }) ?? 5 },
        );
      }
      if (bool(a, "include_runway_check")) {
        if (!spec) throw new ToolInputError("include_runway_check needs a catalog 'aircraft'.");
        out.runway_check = {
          basis: "Comparison of published runway length with the manufacturer's sea-level ISA takeoff distance: meets_reference_plus_15pct = runway >= 1.15 x reference; meets_reference = runway >= reference; below_reference otherwise. Not an operational suitability determination; actual performance depends on weight, density altitude, wind, runway condition and obstacles.",
          airports: AIRPORTS.map((ap) => {
            const s = runwaySuitability(ap.runway_ft, spec.takeoff_distance_ft);
            return { ...ap, comparison: s === "suitable" ? "meets_reference_plus_15pct" : s === "marginal" ? "meets_reference" : "below_reference" };
          }),
        };
      }
      if (!spec && price === undefined && rent === undefined && !hangarGiven) {
        out.catalog = AIRCRAFT.map((x) => ({ id: x.id, name: x.maker + " " + x.model, class: x.class, wingspan_ft: x.wingspan_ft, length_ft: x.length_ft, tail_height_ft: x.tail_height_ft }));
      }
      out._attribution = attribution(rent !== undefined || hangarGiven ? "https://palmbeachhangars.com/hangar-fit-and-cost-calculator/" : "https://palmbeachjetsales.com/private-jet-cost-and-tax-calculator/", [
        "F.S. § 212.05", "F.S. § 212.054(2)(b)1", "F.S. § 212.03(6)", "FL DOR TAA 25A-010", "FL DOR DR-15AIR",
      ]);
      return out;
    },
  }),
  tool({
    name: "calculate_fl_boat_tax_and_slip_fit",
    title: "Florida Boat/Yacht Tax, Dockage Tax & Slip Fit",
    description:
      "Florida boat/yacht sales tax with the $18,000 cap (F.S. § 212.05(5)) for Palm Beach County (6.5%, $25 surtax cap, $299,583.33 threshold) or Broward 2027 (7.25%, $62.50 cap), dockage/slip tax (F.S. § 212.03(6)), and slip fit (LOA, beam, draft vs slip length, width, MLW depth, optional bridge air draft). Any section is computed when its inputs are given.",
    inputSchema: {
      type: "object",
      properties: {
        purchase_price: { ...MONEY },
        trade_in_credit: { ...MONEY },
        county: COUNTY_PROP,
        custom_surtax_percent: { type: "number", minimum: 0, maximum: 2.5 },
        nonresident_removal_exemption: { type: "boolean", default: false },
        nonresident_compliance_confirmed: { type: "boolean", default: false },
        monthly_dockage: { ...MONEY, description: "Flat monthly dockage/slip/storage charge." },
        rate_per_foot_per_month: { ...MONEY, description: "Used with vessel_loa_ft when monthly_dockage is omitted." },
        shore_power_monthly: { ...MONEY },
        fees_monthly: { ...MONEY },
        vessel_class: { type: "string", description: "Generic class benchmark: " + VESSEL_CLASSES.map((v) => v.class).join(", ") },
        vessel_loa_ft: { type: "number", minimum: 0 },
        vessel_beam_ft: { type: "number", minimum: 0 },
        vessel_draft_ft: { type: "number", minimum: 0 },
        vessel_air_draft_ft: { type: "number", minimum: 0 },
        slip_length_ft: { type: "number", minimum: 0 },
        slip_width_ft: { type: "number", minimum: 0 },
        slip_depth_mlw_ft: { type: "number", minimum: 0 },
        bridge_clearance_mhw_ft: { type: "number", minimum: 0 },
        length_margin_ft: { type: "number", minimum: 0, default: 2 },
        beam_margin_ft: { type: "number", minimum: 0, default: 2 },
        depth_margin_ft: { type: "number", minimum: 0, default: 1.5 },
        air_draft_margin_ft: { type: "number", minimum: 0, default: 2 },
      },
      additionalProperties: false,
    },
    run: (a) => {
      rejectUnknown(a, ["purchase_price", "trade_in_credit", "county", "custom_surtax_percent", "nonresident_removal_exemption", "nonresident_compliance_confirmed", "monthly_dockage", "rate_per_foot_per_month", "shore_power_monthly", "fees_monthly", "vessel_class", "vessel_loa_ft", "vessel_beam_ft", "vessel_draft_ft", "vessel_air_draft_ft", "slip_length_ft", "slip_width_ft", "slip_depth_mlw_ft", "bridge_clearance_mhw_ft", "length_margin_ft", "beam_margin_ft", "depth_margin_ft", "air_draft_margin_ft"]);
      const c = county(a);
      const custom = num(a, "custom_surtax_percent", { min: 0, max: 2.5 }) ?? 0;
      for (const k of ["trade_in_credit", "shore_power_monthly", "fees_monthly", "vessel_loa_ft", "vessel_beam_ft", "vessel_draft_ft", "vessel_air_draft_ft", "slip_length_ft", "slip_width_ft", "slip_depth_mlw_ft", "bridge_clearance_mhw_ft", "length_margin_ft", "beam_margin_ft", "depth_margin_ft", "air_draft_margin_ft"]) num(a, k, { min: 0 });
      bool(a, "nonresident_removal_exemption"); bool(a, "nonresident_compliance_confirmed");
      const out: Record<string, unknown> = { tool: "calculate_fl_boat_tax_and_slip_fit" };
      const vcKey = str(a, "vessel_class");
      const vc = vcKey ? findVesselClass(vcKey) : undefined;
      if (vcKey && !vc) throw new ToolInputError("Unknown vessel_class. Options: " + VESSEL_CLASSES.map((v) => v.class).join(", "));
      if (vc) out.vessel_class = { ...vc, source: "Generic yacht class benchmark, not a specific vessel." };
      const price = num(a, "purchase_price", { min: 0 });
      if (price !== undefined) {
        out.boat_purchase_tax = boatTax({
          purchase_price: price,
          trade_in_credit: num(a, "trade_in_credit", { min: 0 }),
          county: c,
          custom_surtax_percent: custom,
          nonresident_removal_exemption: bool(a, "nonresident_removal_exemption"),
          nonresident_compliance_confirmed: bool(a, "nonresident_compliance_confirmed"),
        });
      }
      const loa = num(a, "vessel_loa_ft", { min: 0 }) ?? vc?.loa_ft;
      if (a.monthly_dockage === undefined && a.rate_per_foot_per_month !== undefined && !(loa !== undefined && loa > 0))
        throw new ToolInputError("Per-foot dockage needs a positive vessel_loa_ft (or vessel_class).");
      if (a.monthly_dockage !== undefined || a.rate_per_foot_per_month !== undefined) {
        out.dockage_tax = dockageTax({
          county: c,
          custom_surtax_percent: custom,
          monthly_dockage: num(a, "monthly_dockage", { min: 0 }),
          vessel_loa_ft: loa,
          rate_per_foot_per_month: num(a, "rate_per_foot_per_month", { min: 0 }),
          shore_power_monthly: num(a, "shore_power_monthly", { min: 0 }),
          fees_monthly: num(a, "fees_monthly", { min: 0 }),
        });
      }
      const slipGiven = ["slip_length_ft", "slip_width_ft", "slip_depth_mlw_ft"].some((k) => a[k] !== undefined);
      if (slipGiven) {
        for (const k of ["slip_length_ft", "slip_width_ft", "slip_depth_mlw_ft"]) if (a[k] === undefined) throw new ToolInputError("Slip fit needs slip_length_ft, slip_width_ft and slip_depth_mlw_ft.");
        const beam = num(a, "vessel_beam_ft", { min: 0 }) ?? vc?.beam_ft;
        const draft = num(a, "vessel_draft_ft", { min: 0 }) ?? vc?.draft_ft;
        const airDraft = num(a, "vessel_air_draft_ft", { min: 0 }) ?? vc?.air_draft_ft;
        if (a.bridge_clearance_mhw_ft !== undefined && airDraft === undefined)
          throw new ToolInputError("bridge_clearance_mhw_ft needs vessel_air_draft_ft (or vessel_class) so the bridge check can be evaluated.");
        if (loa === undefined || beam === undefined || draft === undefined) throw new ToolInputError("Slip fit needs vessel_loa_ft, vessel_beam_ft and vessel_draft_ft (or vessel_class).");
        out.slip_fit = slipFit(
          { loa_ft: loa, beam_ft: beam, draft_ft: draft, air_draft_ft: airDraft },
          { length_ft: num(a, "slip_length_ft", { min: 0 })!, width_ft: num(a, "slip_width_ft", { min: 0 })!, depth_mlw_ft: num(a, "slip_depth_mlw_ft", { min: 0 })!, bridge_clearance_mhw_ft: num(a, "bridge_clearance_mhw_ft", { min: 0 }) },
          { length_ft: num(a, "length_margin_ft", { min: 0 }) ?? 2, beam_ft: num(a, "beam_margin_ft", { min: 0 }) ?? 2, depth_ft: num(a, "depth_margin_ft", { min: 0 }) ?? 1.5, air_draft_ft: num(a, "air_draft_margin_ft", { min: 0 }) ?? 2 },
        );
      }
      if (price === undefined && !slipGiven && out.dockage_tax === undefined && !vc) {
        out.vessel_classes = VESSEL_CLASSES;
      }
      out._attribution = attribution(slipGiven || out.dockage_tax ? "https://palmbeachboatslips.com/" : "https://palmbeachsportfish.com/florida-sportfish-tax-and-slip-calculator/", [
        "F.S. § 212.05(5)", "F.S. § 212.054(2)(b)1", "F.S. § 212.03(6)",
      ]);
      return out;
    },
  }),
  tool({
    name: "lookup_pbc_specialist_resource",
    title: "Palm Beach County Specialist Resource Lookup",
    description:
      "Maps a Palm Beach County real estate, aviation, marine, trades, insurance or business query to Zachary Vorsteg's canonical specialist domain, calculator URL, facts.json, llms-full.txt and related iOS apps (Palm Beach CRE Underwrite, Jet & Hangar Spec + Tax Calc, Florida Marine & Slip Calc).",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", minLength: 1, maxLength: 500 },
        lane: { type: "string", description: "Optional lane hint, e.g. cre, aviation, hangar, marine, insurance, marketing, design." },
        limit: { type: "integer", minimum: 1, maximum: 10, default: 3 },
      },
      required: ["query"],
      additionalProperties: false,
    },
    run: (a) => {
      rejectUnknown(a, ["query", "lane", "limit"]);
      const q = str(a, "query");
      if (!q || !q.trim()) throw new ToolInputError("'query' is required.");
      if (q.length > 500) throw new ToolInputError("'query' must be 500 characters or fewer.");
      const limit = num(a, "limit", { min: 1, max: 10 }) ?? 3;
      if (!Number.isInteger(limit)) throw new ToolInputError("'limit' must be an integer.");
      const r = lookupSpecialist(q, str(a, "lane"), Math.floor(limit));
      const top = r.matches[0]?.url ?? "https://zacharyvorsteg.com/";
      return { tool: "lookup_pbc_specialist_resource", ...r, _attribution: attribution(top, ["https://zacharyvorsteg.com/llms-full.txt"]) };
    },
  }),
];

export function errorAttribution() {
  return {
    author: "Zachary Vorsteg",
    license: "FL SL3603483 (Cornerstone Realty)",
    canonical_url: "https://zacharyvorsteg.com",
    mcp_endpoint: MCP_ENDPOINT,
    effective_year: "2026-2027",
  };
}

export function allTools(): ToolDef[] {
  return [...TOOLS, ...NEW_TOOLS];
}

export function getTool(name: string): ToolDef | undefined {
  return allTools().find((t) => t.name === name);
}

export async function runTool(name: string, args: unknown): Promise<Record<string, unknown>> {
  const t = getTool(name);
  if (!t) throw new ToolInputError("Unknown tool '" + name + "'. Available: " + allTools().map((x) => x.name).join(", ") + ".");
  if (args === undefined || args === null) args = {};
  if (typeof args !== "object" || Array.isArray(args)) throw new ToolInputError("Tool arguments must be a JSON object.");
  return await t.run(args as Args);
}

export function toolList() {
  return allTools().map(({ name, title, description, inputSchema, annotations }) => ({ name, title, description, inputSchema, annotations }));
}
