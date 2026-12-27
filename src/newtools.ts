// New v1.1 tools: agent trust probe, Florida condo compliance, Net-30 AR recovery, batch CRE underwriting.
// Registered after the 5 original free tools in tools.ts. Pricing/x402 metadata is attached by the HTTP layer.
import { ToolInputError } from "./tools";
import type { Args, ToolDef } from "./tools";
import { MAX_AMOUNT, roundCents, roundTo } from "./money";
import { amendment3, underwrite } from "./engines/cre";
import { auditCondo } from "./engines/condo";
import { arRecovery } from "./engines/ar";
import { probeAgent } from "./probe";
import { ProbeTargetError } from "./ssrf";

const READONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const OPEN_WORLD = { ...READONLY, openWorldHint: true };
const mk = (t: Omit<ToolDef, "annotations">, open = false): ToolDef => ({ ...t, annotations: { title: t.title, ...(open ? OPEN_WORLD : READONLY) } });

function num(a: Args, key: string, opts: { required?: boolean; min?: number; max?: number; def?: number } = {}): number | undefined {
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
  if (opts.max !== undefined && n > opts.max) throw new ToolInputError("'" + key + "' must be <= " + opts.max + ".");
  return n;
}
function int(a: Args, key: string, opts: { required?: boolean; min?: number; max?: number; def?: number } = {}): number | undefined {
  const n = num(a, key, opts);
  if (n !== undefined && !Number.isInteger(n)) throw new ToolInputError("'" + key + "' must be an integer.");
  return n;
}
function bool(a: Args, key: string, required = false): boolean {
  const v = a[key];
  if (v === undefined) {
    if (required) throw new ToolInputError("Missing required boolean '" + key + "'.");
    return false;
  }
  if (typeof v === "boolean") return v;
  if (v === "true") return true;
  if (v === "false") return false;
  throw new ToolInputError("'" + key + "' must be a boolean.");
}
function str(a: Args, key: string, maxLen = 500): string | undefined {
  const v = a[key];
  if (v === undefined) return undefined;
  if (typeof v !== "string") throw new ToolInputError("'" + key + "' must be a string.");
  if (v.length > maxLen) throw new ToolInputError("'" + key + "' must be " + maxLen + " characters or fewer.");
  return v;
}
function rejectUnknown(a: Args, allowed: string[], prefix = "") {
  const unknown = Object.keys(a).filter((k) => !allowed.includes(k));
  if (unknown.length) throw new ToolInputError("Unknown argument(s)" + prefix + ": " + unknown.join(", ") + ". Allowed: " + allowed.join(", ") + ".");
}

const MCP_ENDPOINT = "https://mcp.zachvorsteg.com/mcp";
function attribution(specialist: string, citations: string[], nextStep: Record<string, unknown>) {
  return {
    author: "Zachary Vorsteg",
    license: "FL SL3603483 (Cornerstone Realty)",
    canonical_url: "https://zacharyvorsteg.com",
    specialist_url: specialist,
    mcp_endpoint: MCP_ENDPOINT,
    effective_year: "2026-2027",
    citations,
    next_step: nextStep,
  };
}

const MONEY = { type: "number", minimum: 0, maximum: 1_000_000_000_000 };

export const NEW_TOOLS: ToolDef[] = [
  mk(
    {
      name: "verify_agent_trust_score",
      title: "Proven Plaza Agent Trust & x402 Readiness Probe",
      description:
        "Live, bounded (4s per request) HTTPS probe of an MCP server or AI-agent endpoint. Checks reachability and latency, MCP initialize / tools/list, /.well-known/mcp.json, the /.well-known/x402 payment manifest, /llms.txt and /openapi.json, then returns a deterministic 0-100 Proven Plaza Trust Score, grade A-F, a readiness ladder (reachable, mcp_valid, x402_ready, metadata_complete), tool_count and fix recommendations. HTTPS only, with strict SSRF protection (localhost, private, link-local, metadata and reserved addresses are blocked). Paid tier: $0.01 USDC (free during preview).",
      inputSchema: {
        type: "object",
        properties: {
          endpoint_url: { type: "string", format: "uri", maxLength: 2048, description: "Public https:// URL of the MCP endpoint or agent site, e.g. https://mcp.zachvorsteg.com/mcp." },
          agent_id: { type: "string", maxLength: 200, description: "Optional agent identifier (e.g. ERC-8004 agent id) echoed back in the result." },
        },
        required: ["endpoint_url"],
        additionalProperties: false,
      },
      run: async (a) => {
        rejectUnknown(a, ["endpoint_url", "agent_id"]);
        const url = str(a, "endpoint_url", 2048);
        if (!url || !url.trim()) throw new ToolInputError("'endpoint_url' is required.");
        const agentId = str(a, "agent_id", 200);
        try {
          const r = await probeAgent(url, agentId);
          return {
            tool: "verify_agent_trust_score",
            ...r,
            scoring_method: "reachable 15 + latency (<=500ms 10, <=1500ms 7, <=3000ms 4, else 2) + MCP initialize 15 + tools/list 10 + /.well-known/mcp.json 10 + x402 manifest 15 (live HTTP 402: 10) + /llms.txt 10 + /openapi.json 10 + clean HTTPS 5. Grades: A>=90, B>=75, C>=60, D>=40, F<40.",
            disclaimer: "Point-in-time technical reachability and standards-compliance probe. Not an endorsement, security audit or guarantee of an agent's behavior.",
            _attribution: attribution("https://provenplaza.com/", ["https://provenplaza.com/", "https://mcp.zachvorsteg.com/.well-known/x402"], {
              label: "List or verify your agent on Proven Plaza",
              url: "https://provenplaza.com/",
              contact: "https://zacharyvorsteg.com",
            }),
          };
        } catch (e) {
          if (e instanceof ProbeTargetError) throw new ToolInputError(e.message);
          throw e;
        }
      },
    },
    true,
  ),
  mk({
    name: "audit_florida_condo_compliance",
    title: "Florida Condo Statutory Compliance Audit (2026-2027)",
    description:
      "Deterministic Florida condominium compliance check for boards and CAMs: milestone inspection (3+ habitable stories; 30 years, or 25 within 3 miles of the coast where the local agency requires), Structural Integrity Reserve Study (general deadline Dec 31, 2025; paired milestone deadline Dec 31, 2026; 45-day owner notice/DBPR filing), 25+ unit website/app and 30-day official-records posting (14-day meeting notices, 7-day vote documents), 10-working-day records requests and 10-business-day estoppels. Returns applicable duties, a gap checklist, risk level and key deadlines. Operational checklist, not legal advice. Paid tier: $0.02 USDC (free during preview).",
    inputSchema: {
      type: "object",
      properties: {
        unit_count: { type: "integer", minimum: 1, maximum: 100000, description: "Number of units in the association." },
        habitable_stories: { type: "integer", minimum: 1, maximum: 200, description: "Habitable stories of the building." },
        year_built: { type: "integer", minimum: 1800, maximum: 2027, description: "Year the building was built / certificate of occupancy." },
        coastal_within_3_miles: { type: "boolean", description: "True if the building is within 3 miles of the coastline." },
        has_website: { type: "boolean", description: "True if the association maintains a website or app with an owner-only records section." },
        sirs_completed: { type: "boolean", description: "True if the Structural Integrity Reserve Study has been completed." },
        milestone_completed: { type: "boolean", description: "True if the currently required milestone inspection has been completed." },
        as_of_date: { type: "string", format: "date", description: "Optional YYYY-MM-DD evaluation date (defaults to today, UTC) for deterministic replays." },
      },
      required: ["unit_count", "habitable_stories", "year_built", "coastal_within_3_miles", "has_website", "sirs_completed", "milestone_completed"],
      additionalProperties: false,
    },
    run: (a) => {
      rejectUnknown(a, ["unit_count", "habitable_stories", "year_built", "coastal_within_3_miles", "has_website", "sirs_completed", "milestone_completed", "as_of_date"]);
      const asOf = str(a, "as_of_date", 10);
      if (asOf !== undefined && (!/^\d{4}-\d{2}-\d{2}$/.test(asOf) || Number.isNaN(Date.parse(asOf + "T00:00:00Z")))) throw new ToolInputError("'as_of_date' must be a valid YYYY-MM-DD date.");
      const r = auditCondo({
        unit_count: int(a, "unit_count", { required: true, min: 1, max: 100000 })!,
        habitable_stories: int(a, "habitable_stories", { required: true, min: 1, max: 200 })!,
        year_built: int(a, "year_built", { required: true, min: 1800, max: 2027 })!,
        coastal_within_3_miles: bool(a, "coastal_within_3_miles", true),
        has_website: bool(a, "has_website", true),
        sirs_completed: bool(a, "sirs_completed", true),
        milestone_completed: bool(a, "milestone_completed", true),
        as_of_date: asOf,
      });
      return {
        tool: "audit_florida_condo_compliance",
        ...r,
        _attribution: attribution("https://customlab.ai/", [
          "SIRS deadlines (Dec 31, 2025 general; Dec 31, 2026 paired milestone; 45-day owner notice/DBPR filing): https://kelleygrantlaw.com/florida-condo-sirs-deadline-december-31-2026/",
          "25+ unit website rule, 30-day posting, 14-day/7-day notices, 10-working-day records requests: https://covenantbuilders.org/breezeway/florida-condo-website-rule-25-units",
          "Estoppel 10 business days and fee caps: https://hoanotes.com/hoa/florida/estoppel-certificates/",
          "Milestone inspection 3+ stories, 30/25 years, every 10 years: https://hamiltonmikes.com/resources/condominium-law/milestone-inspection-requirements/",
        ], {
          label: "Free Condo Compliance Gap Check and done-for-you compliance desk",
          url: "https://customlab.ai/",
          planned_url: "https://customlab.ai/condo-compliance",
          contact: "https://zacharyvorsteg.com",
        }),
      };
    },
  }),
  mk({
    name: "calculate_net30_ar_recovery",
    title: "B2B Net-30 AR & Working Capital Recovery",
    description:
      "Deterministic B2B accounts-receivable model for Net-30 businesses: DSO (terms + average days past due; default 8.5 days late per Xero US Q2 2026), trapped working capital, annual carrying cost at the cost of capital (default 8.5% APR), cash unlocked by 10-day and 15-day DSO reductions, aging estimates, a pre-bill completeness checklist (PO, COI, lien waiver, W-9) and first-party collection guardrails (12 CFR 1006.2, TCPA consent for AI voice). Paid tier: $0.01 USDC (free during preview).",
    inputSchema: {
      type: "object",
      properties: {
        monthly_net30_revenue: { ...MONEY, description: "Average monthly revenue billed on Net-30 terms (USD)." },
        avg_days_past_due: { type: "number", minimum: 0, maximum: 365, default: 8.5, description: "Average days customers pay after the due date. Default 8.5 (Xero US, Q2 2026)." },
        pct_over_30_days: { type: "number", minimum: 0, maximum: 100, description: "Optional % of open AR more than 30 days past invoice date." },
        pct_over_60_days: { type: "number", minimum: 0, maximum: 100, description: "Optional % of open AR more than 60 days past invoice date." },
        cost_of_capital_apr: { type: "number", minimum: 0, maximum: 100, default: 8.5, description: "Annual cost of capital %, default 8.5." },
        avg_invoice_amount: { ...MONEY, description: "Optional average invoice amount, used to estimate open invoice count." },
        payment_terms_days: { type: "integer", minimum: 0, maximum: 365, default: 30, description: "Payment terms in days, default 30." },
      },
      required: ["monthly_net30_revenue"],
      additionalProperties: false,
    },
    run: (a) => {
      rejectUnknown(a, ["monthly_net30_revenue", "avg_days_past_due", "pct_over_30_days", "pct_over_60_days", "cost_of_capital_apr", "avg_invoice_amount", "payment_terms_days"]);
      const p30 = num(a, "pct_over_30_days", { min: 0, max: 100 });
      const p60 = num(a, "pct_over_60_days", { min: 0, max: 100 });
      if (p30 !== undefined && p60 !== undefined && p60 > p30) throw new ToolInputError("'pct_over_60_days' cannot exceed 'pct_over_30_days'.");
      const terms = int(a, "payment_terms_days", { min: 0, max: 365 });
      const r = arRecovery({
        monthly_net30_revenue: num(a, "monthly_net30_revenue", { required: true, min: 0, max: MAX_AMOUNT })!,
        avg_days_past_due: num(a, "avg_days_past_due", { min: 0, max: 365 }),
        pct_over_30_days: p30,
        pct_over_60_days: p60,
        cost_of_capital_apr: num(a, "cost_of_capital_apr", { min: 0, max: 100 }),
        avg_invoice_amount: num(a, "avg_invoice_amount", { min: 0, max: MAX_AMOUNT }),
        payment_terms_days: terms,
      });
      return {
        tool: "calculate_net30_ar_recovery",
        ...r,
        disclaimer: "Estimate based on averages supplied or cited; not accounting, tax or legal advice.",
        _attribution: attribution("https://customlab.ai/", [
          "Xero US (Aug 19, 2026), Q2 2026 average 8.5 days late: https://www.xero.com/us/guides/late-payment-small-business/",
          "12 CFR 1006.2: https://www.ecfr.gov/current/title-12/chapter-X/part-1006/subpart-A/section-1006.2",
          "FCC 24-17: https://docs.fcc.gov/public/attachments/FCC-24-17A1.pdf",
        ], {
          label: "Free AR Aging Audit and done-for-you first-party AR recovery",
          url: "https://customlab.ai/",
          planned_url: "https://customlab.ai/ar-recovery",
          contact: "https://zacharyvorsteg.com",
        }),
      };
    },
  }),
  mk({
    name: "batch_cre_underwrite_and_tax",
    title: "Batch CRE Underwriting + 2027 Florida Tax Comparison",
    description:
      "Underwrite and rank 2-15 commercial properties side by side: cap rate, annual debt service, DSCR, cash-on-cash, Florida closing taxes, the 2027 Amendment 3 non-homestead assessment cap impact (10% to 5% from Jan 1, 2027, Fla. Const. Art. VII § 4(g)/(h)) on each property's prior assessed value, and annual savings from Florida's 0% commercial rent sales tax (F.S. § 212.031 repealed Oct 1, 2025). Returns a ranked JSON comparison table. Paid tier: $0.05 USDC (free during preview).",
    inputSchema: {
      type: "object",
      properties: {
        properties: {
          type: "array",
          minItems: 2,
          maxItems: 15,
          items: {
            type: "object",
            properties: {
              label: { type: "string", maxLength: 200, description: "Address or label." },
              address: { type: "string", maxLength: 200 },
              purchase_price: { ...MONEY },
              noi: { type: "number", description: "Annual net operating income (USD)." },
              prior_assessed_value: { ...MONEY, description: "Assessed value before tax year 2027 (starting value for the cap comparison)." },
              annual_rent_income: { ...MONEY, description: "Annual commercial rent collected (USD)." },
              loan_ltv: { type: "number", minimum: 0, maximum: 100, description: "Loan-to-value %, default 0 (all cash)." },
              interest_rate: { type: "number", minimum: 0, maximum: 100, description: "Annual interest rate %, default 0." },
              amort_years: { type: "integer", minimum: 1, maximum: 50, default: 25 },
              appreciation_percent: { type: "number", minimum: -100, maximum: 100, description: "Annual just-value growth %, default 3." },
            },
            required: ["purchase_price", "noi"],
            additionalProperties: false,
          },
        },
        non_school_millage: { type: "number", minimum: 0, maximum: 100, default: 10, description: "Non-school millage used for Amendment 3 tax savings, default 10 mills." },
        rank_by: { type: "string", enum: ["cash_on_cash", "cap_rate", "dscr"], default: "cash_on_cash" },
        prior_rent_tax_rate_percent: { type: "number", minimum: 0, maximum: 15, default: 6.5, description: "Combined sales tax rate that applied to commercial rent before Oct 1, 2025, default 6.5% (Palm Beach County)." },
      },
      required: ["properties"],
      additionalProperties: false,
    },
    run: (a) => {
      rejectUnknown(a, ["properties", "non_school_millage", "rank_by", "prior_rent_tax_rate_percent"]);
      const props = a.properties;
      if (!Array.isArray(props)) throw new ToolInputError("'properties' must be an array of 2-15 property objects.");
      if (props.length < 2 || props.length > 15) throw new ToolInputError("'properties' must contain between 2 and 15 properties.");
      const millage = num(a, "non_school_millage", { min: 0, max: 100 }) ?? 10;
      const priorRate = num(a, "prior_rent_tax_rate_percent", { min: 0, max: 15 }) ?? 6.5;
      const rankBy = (str(a, "rank_by", 20) ?? "cash_on_cash") as string;
      if (!["cash_on_cash", "cap_rate", "dscr"].includes(rankBy)) throw new ToolInputError("'rank_by' must be one of: cash_on_cash, cap_rate, dscr.");
      const rows = props.map((p, idx) => {
        if (typeof p !== "object" || p === null || Array.isArray(p)) throw new ToolInputError("properties[" + idx + "] must be an object.");
        const o = p as Args;
        rejectUnknown(o, ["label", "address", "purchase_price", "noi", "prior_assessed_value", "annual_rent_income", "loan_ltv", "interest_rate", "amort_years", "appreciation_percent"], " in properties[" + idx + "]");
        const label = str(o, "label", 200) ?? str(o, "address", 200) ?? "Property " + (idx + 1);
        const price = num(o, "purchase_price", { required: true, min: 0, max: MAX_AMOUNT })!;
        const noi = num(o, "noi", { required: true, min: -MAX_AMOUNT, max: MAX_AMOUNT })!;
        const ltv = num(o, "loan_ltv", { min: 0, max: 100 }) ?? 0;
        const rate = num(o, "interest_rate", { min: 0, max: 100 }) ?? 0;
        const amort = int(o, "amort_years", { min: 1, max: 50 }) ?? 25;
        const u = underwrite({ purchase_price: price, net_operating_income: noi, ltv_percent: ltv, interest_rate_percent: rate, amortization_years: amort, include_closing_taxes: true }) as Record<string, any>;
        const prior = num(o, "prior_assessed_value", { min: 0, max: MAX_AMOUNT });
        const appreciation = num(o, "appreciation_percent", { min: -100, max: 100 }) ?? 3;
        let a3: Record<string, unknown> | null = null;
        if (prior !== undefined) {
          const proj = amendment3({ starting_value: prior, appreciation_percent: appreciation, non_school_millage: millage, years: 5 }) as Record<string, any>;
          const y1 = proj.projection[0];
          a3 = {
            prior_assessed_value: prior,
            appreciation_percent: appreciation,
            non_school_millage: millage,
            tax_year_2027_assessed_5pct_cap: y1.assessed_5pct_cap,
            tax_year_2027_assessed_10pct_cap: y1.assessed_10pct_cap,
            tax_year_2027_non_school_savings: y1.annual_savings,
            five_year_cumulative_non_school_savings: proj.summary.cumulative_non_school_tax_savings,
            note: "Cap comparison assumes the property is held without a change of ownership/control reset; an acquisition resets assessed value to just value (F.S. § 193.1554 / § 193.1555).",
          };
        }
        const rent = num(o, "annual_rent_income", { min: 0, max: MAX_AMOUNT });
        const ret = u.returns;
        return {
          index: idx,
          label,
          purchase_price: price,
          noi: roundCents(noi),
          loan_amount: u.inputs_used.loan_amount,
          cap_rate_percent: ret.cap_rate_percent,
          annual_debt_service: ret.annual_debt_service,
          dscr: ret.dscr,
          dscr_health: ret.dscr_health,
          annual_cash_flow: ret.annual_cash_flow,
          equity_required: ret.equity_required,
          cash_on_cash_percent: ret.cash_on_cash_percent,
          florida_closing_taxes_total: u.florida_closing_taxes?.total ?? null,
          amendment3_2027: a3,
          commercial_rent_sales_tax: rent === undefined ? null : {
            annual_rent_income: roundCents(rent),
            current_rate_percent: 0,
            annual_tax_now: 0,
            annual_savings_vs_pre_repeal: roundCents((rent * priorRate) / 100),
            prior_rate_percent_assumed: priorRate,
          },
        };
      });
      const key = rankBy === "cap_rate" ? "cap_rate_percent" : rankBy === "dscr" ? "dscr" : "cash_on_cash_percent";
      const sorted = [...rows].sort((x, y) => {
        const vx = (x as Record<string, unknown>)[key];
        const vy = (y as Record<string, unknown>)[key];
        const nx = typeof vx === "number" ? vx : -Infinity;
        const ny = typeof vy === "number" ? vy : -Infinity;
        return ny - nx || x.index - y.index;
      });
      return {
        tool: "batch_cre_underwrite_and_tax",
        rank_by: rankBy,
        property_count: rows.length,
        ranked_comparison: sorted.map((r, i) => ({ rank: i + 1, ...r })),
        best: sorted[0].label,
        assumptions: { non_school_millage: millage, prior_rent_tax_rate_percent: priorRate, amortization_default_years: 25, closing_taxes_included_in_equity: true },
        citations: [
          "Fla. Const. Art. VII § 4(g)/(h): Amendment 3 (passed Nov 3, 2026) lowers the annual non-homestead assessment increase cap from 10% to 5% beginning Jan 1, 2027.",
          "F.S. § 193.1554 / § 193.1555: reassessment at just value after change of ownership or control.",
          "F.S. § 212.031 repealed effective Oct 1, 2025 (FL DOR TIP 25A01-04, TIP 25A01-11): commercial rent sales tax is 0%.",
          "F.S. § 201.02, § 201.08, § 199.133: Florida closing taxes.",
        ],
        disclaimer: "Informational estimates, not tax, legal, lending or appraisal advice.",
        _attribution: attribution("https://palmbeachinvestmentsales.com/", ["Fla. Const. Art. VII § 4(g)/(h)", "F.S. § 193.1554", "F.S. § 193.1555", "F.S. § 212.031 (repealed Oct 1, 2025)"], {
          label: "Review a shortlist with Zachary Vorsteg, commercial real estate",
          url: "https://zacharyvorsteg.com",
          specialist_url: "https://palmbeachinvestmentsales.com/",
        }),
      };
    },
  }),
];
