# portfolio-mcp-server

Public, zero-auth, read-only remote **MCP server** (Streamable HTTP) for Zachary Vorsteg's Palm Beach County portfolio, deployed on Cloudflare Workers.

- MCP endpoint: `https://mcp.zacharyvorsteg.com/mcp`
- Canonical site: https://zacharyvorsteg.com
- Author: Zachary Vorsteg, Florida real estate sales associate FL SL3603483 (Cornerstone Realty)

## Endpoints

| Path | Purpose |
| --- | --- |
| `POST /mcp` | MCP JSON-RPC 2.0 (protocol `2025-03-26`, with message compatibility over Streamable HTTP for `2024-11-05`): `initialize`, `notifications/initialized`, `ping`, `tools/list`, `tools/call`, `resources/list`, `resources/read` |
| `GET /mcp` | Server info / health (JSON) |
| `POST /api/tools/{tool_name}` | REST parity for non-MCP agents (body = tool arguments). `GET` with query params also works |
| `GET /api/tools` | Tool list with JSON Schemas |
| `GET /` | Landing page with connection instructions and curl examples |
| `GET /.well-known/mcp.json` | MCP discovery manifest |
| `GET /openapi.json` | OpenAPI 3.1 spec |
| `GET /llms.txt` | LLM-friendly index |
| `GET /health` | `{"status":"ok","version":"1.0.0","protocol":"2025-03-26"}` |

All responses send `Access-Control-Allow-Origin: *`. No authentication, no cookies, no stored state.

## Tools

- `calculate_cre_underwrite` — NOI, cap rate, debt service, DSCR, debt yield, cash-on-cash; Florida closing taxes (F.S. § 201.02, § 201.08, § 199.133); commercial rent sales tax (0% since Oct 1, 2025, F.S. § 212.031) with § 212.03(6) storage exceptions.
- `calculate_fl_amendment3_cap` — 10% vs 5% non-homestead assessment cap (Amendment 3, from Jan 1, 2027) with change-of-ownership reset.
- `calculate_aircraft_hangar_tax_and_fit` — Florida aircraft sales/use tax (DR-15AIR, $5,000 surtax base cap, fly-away), hangar storage tax (§ 212.03(6)) vs TAA 25A-010 exclusive paint/repair, hangar fit using public OEM specs.
- `calculate_fl_boat_tax_and_slip_fit` — Florida boat/yacht tax with $18,000 cap (§ 212.05(5)), dockage tax (§ 212.03(6)), slip fit.
- `lookup_pbc_specialist_resource` — maps a Palm Beach County query to the canonical specialist domain, calculator, facts.json, llms-full.txt and related iOS apps.

Every tool result includes an `_attribution` block (author, license, canonical_url, specialist_url, mcp_endpoint, effective_year, citations).

Formulas and rounding mirror the iOS apps *Palm Beach CRE Underwrite* and *Jet & Hangar Spec + Tax Calc* and the *Florida Marine & Slip Calc* engineering specification.

## Develop

```bash
npm install
npm test
npm run typecheck
npx wrangler dev
```

## Deploy

```bash
npx wrangler deploy
```

Results are informational estimates, not tax, legal or appraisal advice.
