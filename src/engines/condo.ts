// Florida condo association statutory compliance engine (2026-2027).
// Grounded in the verified facts of the Dec 27, 2026 blind-spot demand brief. Operational checklist only; not legal advice.

export interface CondoInput {
  unit_count: number;
  habitable_stories: number;
  year_built: number;
  coastal_within_3_miles: boolean;
  has_website: boolean;
  sirs_completed: boolean;
  milestone_completed: boolean;
  as_of_date?: string; // YYYY-MM-DD, defaults to today (UTC)
}

export const CONDO_SOURCES = {
  sirs: "https://kelleygrantlaw.com/florida-condo-sirs-deadline-december-31-2026/",
  website: "https://covenantbuilders.org/breezeway/florida-condo-website-rule-25-units",
  estoppel: "https://hoanotes.com/hoa/florida/estoppel-certificates/",
  milestone: "https://hamiltonmikes.com/resources/condominium-law/milestone-inspection-requirements/",
  market: "https://rothfussteamrealty.com/blog/florida-condo-statistics/",
};

const DAY = 86_400_000;
function parseDate(s: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) throw new Error("bad date");
  return Date.UTC(+m[1], +m[2] - 1, +m[3]);
}
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);

export function auditCondo(i: CondoInput) {
  const asOfStr = i.as_of_date ?? new Date().toISOString().slice(0, 10);
  const asOf = parseDate(asOfStr);
  const asOfYear = new Date(asOf).getUTCFullYear();
  const age = asOfYear - i.year_built;
  const threePlus = i.habitable_stories >= 3;
  const twentyFivePlus = i.unit_count >= 25;

  const duties: Record<string, unknown>[] = [];
  const gaps: Record<string, unknown>[] = [];
  let riskPoints = 0;

  // 1. Milestone inspection (3+ habitable stories)
  const milestoneThreshold = i.coastal_within_3_miles ? 25 : 30;
  const milestoneYear = i.year_built + milestoneThreshold;
  const milestoneDue = threePlus && age >= milestoneThreshold;
  duties.push({
    duty: "milestone_inspection",
    applies: threePlus,
    rule: "Condominium buildings with 3 or more habitable stories need a milestone inspection at 30 years of age (25 years where the building is within 3 miles of the coastline and the local enforcement agency requires it), then every 10 years. Repairs must begin within the statutory period after a Phase 2 report.",
    building_age_years: age,
    age_threshold_years: threePlus ? milestoneThreshold : null,
    threshold_note: i.coastal_within_3_miles ? "Within 3 miles of the coast: the 25-year threshold applies only if the local enforcement agency decides so; otherwise 30 years." : "30-year threshold.",
    first_milestone_year_at_threshold: threePlus ? milestoneYear : null,
    completed: i.milestone_completed,
    source: CONDO_SOURCES.milestone,
  });
  if (threePlus && milestoneDue && !i.milestone_completed) {
    gaps.push({ gap: "milestone_inspection_not_completed", severity: "high", detail: "Building is " + age + " years old with " + i.habitable_stories + " habitable stories and milestone_completed is false. Confirm milestone inspection status with the local building official and a licensed engineer/architect." });
    riskPoints += 3;
  } else if (threePlus && !milestoneDue && milestoneYear - asOfYear <= 2 && !i.milestone_completed) {
    gaps.push({ gap: "milestone_inspection_approaching", severity: "medium", detail: "First milestone threshold year is " + milestoneYear + ". Plan the inspection and budget now." });
    riskPoints += 1;
  }

  // 2. Structural Integrity Reserve Study (SIRS)
  const pairedDeadline = Date.UTC(2026, 11, 31);
  const generalDeadline = Date.UTC(2025, 11, 31);
  const pairedEligible = threePlus && milestoneDue; // milestone due on or before Dec 31, 2026 and association chose to pair
  const daysToPaired = Math.round((pairedDeadline - asOf) / DAY);
  duties.push({
    duty: "structural_integrity_reserve_study",
    applies: threePlus,
    rule: "For most existing associations the general SIRS deadline was Dec 31, 2025 (HB 913 extended it one year). Associations that had a milestone inspection due on or before Dec 31, 2026 and chose to perform the SIRS at the same time must finish it by Dec 31, 2026. Within 45 days after receiving the study, the association must provide owners a copy or notice of its availability and file a completion statement with DBPR's Division. Officers or directors who knowingly and willfully fail to complete a required SIRS breach their fiduciary duty.",
    general_deadline: "2025-12-31",
    paired_milestone_deadline: "2026-12-31",
    paired_deadline_may_apply: pairedEligible,
    days_until_paired_deadline: daysToPaired,
    owner_notice_and_dbpr_filing_within_days: 45,
    completed: i.sirs_completed,
    source: CONDO_SOURCES.sirs,
  });
  if (threePlus && !i.sirs_completed) {
    if (pairedEligible && daysToPaired >= 0) {
      gaps.push({ gap: "sirs_not_completed", severity: "high", detail: "SIRS not completed. If the association paired its SIRS with a milestone inspection due on or before Dec 31, 2026, the paired deadline is Dec 31, 2026 (" + daysToPaired + " days from " + asOfStr + "). Otherwise the general deadline (Dec 31, 2025) has passed." });
      riskPoints += 3;
    } else {
      gaps.push({ gap: "sirs_not_completed", severity: "high", detail: "SIRS not completed and the applicable deadline (" + iso(pairedEligible ? pairedDeadline : generalDeadline) + ") has passed or the general Dec 31, 2025 deadline applies. Confirm status with association counsel promptly." });
      riskPoints += 3;
    }
  } else if (threePlus && i.sirs_completed) {
    gaps.push({ gap: "verify_45_day_sirs_notice_and_dbpr_filing", severity: "info", detail: "SIRS completed: confirm owners received a copy or notice and the completion statement was filed with DBPR within 45 days of receiving the study." });
  }

  // 3. Website / app and official-records posting (25+ units)
  duties.push({
    duty: "website_or_app_with_owner_records",
    applies: twentyFivePlus,
    rule: "Since Jan 1, 2026, condominium associations with 25 or more units must maintain a website or app with an owner-only section. Official records must be posted within 30 days after the association receives or creates them. Owner meeting notices must be posted at least 14 days before the meeting, and documents to be voted on at least 7 days before. Personal information must be redacted.",
    unit_threshold: 25,
    posting_clock_days: 30,
    owner_meeting_notice_days: 14,
    documents_for_vote_notice_days: 7,
    has_website: i.has_website,
    source: CONDO_SOURCES.website,
  });
  if (twentyFivePlus && !i.has_website) {
    gaps.push({ gap: "no_website_or_app_25_plus_units", severity: "high", detail: "Association has " + i.unit_count + " units and reports no website/app. The 25+ unit website requirement has applied since Jan 1, 2026." });
    riskPoints += 3;
  } else if (twentyFivePlus) {
    gaps.push({ gap: "verify_30_day_posting_and_redaction", severity: "info", detail: "Website reported: confirm official records are posted within 30 days, 14-day meeting notices and 7-day vote-document notices are met, and personal information is redacted." });
  }

  // 4. Records requests (all associations)
  duties.push({
    duty: "official_records_requests",
    applies: true,
    rule: "Records requests must be met within 10 working days; statutory damages start at $50 per day for up to 10 days.",
    response_clock: "10 working days",
    source: CONDO_SOURCES.website,
  });

  // 5. Estoppel certificates (all associations)
  duties.push({
    duty: "estoppel_certificates",
    applies: true,
    rule: "An HOA/condo association must issue an estoppel certificate within 10 business days. Current fee caps: $299 with no delinquency, plus up to $119 expedited, plus up to $179 if delinquent. If the association misses the deadline it may not charge a fee. Next DBPR inflation adjustment is due by July 1, 2027.",
    issuance_clock: "10 business days",
    fee_caps_usd: { base: 299, expedited_additional: 119, delinquent_additional: 179 },
    source: CONDO_SOURCES.estoppel,
  });

  const risk_level = riskPoints >= 5 ? "high" : riskPoints >= 3 ? "elevated" : riskPoints >= 1 ? "moderate" : "low";

  return {
    as_of_date: asOfStr,
    inputs: { unit_count: i.unit_count, habitable_stories: i.habitable_stories, year_built: i.year_built, coastal_within_3_miles: i.coastal_within_3_miles, has_website: i.has_website, sirs_completed: i.sirs_completed, milestone_completed: i.milestone_completed },
    building_age_years: age,
    applicability: { three_plus_habitable_stories: threePlus, twenty_five_plus_units: twentyFivePlus },
    risk_level,
    applicable_duties: duties,
    compliance_gap_checklist: gaps,
    recurring_clocks: [
      { item: "Official records posting (25+ units)", clock: "within 30 days after receipt or creation" },
      { item: "Owner meeting notice posting", clock: "at least 14 days before the meeting" },
      { item: "Documents to be voted on", clock: "at least 7 days before the meeting" },
      { item: "SIRS owner copy/notice + DBPR completion statement", clock: "within 45 days after receiving the study" },
      { item: "Records requests", clock: "within 10 working days" },
      { item: "Estoppel certificates", clock: "within 10 business days" },
    ],
    key_deadlines: [
      { deadline: "2025-12-31", item: "General SIRS deadline for most existing associations (HB 913 one-year extension)" },
      { deadline: "2026-01-01", item: "25+ unit website/app requirement in effect" },
      { deadline: "2026-12-31", item: "Paired SIRS deadline for associations with a milestone inspection due on or before Dec 31, 2026 that chose to do the SIRS at the same time" },
      { deadline: "2027-07-01", item: "Next DBPR estoppel fee inflation adjustment due" },
    ],
    market_context: { palm_beach_county_condo_projects: 2892, palm_beach_county_condo_units: 173963, source: CONDO_SOURCES.market },
    disclaimer: "Operational checklist generated from published summaries of Florida condominium requirements; not legal advice. Deadlines can depend on building-specific facts and local enforcement decisions. The association board retains its statutory duties; confirm with a licensed Florida community association attorney, the CAM and the local building official.",
  };
}
