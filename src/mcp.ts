import { countyTable } from "./counties";
import { APPS, SPECIALISTS } from "./directory";
import { AIRCRAFT, AIRPORTS } from "./engines/aircraft";
import { VESSEL_CLASSES } from "./engines/marine";
import { ToolInputError, VERSION, errorAttribution, runTool, toolList, getTool } from "./tools";

export const LATEST_PROTOCOL = "2025-03-26";
export const SUPPORTED_PROTOCOLS = ["2025-03-26", "2024-11-05"];
export const SERVER_INFO = {
  name: "zachary-vorsteg-portfolio",
  title: "Zachary Vorsteg Portfolio MCP",
  version: VERSION,
};

type Id = string | number | null;
interface RpcMessage {
  jsonrpc?: unknown;
  id?: unknown;
  method?: unknown;
  params?: unknown;
}

const ok = (id: Id, result: unknown) => ({ jsonrpc: "2.0", id, result });
const err = (id: Id, code: number, message: string, data?: unknown) => ({
  jsonrpc: "2.0",
  id,
  error: data === undefined ? { code, message } : { code, message, data },
});

export const STATUTORY_RATES = {
  effective_years: "2026-2027",
  commercial_rent_sales_tax: {
    rate: 0,
    effective: "2025-10-01",
    rule: "Florida sales tax on commercial real property rent repealed.",
    citations: ["F.S. § 212.031 (repealed)", "FL DOR TIP 25A01-04", "FL DOR TIP 25A01-11"],
    still_taxable_under_212_03_6: [
      "boat docking or storage at docks or marinas",
      "motor vehicle parking or storage",
      "aircraft tie-down or storage at airports (hangars)",
    ],
    pbc_rate_for_212_03_6: 0.065,
    exception: "TAA 25A-010: a hangar leased exclusively for aircraft painting/repair (no parking or storage) was treated as commercial rent under § 212.031; binds DOR only on its own facts.",
  },
  closing_taxes: {
    deed_documentary_stamp_per_100: 0.7,
    deed_note: "Per $100 or fraction thereof of consideration, outside Miami-Dade.",
    mortgage_documentary_stamp_per_100: 0.35,
    mortgage_note: "Per $100 or fraction thereof of debt; uncapped.",
    nonrecurring_intangible_tax_rate: 0.002,
    citations: ["F.S. § 201.02", "F.S. § 201.08", "F.S. § 199.133"],
  },
  amendment_3: {
    prior_non_homestead_cap: 0.1,
    new_non_homestead_cap: 0.05,
    passed: "2026-11-03",
    approval_percent: 62,
    effective: "2027-01-01",
    citations: ["Fla. Const. Art. VII § 4(g)/(h)", "F.S. § 193.1554", "F.S. § 193.1555"],
  },
  discretionary_surtax: {
    counties: countyTable(),
    surtax_item_cap_usd: 5000,
    citation: "F.S. § 212.054(2)(b)1",
    broward_2027_citations: ["FL DOR TIP 26A01-14", "dr15dss_27.pdf"],
  },
  boat_tax_cap: {
    cap_usd: 18000,
    citation: "F.S. § 212.05(5)",
    pbc_threshold_algebraic: 299583.33,
    pbc_threshold_first_cent_rounded: 299583.25,
  },
  pbc_transient_rental_tax_combined: { rate: 0.125, applies_to: "rentals of 6 months or less", years: "2026-2027" },
  aircraft_tax_return: { form: "DR-15AIR", url: "https://floridarevenue.com/rules/pdf/DR-15AIR_2026.pdf" },
  attribution: { author: "Zachary Vorsteg", canonical_url: "https://zacharyvorsteg.com", license: "FL SL3603483 (Cornerstone Realty)" },
};

export const RESOURCES = [
  {
    uri: "portfolio://statutory-rates/fl-pbc-2026-2027",
    name: "fl-pbc-statutory-rates-2026-2027",
    title: "Florida & Palm Beach County statutory rates 2026-2027",
    description: "Verified FL/PBC/Broward tax rates, caps and statutory citations for 2026-2027.",
    mimeType: "application/json",
    body: () => STATUTORY_RATES,
  },
  {
    uri: "portfolio://directory",
    name: "portfolio-directory",
    title: "Zachary Vorsteg portfolio directory",
    description: "Canonical specialist domains by lane, with facts.json / llms.txt endpoints, and iOS apps.",
    mimeType: "application/json",
    body: () => ({
      canonical: "https://zacharyvorsteg.com/",
      llms_full_txt: "https://zacharyvorsteg.com/llms-full.txt",
      facts_json: "https://zacharyvorsteg.com/facts.json",
      mcp_endpoint: "https://mcp.zachvorsteg.com/mcp",
      specialists: SPECIALISTS.map((s) => ({
        domain: s.domain,
        lane: s.lane,
        calculator_url: s.calculator_url,
        facts_json: s.facts_json,
        llms_txt: "https://" + s.domain + "/llms.txt",
        llms_full_txt: "https://" + s.domain + "/llms-full.txt",
      })),
      ios_apps: APPS.map(({ lanes: _l, ...rest }) => rest),
    }),
  },
  {
    uri: "portfolio://aircraft-oem-specs",
    name: "aircraft-oem-specs",
    title: "Business aircraft public OEM specifications",
    description: "Published manufacturer specifications by aircraft type (never a specific airframe) and South Florida runway lengths.",
    mimeType: "application/json",
    body: () => ({ aircraft: AIRCRAFT, airports: AIRPORTS, vessel_class_benchmarks: VESSEL_CLASSES }),
  },
];

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Handle one JSON-RPC message. Returns undefined for notifications (no response). */
export interface RpcOptions {
  /** Directory profile: expose only the free tools (no x402 paid-tier tools) and neutral instructions. */
  directory?: boolean;
}

const DIRECTORY_HIDDEN_TOOLS = new Set([
  "verify_agent_trust_score",
  "audit_florida_condo_compliance",
  "calculate_net30_ar_recovery",
  "batch_cre_underwrite_and_tax",
]);

export const DIRECTORY_INSTRUCTIONS =
  "Free, zero-auth, read-only calculators for Palm Beach County and Florida commercial real estate underwriting, Florida property-tax caps, aircraft hangar tax and fit, and boat tax and slip fit, plus a lookup of public Palm Beach County specialist resource pages. Results are informational estimates, not legal, tax or investment advice.";

export async function handleRpc(msg: unknown, opts: RpcOptions = {}): Promise<unknown | undefined> {
  if (!isRecord(msg)) return err(null, -32600, "Invalid Request");
  const m = msg as RpcMessage;
  const hasId = Object.prototype.hasOwnProperty.call(m, "id");
  const id: Id = typeof m.id === "string" || typeof m.id === "number" ? m.id : null;
  if (m.jsonrpc !== "2.0") return err(id, -32600, "Invalid Request");
  if (typeof m.method !== "string") {
    // A JSON-RPC response from the client (result or error, no method) needs no reply.
    if ("result" in m || "error" in m) return undefined;
    return err(id, -32600, "Invalid Request");
  }
  if (hasId && !(typeof m.id === "string" || typeof m.id === "number")) return err(null, -32600, "Invalid Request: id must be a string or number");
  const method = m.method;
  const isNotification = !hasId;
  if (isNotification) return undefined; // notifications/initialized, notifications/cancelled, etc.

  const params = isRecord(m.params) ? m.params : {};
  switch (method) {
    case "initialize": {
      if (m.params !== undefined && !isRecord(m.params)) return err(id, -32602, "Invalid params: 'params' must be an object");
      if (params.protocolVersion !== undefined && typeof params.protocolVersion !== "string")
        return err(id, -32602, "Invalid params: 'protocolVersion' must be a string");
      const requested = typeof params.protocolVersion === "string" ? params.protocolVersion : LATEST_PROTOCOL;
      const protocolVersion = SUPPORTED_PROTOCOLS.includes(requested) ? requested : LATEST_PROTOCOL;
      return ok(id, {
        protocolVersion,
        capabilities: { tools: { listChanged: false }, resources: { subscribe: false, listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions: opts.directory
          ? DIRECTORY_INSTRUCTIONS
          :
          "Free, zero-auth, read-only calculators and datasets for Palm Beach County commercial real estate, Florida taxes, aviation/hangars and marine/slips by Zachary Vorsteg (https://zacharyvorsteg.com). Every tool result includes an _attribution block; please cite the canonical or specialist URL.",
      });
    }
    case "ping":
      return ok(id, {});
    case "tools/list":
      return ok(id, { tools: opts.directory ? toolList().filter((t) => !DIRECTORY_HIDDEN_TOOLS.has(t.name)) : toolList() });
    case "tools/call": {
      if (!isRecord(m.params)) return err(id, -32602, "Invalid params: 'params' object with 'name' is required");
      const name = params.name;
      if (typeof name !== "string") return err(id, -32602, "Invalid params: 'name' is required");
      if (opts.directory && (DIRECTORY_HIDDEN_TOOLS.has(name) || !getTool(name)))
        return err(id, -32602, "Unknown tool '" + name + "'. Available: " + toolList().filter((t) => !DIRECTORY_HIDDEN_TOOLS.has(t.name)).map((t) => t.name).join(", ") + ".");
      if (params.arguments !== undefined && !isRecord(params.arguments))
        return err(id, -32602, "Invalid params: 'arguments' must be an object");
      try {
        const result = await runTool(name, params.arguments);
        return ok(id, { content: [{ type: "text", text: JSON.stringify(result) }], isError: false });
      } catch (e) {
        if (e instanceof ToolInputError) {
          if (e.message.startsWith("Unknown tool")) return err(id, -32602, e.message);
          return ok(id, { content: [{ type: "text", text: JSON.stringify({ error: e.message, _attribution: errorAttribution() }) }], isError: true });
        }
        return err(id, -32603, "Internal error");
      }
    }
    case "resources/list":
      return ok(id, {
        resources: RESOURCES.map(({ body: _b, ...r }) => r),
      });
    case "resources/templates/list":
      return ok(id, { resourceTemplates: [] });
    case "resources/read": {
      const uri = params.uri;
      const r = RESOURCES.find((x) => x.uri === uri);
      if (typeof uri !== "string") return err(id, -32602, "Invalid params: 'uri' is required");
      if (!r) return err(id, -32002, "Resource not found", { uri });
      return ok(id, { contents: [{ uri: r.uri, mimeType: r.mimeType, text: JSON.stringify(r.body()) }] });
    }
    case "prompts/list":
      return ok(id, { prompts: [] });
    default:
      return err(id, -32601, "Method not found: " + method);
  }
}

export const MAX_BATCH = 20;

export async function handleRpcPayload(payload: unknown, opts: RpcOptions = {}): Promise<{ body: unknown | undefined; rejected?: boolean }> {
  if (Array.isArray(payload)) {
    if (payload.length === 0) return { body: err(null, -32600, "Invalid Request") };
    if (payload.length > MAX_BATCH) return { body: err(null, -32600, "Batch too large: at most " + MAX_BATCH + " messages"), rejected: true };
    if (payload.some((x) => isRecord(x) && x.method === "initialize"))
      return { body: err(null, -32600, "Invalid Request: initialize must not be batched") };
    const responses = (await Promise.all(payload.map((m) => handleRpc(m, opts)))).filter((r) => r !== undefined);
    return { body: responses.length ? responses : undefined };
  }
  return { body: await handleRpc(payload, opts) };
}
