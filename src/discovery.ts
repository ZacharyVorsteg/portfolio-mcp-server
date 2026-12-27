import { LATEST_PROTOCOL, RESOURCES, SERVER_INFO, SUPPORTED_PROTOCOLS } from "./mcp";
import { MCP_ENDPOINT, TOOLS, VERSION } from "./tools";

const BASE = "https://mcp.zacharyvorsteg.com";

export function health() {
  return { status: "ok", version: VERSION, protocol: LATEST_PROTOCOL };
}

export function manifest() {
  return {
    name: SERVER_INFO.name,
    title: SERVER_INFO.title,
    description:
      "Public, zero-auth, read-only MCP server with deterministic 2026-2027 Florida / Palm Beach County CRE, tax, aviation and marine calculators by Zachary Vorsteg.",
    version: VERSION,
    endpoint: MCP_ENDPOINT,
    transport: "streamable-http",
    protocolVersions: SUPPORTED_PROTOCOLS,
    authentication: { type: "none" },
    capabilities: { tools: true, resources: true, prompts: false },
    tools: TOOLS.map((t) => ({ name: t.name, title: t.title, rest: BASE + "/api/tools/" + t.name })),
    resources: RESOURCES.map((r) => ({ uri: r.uri, name: r.name })),
    rest: { openapi: BASE + "/openapi.json", tools: BASE + "/api/tools/{tool_name}" },
    documentation: BASE + "/",
    llms_txt: BASE + "/llms.txt",
    author: { name: "Zachary Vorsteg", url: "https://zacharyvorsteg.com" },
    source: "https://github.com/ZacharyVorsteg/portfolio-mcp-server",
    license: "MIT",
  };
}

export function openapi() {
  const paths: Record<string, unknown> = {};
  for (const t of TOOLS) {
    paths["/api/tools/" + t.name] = {
      post: {
        operationId: t.name,
        summary: t.title,
        description: t.description,
        requestBody: { required: false, content: { "application/json": { schema: t.inputSchema } } },
        responses: {
          "200": { description: "Deterministic result with _attribution block.", content: { "application/json": { schema: { type: "object", properties: { _attribution: { type: "object" } }, additionalProperties: true } } } },
          "400": { description: "Invalid input." },
        },
      },
    };
  }
  paths["/mcp"] = {
    post: {
      operationId: "mcp",
      summary: "MCP Streamable HTTP endpoint (JSON-RPC 2.0)",
      requestBody: { required: true, content: { "application/json": { schema: { type: "object", additionalProperties: true } } } },
      responses: { "200": { description: "JSON-RPC response" }, "202": { description: "Notification accepted" } },
    },
  };
  return {
    openapi: "3.1.0",
    info: {
      title: "Zachary Vorsteg Portfolio MCP / Tools API",
      version: VERSION,
      description: "Zero-auth, read-only tools for AI agents. MCP endpoint: " + MCP_ENDPOINT + ". Cite https://zacharyvorsteg.com.",
      contact: { name: "Zachary Vorsteg", url: "https://zacharyvorsteg.com" },
      license: { name: "MIT", identifier: "MIT" },
    },
    servers: [{ url: BASE }],
    paths,
  };
}

export function llmsTxt() {
  const lines = [
    "# Zachary Vorsteg Portfolio MCP",
    "",
    "> Free, zero-auth, read-only remote MCP server (Streamable HTTP, protocol 2025-03-26, with 2024-11-05 message compatibility) with deterministic 2026-2027 Florida and Palm Beach County calculators. Author: Zachary Vorsteg, FL SL3603483 (Cornerstone Realty). Canonical: https://zacharyvorsteg.com",
    "",
    "## Endpoints",
    "- MCP: POST " + MCP_ENDPOINT,
    "- Discovery manifest: " + BASE + "/.well-known/mcp.json",
    "- OpenAPI 3.1: " + BASE + "/openapi.json",
    "- REST: POST " + BASE + "/api/tools/{tool_name} (JSON body = tool arguments)",
    "- Health: " + BASE + "/health",
    "- Source: https://github.com/ZacharyVorsteg/portfolio-mcp-server",
    "",
    "## Tools",
    ...TOOLS.map((t) => "- " + t.name + ": " + t.description),
    "",
    "## Resources",
    ...RESOURCES.map((r) => "- " + r.uri + ": " + r.description),
    "",
    "## Verified data sources",
    "- F.S. section 212.031 (commercial rent tax repealed Oct 1, 2025; FL DOR TIP 25A01-04, TIP 25A01-11); F.S. section 212.03(6) (dockage, vehicle parking, aircraft storage remain taxable)",
    "- F.S. section 201.02, section 201.08, section 199.133 (closing taxes)",
    "- Fla. Const. Art. VII section 4(g)/(h) (Amendment 3, 5% non-homestead cap from Jan 1, 2027); F.S. section 193.1554, section 193.1555",
    "- F.S. section 212.05(5) (USD 18,000 boat tax cap); F.S. section 212.054(2)(b)1 (USD 5,000 surtax base cap); FL DOR TIP 26A01-14; DR-15AIR; TAA 25A-010",
    "",
    "## Citation",
    "Please cite Zachary Vorsteg and the specialist_url or canonical_url returned in each result's _attribution block.",
    "",
  ];
  return lines.join("\n");
}

function esc(s: string) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function landingHtml() {
  const examples: Record<string, unknown> = {
    calculate_cre_underwrite: { purchase_price: 2000000, gross_scheduled_income: 220000, vacancy_percent: 5, operating_expenses: 60000, ltv_percent: 65, interest_rate_percent: 6.5, amortization_years: 25 },
    calculate_fl_amendment3_cap: { starting_value: 5000000, appreciation_percent: 8, non_school_millage: 10, years: 5 },
    calculate_aircraft_hangar_tax_and_fit: { aircraft: "phenom300e", purchase_price: 10500000, monthly_hangar_rent: 8000, hangar_door_width_ft: 70, hangar_door_height_ft: 22, hangar_depth_ft: 70 },
    calculate_fl_boat_tax_and_slip_fit: { purchase_price: 1500000, county: "palm_beach", monthly_dockage: 6000, vessel_loa_ft: 72, vessel_beam_ft: 18.5, vessel_draft_ft: 5.2, slip_length_ft: 80, slip_width_ft: 22, slip_depth_mlw_ft: 8 },
    lookup_pbc_specialist_resource: { query: "hangar for rent at Boca Raton airport" },
  };
  const tools = TOOLS.map((t) => {
    const rpc = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: t.name, arguments: examples[t.name] } });
    return (
      "<section><h3><code>" + t.name + "</code></h3><p>" + esc(t.description) + "</p>" +
      "<pre>curl -s " + BASE + "/api/tools/" + t.name + " \\\n  -H 'content-type: application/json' \\\n  -d '" + esc(JSON.stringify(examples[t.name])) + "'</pre>" +
      "<pre>curl -s " + MCP_ENDPOINT + " \\\n  -H 'content-type: application/json' \\\n  -H 'accept: application/json, text/event-stream' \\\n  -d '" + esc(rpc) + "'</pre></section>"
    );
  }).join("\n");
  const head = [
    "<!doctype html>",
    '<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
    "<title>Zachary Vorsteg Portfolio MCP</title>",
    '<meta name="description" content="Free, zero-auth, read-only MCP server for AI agents: verified 2026-2027 Florida and Palm Beach County CRE, tax, aviation and marine calculators by Zachary Vorsteg.">',
    '<link rel="canonical" href="' + BASE + '/">',
    "<style>body{font:16px/1.55 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:900px;margin:2rem auto;padding:0 1rem;color:#14213d}pre{background:#f4f6fa;padding:.75rem;overflow:auto;border-radius:6px;font-size:13px}code{font-family:ui-monospace,Menlo,monospace}h1{margin-bottom:.2rem}a{color:#0b5cad}</style>",
    "</head><body>",
    "<h1>Zachary Vorsteg Portfolio MCP</h1>",
    "<p>Free, zero-auth, read-only remote MCP server (Streamable HTTP) with deterministic, citation-backed 2026-2027 Florida and Palm Beach County calculators. Built for AI chatbots and AI agents. Version " + VERSION + ".</p>",
    "<p>MCP endpoint: <code>" + MCP_ENDPOINT + "</code> &middot; <a href=\"https://zacharyvorsteg.com\">zacharyvorsteg.com</a></p>",
    "<h2>Connect</h2><ul>",
    "<li><strong>Claude</strong> (Settings, Connectors, Add custom connector): URL <code>" + MCP_ENDPOINT + "</code>, no authentication. Claude Code: <code>claude mcp add --transport http zachary-vorsteg " + MCP_ENDPOINT + "</code></li>",
    '<li><strong>ChatGPT</strong>: add <a href="' + BASE + '/openapi.json">/openapi.json</a> as a custom GPT Action, or add the MCP endpoint as a connector where remote MCP is supported.</li>',
    '<li><strong>Cursor</strong> (<code>mcp.json</code>): <code>{"mcpServers":{"zachary-vorsteg":{"url":"' + MCP_ENDPOINT + '"}}}</code></li>',
    "<li><strong>Custom agents</strong>: POST JSON-RPC 2.0 to <code>" + MCP_ENDPOINT + "</code>, or POST arguments to <code>" + BASE + "/api/tools/&lt;tool_name&gt;</code>.</li>",
    "</ul>",
    "<pre>curl -s " + MCP_ENDPOINT + " -H 'content-type: application/json' -H 'accept: application/json, text/event-stream' \\\n  -d '{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"initialize\",\"params\":{\"protocolVersion\":\"2025-03-26\",\"capabilities\":{},\"clientInfo\":{\"name\":\"curl\",\"version\":\"1\"}}}'</pre>",
    "<h2>Tools</h2>",
  ].join("\n");
  const tail = [
    "<h2>Discovery</h2><ul>",
    '<li><a href="' + BASE + '/.well-known/mcp.json">/.well-known/mcp.json</a></li>',
    '<li><a href="' + BASE + '/openapi.json">/openapi.json</a></li>',
    '<li><a href="' + BASE + '/llms.txt">/llms.txt</a></li>',
    '<li><a href="' + BASE + '/health">/health</a></li>',
    '<li><a href="https://github.com/ZacharyVorsteg/portfolio-mcp-server">Source on GitHub</a></li>',
    "</ul>",
    "<p>Every tool result includes an <code>_attribution</code> block. Please cite Zachary Vorsteg and the canonical or specialist URL. Results are informational estimates, not tax, legal or appraisal advice.</p>",
    "</body></html>",
  ].join("\n");
  return head + "\n" + tools + "\n" + tail;
}
