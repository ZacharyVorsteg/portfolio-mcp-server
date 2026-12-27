// CRE underwriting + Florida closing taxes + commercial rent tax.
// 1:1 with Palm Beach CRE Underwrite iOS (UnderwritingEngine.swift, FloridaTaxEngine.swift).
import { hundredDollarUnits, roundCents, roundTo } from "../money";

export const DEED_STAMP_PER_HUNDRED = 0.7;
export const MORTGAGE_STAMP_PER_HUNDRED = 0.35;
export const INTANGIBLE_TAX_RATE = 0.002;
export const PBC_TAXABLE_STORAGE_RATE = 0.065;

/** F.S. § 201.02: $0.70 per $100 of consideration or fraction thereof (outside Miami-Dade). */
export function deedDocStamps(price: number): number {
  return roundCents(hundredDollarUnits(price) * DEED_STAMP_PER_HUNDRED);
}
/** F.S. § 201.08: $0.35 per $100 or fraction thereof; uncapped. */
export function mortgageDocStamps(loan: number): number {
  return roundCents(hundredDollarUnits(loan) * MORTGAGE_STAMP_PER_HUNDRED);
}
/** F.S. § 199.133: nonrecurring 2-mill intangible tax; taxable principal limited to FL collateral value when lower. */
export function intangibleTax(loan: number, collateralValue = 0): number {
  if (!Number.isFinite(loan) || loan <= 0) return 0;
  const taxable = collateralValue > 0 ? Math.min(loan, collateralValue) : loan;
  return roundCents(taxable * INTANGIBLE_TAX_RATE);
}

export type RentException = "aircraft_storage" | "boat_dockage_storage" | "vehicle_parking_storage";

/** Tax on one monthly billing transaction, rounded to the cent on its own. */
export function monthlyRentTax(monthlyRent: number, exception: RentException | null): number {
  const rate = exception ? PBC_TAXABLE_STORAGE_RATE : 0;
  return roundCents(roundCents(Math.max(0, monthlyRent)) * rate);
}
export function annualRentTax(annualRent: number, exception: RentException | null): number {
  return roundCents(monthlyRentTax(annualRent / 12, exception) * 12);
}

export type DSCRHealth = "healthy" | "caution" | "stress" | "not_applicable";
export function dscrHealth(dscr: number | null): DSCRHealth {
  if (dscr === null) return "not_applicable";
  if (dscr >= 1.25) return "healthy";
  if (dscr >= 1.0) return "caution";
  return "stress";
}

/** Annual debt service from the standard monthly mortgage payment formula. */
export function annualDebtService(loan: number, ratePct: number, amortYears: number, interestOnly: boolean): number {
  if (!(loan > 0)) return 0;
  const annualRate = Math.max(0, ratePct) / 100;
  if (interestOnly) return loan * annualRate;
  const months = amortYears * 12;
  if (!(months > 0)) return 0;
  const m = annualRate / 12;
  if (m === 0) return (loan / months) * 12;
  // 1 - (1+m)^-n rewritten as -expm1(-n*log1p(m)) to avoid cancellation when m is tiny.
  const denom = -Math.expm1(-months * Math.log1p(m));
  const payment = (loan * m) / denom;
  return payment * 12;
}

export interface UnderwriteInput {
  purchase_price: number;
  gross_scheduled_income?: number;
  net_operating_income?: number;
  vacancy_percent?: number;
  operating_expenses?: number;
  operating_expense_percent?: number;
  loan_amount?: number;
  ltv_percent?: number;
  interest_rate_percent?: number;
  amortization_years?: number;
  interest_only?: boolean;
  building_sf?: number;
  include_closing_taxes?: boolean;
  buyer_pays_deed_stamps?: boolean;
  collateral_value?: number;
  monthly_rent?: number;
  rent_exception?: RentException | null;
}

export function underwrite(i: UnderwriteInput) {
  const price = Math.max(0, i.purchase_price);
  let egi: number;
  let gross: number | null = null;
  let opEx: number;
  let noi: number;
  let noiSource: string;
  if (i.net_operating_income !== undefined && i.gross_scheduled_income === undefined) {
    noi = i.net_operating_income;
    egi = Number.NaN;
    opEx = Number.NaN;
    noiSource = "net_operating_income (given)";
  } else {
    gross = Math.max(0, i.gross_scheduled_income ?? 0);
    const vacancy = Math.min(Math.max(i.vacancy_percent ?? 0, 0), 100) / 100;
    egi = gross * (1 - vacancy);
    if (i.operating_expenses !== undefined) opEx = Math.max(0, i.operating_expenses);
    else if (i.operating_expense_percent !== undefined) opEx = (egi * Math.max(0, i.operating_expense_percent)) / 100;
    else opEx = 0;
    noi = egi - opEx;
    noiSource = "gross_scheduled_income - vacancy - operating expenses";
  }

  let loan = 0;
  if (i.loan_amount !== undefined) loan = Math.max(0, i.loan_amount);
  else if (i.ltv_percent !== undefined) loan = (price * Math.min(Math.max(i.ltv_percent, 0), 100)) / 100;
  loan = roundCents(loan);

  const ads = annualDebtService(loan, i.interest_rate_percent ?? 0, i.amortization_years ?? 25, i.interest_only ?? false);
  const includeClosing = i.include_closing_taxes ?? true;
  const buyerDeed = i.buyer_pays_deed_stamps ?? false;
  const deed = deedDocStamps(price);
  const mort = mortgageDocStamps(loan);
  const intang = intangibleTax(loan, i.collateral_value ?? price);
  const buyerClosing = includeClosing ? mort + intang + (buyerDeed ? deed : 0) : 0;
  const sellerClosing = includeClosing ? (buyerDeed ? 0 : deed) : 0;
  const down = Math.max(0, price - loan);
  const equity = down + buyerClosing;
  const cashFlow = noi - ads;
  const dscr = ads > 0 ? noi / ads : null;

  const out: Record<string, unknown> = {
    inputs_used: {
      purchase_price: price,
      noi_source: noiSource,
      loan_amount: loan,
      interest_rate_percent: i.interest_rate_percent ?? 0,
      amortization_years: i.amortization_years ?? 25,
      interest_only: i.interest_only ?? false,
    },
    income: {
      gross_scheduled_income: gross === null ? null : roundCents(gross),
      effective_gross_income: Number.isNaN(egi) ? null : roundCents(egi),
      vacancy_loss: gross === null ? null : roundCents(gross - egi),
      operating_expenses: Number.isNaN(opEx) ? null : roundCents(opEx),
      net_operating_income: roundCents(noi),
    },
    returns: {
      cap_rate_percent: price > 0 ? roundTo((noi / price) * 100, 4) : null,
      price_per_sf: i.building_sf && i.building_sf > 0 && price > 0 ? roundCents(price / i.building_sf) : null,
      annual_debt_service: roundCents(ads),
      monthly_debt_service: roundCents(ads / 12),
      dscr: dscr === null ? null : roundTo(dscr, 4),
      dscr_health: dscrHealth(dscr),
      debt_yield_percent: loan > 0 ? roundTo((noi / loan) * 100, 4) : null,
      annual_cash_flow: roundCents(cashFlow),
      monthly_cash_flow: roundCents(cashFlow / 12),
      down_payment: roundCents(down),
      equity_required: roundCents(equity),
      cash_on_cash_percent: equity > 0 ? roundTo((cashFlow / equity) * 100, 4) : null,
    },
  };

  if (includeClosing) {
    out.florida_closing_taxes = {
      deed_doc_stamps: deed,
      deed_doc_stamps_paid_by: buyerDeed ? "buyer" : "seller (customary)",
      mortgage_doc_stamps: mort,
      nonrecurring_intangible_tax: intang,
      total: roundCents(deed + mort + intang),
      buyer_total: roundCents(buyerClosing),
      seller_total: roundCents(sellerClosing),
      citations: [
        "F.S. § 201.02: deed documentary stamp tax $0.70 per $100 or fraction thereof of consideration (outside Miami-Dade).",
        "F.S. § 201.08: mortgage documentary stamp tax $0.35 per $100 or fraction thereof of debt, uncapped.",
        "F.S. § 199.133: nonrecurring intangible tax of 2 mills (0.2%) on mortgage principal.",
      ],
    };
  }

  if (i.monthly_rent !== undefined) {
    const ex = i.rent_exception ?? null;
    const monthly = Math.max(0, i.monthly_rent);
    out.florida_rent_sales_tax = {
      monthly_rent: roundCents(monthly),
      rate: ex ? PBC_TAXABLE_STORAGE_RATE : 0,
      monthly_tax: monthlyRentTax(monthly, ex),
      annual_tax: roundCents(monthlyRentTax(monthly, ex) * 12),
      exception_applied: ex,
      citation: ex
        ? "F.S. § 212.03(6): aircraft tie-down/storage at airports, boat docking/storage, and motor-vehicle parking/storage remain taxable (6.5% in Palm Beach County) after the Oct 1, 2025 repeal of commercial rent tax."
        : "F.S. § 212.031 repealed effective Oct 1, 2025 (FL DOR TIP 25A01-04, TIP 25A01-11): Florida sales tax on commercial real property rent is 0%.",
    };
  }
  return out;
}

// ---------------- Amendment 3 ----------------
export const PRIOR_NON_HOMESTEAD_CAP = 0.1;
export const AMENDMENT3_CAP = 0.05;
export const AMENDMENT3_FIRST_TAX_YEAR = 2027;

export interface Amendment3Input {
  starting_value: number;
  appreciation_percent?: number;
  non_school_millage?: number;
  school_millage?: number;
  years?: number;
  resets_on_acquisition?: boolean;
}

/** Year 0 is the starting (assessed = just) value; year 1 is tax year 2027. Assessed value never exceeds just value. */
export function amendment3(i: Amendment3Input) {
  const years = Math.min(Math.max(Math.floor(i.years ?? 5), 1), 30);
  const growth = Math.max(-1, (i.appreciation_percent ?? 3) / 100);
  const nonSchoolRate = Math.max(0, i.non_school_millage ?? 0) / 1000;
  const schoolRate = Math.max(0, i.school_millage ?? 0) / 1000;
  const reset = i.resets_on_acquisition ?? false;
  let just = Math.max(0, i.starting_value);
  let a5 = just;
  let a10 = just;
  let cumulative = 0;
  const rows = [];
  for (let year = 1; year <= years; year++) {
    just *= 1 + growth;
    a5 = Math.min(just, a5 * (1 + AMENDMENT3_CAP));
    a10 = Math.min(just, a10 * (1 + PRIOR_NON_HOMESTEAD_CAP));
    if (year === 1 && reset) {
      a5 = just;
      a10 = just;
    }
    const tax5 = a5 * nonSchoolRate;
    const tax10 = a10 * nonSchoolRate;
    cumulative += tax10 - tax5;
    rows.push({
      year,
      tax_year: AMENDMENT3_FIRST_TAX_YEAR + year - 1,
      just_value: roundCents(just),
      assessed_5pct_cap: roundCents(a5),
      assessed_10pct_cap: roundCents(a10),
      non_school_tax_5pct_cap: roundCents(tax5),
      non_school_tax_10pct_cap: roundCents(tax10),
      school_tax_on_just_value: roundCents(just * schoolRate),
      annual_savings: roundCents(tax10 - tax5),
      cumulative_savings: roundCents(cumulative),
    });
  }
  return {
    assumptions: {
      starting_value: Math.max(0, i.starting_value),
      appreciation_percent: i.appreciation_percent ?? 3,
      non_school_millage: i.non_school_millage ?? 0,
      school_millage: i.school_millage ?? 0,
      years,
      resets_on_acquisition: reset,
    },
    summary: {
      final_tax_year: AMENDMENT3_FIRST_TAX_YEAR + years - 1,
      cumulative_non_school_tax_savings: roundCents(cumulative),
      note: reset
        ? "Change of ownership/control resets assessed value to just value for the following Jan 1 (F.S. § 193.1554 / § 193.1555), so the cap comparison restarts from the reset value."
        : "Caps limit annual growth of assessed value, not just (market) value. School levies are not limited by the non-homestead cap.",
    },
    projection: rows,
    citations: [
      "Fla. Const. Art. VII § 4(g)/(h): Amendment 3 (passed Nov 3, 2026) lowers the annual non-homestead assessment increase cap from 10% to 5% beginning Jan 1, 2027.",
      "F.S. § 193.1554 / § 193.1555: non-homestead property is reassessed at just value after a change of ownership or control.",
    ],
  };
}
