// B2B Net-30 accounts receivable & working capital recovery engine.
// Grounded in the Dec 27, 2026 AR demand brief (Xero US Q2 2026 late-payment data; 12 CFR 1006.2; FCC 24-17 TCPA).
import { roundCents, roundTo } from "../money";

export interface ArInput {
  monthly_net30_revenue: number;
  avg_days_past_due?: number;
  pct_over_30_days?: number;
  pct_over_60_days?: number;
  cost_of_capital_apr?: number;
  avg_invoice_amount?: number;
  payment_terms_days?: number;
}

export const XERO_Q2_2026_AVG_DAYS_LATE = 8.5;
export const AR_SOURCES = {
  xero: "https://www.xero.com/us/guides/late-payment-small-business/",
  fdcpa: "https://www.ecfr.gov/current/title-12/chapter-X/part-1006/subpart-A/section-1006.2",
  tcpa: "https://docs.fcc.gov/public/attachments/FCC-24-17A1.pdf",
  payapp: "https://www.constrafor.com/the-build-up/pay-application-rejection-construction",
};

export function arRecovery(i: ArInput) {
  const monthly = Math.max(0, i.monthly_net30_revenue);
  const terms = i.payment_terms_days ?? 30;
  const late = i.avg_days_past_due ?? XERO_Q2_2026_AVG_DAYS_LATE;
  const apr = (i.cost_of_capital_apr ?? 8.5) / 100;
  const daily = monthly / 30;
  const dso = terms + late;
  const trapped = daily * dso;
  const carrying = trapped * apr;

  const scenario = (days: number) => {
    const d = Math.min(days, dso);
    const unlocked = daily * d;
    return { dso_reduction_days: days, new_dso_days: roundTo(dso - d, 2), cash_unlocked_usd: roundCents(unlocked), annual_carrying_cost_saved_usd: roundCents(unlocked * apr) };
  };

  const aging: Record<string, unknown> = {};
  if (i.pct_over_30_days !== undefined) aging.estimated_balance_over_30_days_past_invoice_usd = roundCents((trapped * i.pct_over_30_days) / 100);
  if (i.pct_over_60_days !== undefined) aging.estimated_balance_over_60_days_past_invoice_usd = roundCents((trapped * i.pct_over_60_days) / 100);
  if (i.pct_over_30_days !== undefined) aging.pct_over_30_days = i.pct_over_30_days;
  if (i.pct_over_60_days !== undefined) aging.pct_over_60_days = i.pct_over_60_days;

  const out: Record<string, unknown> = {
    assumptions: {
      monthly_net30_revenue: roundCents(monthly),
      payment_terms_days: terms,
      avg_days_past_due: late,
      avg_days_past_due_source: i.avg_days_past_due === undefined ? "Default 8.5 days: US small businesses were paid an average of 8.5 days late in Q2 2026 (Xero US)." : "Provided by caller.",
      cost_of_capital_apr_percent: roundTo(apr * 100, 4),
      method: "DSO = payment terms + average days past due. Trapped working capital = (monthly Net-30 revenue / 30) x DSO. Annual carrying cost = trapped working capital x cost of capital APR. Cash unlocked = daily revenue x DSO reduction.",
    },
    dso_days: roundTo(dso, 2),
    trapped_working_capital_usd: roundCents(trapped),
    annual_carrying_cost_usd: roundCents(carrying),
    monthly_carrying_cost_usd: roundCents(carrying / 12),
    scenarios: { reduce_dso_10_days: scenario(10), reduce_dso_15_days: scenario(15) },
    aging_estimate: Object.keys(aging).length ? aging : null,
    pre_bill_completeness_checklist: [
      { item: "PO number", why: "Missing PO numbers get invoices returned weeks later, restarting the payment clock." },
      { item: "Certificate of insurance (COI)", why: "Expired or incomplete COIs are a common reason construction pay applications are rejected." },
      { item: "Lien waiver (correct type, signed)", why: "Missing or incorrect lien waivers cause pay-app rejections; every kickback resets a cycle already 60-90+ days out." },
      { item: "W-9 on file", why: "AP teams hold vendor payments when vendor tax records are incomplete." },
      { item: "Signed ticket / delivery or completion backup", why: "Missing backup is a frequent cause of invoice disputes and delays." },
      { item: "Schedule of values matches contract (construction)", why: "Schedule-of-values mismatches trigger pay-app rejection." },
    ],
    follow_up_cadence_example: [
      { day: "Day 25", action: "Friendly pre-due reminder (email)" },
      { day: "Day 31", action: "First past-due reminder (email)" },
      { day: "Day 40", action: "Second reminder; SMS only where the customer agreed to texts" },
      { day: "Day 50", action: "Escalation by a human phone call" },
    ],
    compliance_guardrails: [
      "First-party only: send every reminder in the client's own business name. Under 12 CFR 1006.2(i) a creditor that uses any name other than its own indicating a third person is collecting can be treated as a debt collector.",
      "FDCPA 'debt' covers consumer obligations; residential customers of contractors are consumers, so never threaten legal action the client will not take.",
      "TCPA: AI-generated voices are 'artificial or prerecorded voice' (FCC Declaratory Ruling FCC 24-17) and require the called party's prior express consent. Default to email and human calls.",
      "Percentage-of-recovered pricing: get a Florida attorney's read before charging a % of recovered AR; flat fees avoid the issue.",
    ],
    citations: [
      "Xero US (Aug 19, 2026): US small businesses were paid an average of 8.5 days late in Q2 2026. " + AR_SOURCES.xero,
      "12 CFR 1006.2 (FDCPA definitions, debt collector / first-party name). " + AR_SOURCES.fdcpa,
      "FCC 24-17 Declaratory Ruling (AI voice calls under the TCPA). " + AR_SOURCES.tcpa,
      "Constrafor (Sep 11, 2026): pay application rejections for missing lien waivers, COIs and backup. " + AR_SOURCES.payapp,
    ],
  };
  if (i.avg_invoice_amount !== undefined && i.avg_invoice_amount > 0) {
    out.estimated_open_invoices = roundTo(trapped / i.avg_invoice_amount, 1);
  }
  return out;
}
