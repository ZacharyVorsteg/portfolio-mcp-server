// x402 v2 Bazaar discovery extension (extensions.bazaar) for the paid tools.
// Spec: https://github.com/x402-foundation/x402/blob/main/specs/extensions/bazaar.md
// Shape: { info: { input, output }, schema } where schema is a JSON Schema (draft 2020-12) validating info.
import { getTool } from "./tools";

export type DiscoveryTarget = { kind: "rest"; method: string } | { kind: "mcp" };

const INPUT_EXAMPLES: Record<string, Record<string, unknown>> = {
  verify_agent_trust_score: { endpoint_url: "https://mcp.zachvorsteg.com/mcp" },
  audit_florida_condo_compliance: { unit_count: 48, habitable_stories: 6, year_built: 1984, coastal_within_3_miles: true, has_website: false, sirs_completed: false, milestone_completed: false },
  calculate_net30_ar_recovery: { monthly_net30_revenue: 150000, pct_over_30_days: 35, pct_over_60_days: 12, avg_invoice_amount: 8500 },
  batch_cre_underwrite_and_tax: {
    properties: [
      { label: "A", purchase_price: 2000000, noi: 150000, prior_assessed_value: 1600000, annual_rent_income: 240000, loan_ltv: 65, interest_rate: 6.5, amort_years: 25 },
      { label: "B", purchase_price: 3000000, noi: 180000, prior_assessed_value: 2500000, annual_rent_income: 300000, loan_ltv: 60, interest_rate: 6.75, amort_years: 25 },
    ],
    rank_by: "cash_on_cash",
  },
};

// Compact representative outputs (one item per list) to keep the PAYMENT-REQUIRED header small.
const OUTPUT_EXAMPLES: Record<string, Record<string, unknown>> = {
  verify_agent_trust_score: {
    tool: "verify_agent_trust_score",
    endpoint_url: "https://mcp.zachvorsteg.com/mcp",
    trust_score: 100,
    grade: "A",
    readiness_ladder: { reachable: true, mcp_valid: true, x402_ready: true, metadata_complete: true },
    tool_count: 9,
  },
  audit_florida_condo_compliance: {
    tool: "audit_florida_condo_compliance",
    building_age_years: 42,
    applicability: { three_plus_habitable_stories: true, twenty_five_plus_units: true },
    risk_level: "high",
    compliance_gap_checklist: [{ gap: "milestone_inspection", status: "open" }],
  },
  calculate_net30_ar_recovery: {
    tool: "calculate_net30_ar_recovery",
    dso_days: 38.5,
    trapped_working_capital_usd: 192500,
    annual_carrying_cost_usd: 16362.5,
    scenarios: { reduce_dso_10_days: { dso_reduction_days: 10, new_dso_days: 28.5, cash_unlocked_usd: 50000, annual_carrying_cost_saved_usd: 4250 } },
  },
  batch_cre_underwrite_and_tax: {
    tool: "batch_cre_underwrite_and_tax",
    rank_by: "cash_on_cash",
    property_count: 2,
    best: "A",
    ranked_comparison: [{ rank: 1, label: "A", cap_rate_percent: 7.5, dscr: 1.4241, cash_on_cash_percent: 6.3166 }],
  },
};

const OUTPUT_SCHEMA = {
  type: "object",
  properties: { type: { type: "string" }, example: { type: "object" } },
  required: ["type"],
};

const DRAFT = "https://json-schema.org/draft/2020-12/schema";

function inputSchemaOf(tool: string): Record<string, unknown> {
  const t = getTool(tool);
  return (t?.inputSchema as Record<string, unknown>) ?? { type: "object" };
}

/** Build the spec-compliant extensions.bazaar object for a paid tool and the surface being probed. */
export function bazaarExtension(tool: string, target: DiscoveryTarget): Record<string, unknown> {
  const example = INPUT_EXAMPLES[tool] ?? {};
  const output = { type: "json", example: OUTPUT_EXAMPLES[tool] ?? { tool } };
  const schema = inputSchemaOf(tool);
  const props = (schema.properties as Record<string, unknown>) ?? {};
  const required = Array.isArray(schema.required) ? (schema.required as string[]) : [];

  if (target.kind === "mcp") {
    return {
      info: {
        input: { type: "mcp", toolName: tool, description: getTool(tool)?.description, transport: "streamable-http", inputSchema: schema, example },
        output,
      },
      schema: {
        $schema: DRAFT,
        type: "object",
        properties: {
          input: {
            type: "object",
            properties: {
              type: { type: "string", const: "mcp" },
              toolName: { type: "string" },
              description: { type: "string" },
              transport: { type: "string", enum: ["streamable-http", "sse"] },
              inputSchema: { type: "object" },
              example: { type: "object" },
            },
            required: ["type", "toolName", "inputSchema"],
            additionalProperties: false,
          },
          output: OUTPUT_SCHEMA,
        },
        required: ["input"],
      },
    };
  }

  const method = target.method.toUpperCase() === "GET" ? "GET" : "POST";
  if (method === "GET") {
    const querySchema: Record<string, unknown> = { type: "object", properties: props };
    if (required.length) querySchema.required = required;
    return {
      info: { input: { type: "http", method: "GET", queryParams: example }, output },
      schema: {
        $schema: DRAFT,
        type: "object",
        properties: {
          input: {
            type: "object",
            properties: {
              type: { type: "string", const: "http" },
              method: { type: "string", enum: ["GET", "HEAD", "DELETE"] },
              queryParams: querySchema,
              headers: { type: "object", additionalProperties: { type: "string" } },
            },
            required: ["type", "method"],
            additionalProperties: false,
          },
          output: OUTPUT_SCHEMA,
        },
        required: ["input"],
      },
    };
  }

  return {
    info: { input: { type: "http", method: "POST", bodyType: "json", body: example }, output },
    schema: {
      $schema: DRAFT,
      type: "object",
      properties: {
        input: {
          type: "object",
          properties: {
            type: { type: "string", const: "http" },
            method: { type: "string", enum: ["POST", "PUT", "PATCH"] },
            bodyType: { type: "string", enum: ["json", "form-data", "text"] },
            body: schema,
            queryParams: { type: "object", additionalProperties: { type: "string" } },
            headers: { type: "object", additionalProperties: { type: "string" } },
          },
          required: ["type", "method", "bodyType", "body"],
          additionalProperties: false,
        },
        output: OUTPUT_SCHEMA,
      },
      required: ["input"],
    },
  };
}
