# portfolio-mcp-server

Public, zero-auth, read-only remote **MCP server** (Streamable HTTP) for Zachary Vorsteg's Palm Beach County portfolio, deployed on Cloudflare Workers.

- MCP endpoint: `https://mcp.zachvorsteg.com/mcp`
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

## v1.1.0: paid-tier tools + x402 (preview_free by default)

Free forever: `calculate_cre_underwrite`, `calculate_fl_amendment3_cap`, `calculate_aircraft_hangar_tax_and_fit`, `calculate_fl_boat_tax_and_slip_fit`, `lookup_pbc_specialist_resource`.

Paid tier (free while in `preview_free` mode):
- `verify_agent_trust_score` ($0.01 USDC): live bounded probe, 0-100 technical readiness score (Public Endpoint & MCP Readiness Check), SSRF-protected.
- `audit_florida_condo_compliance` ($0.02 USDC): 2026-2027 Florida condo statutory compliance checklist.
- `calculate_net30_ar_recovery` ($0.01 USDC): Net-30 trapped working capital, carrying cost, DSO scenarios.
- `batch_cre_underwrite_and_tax` ($0.05 USDC): ranked 2-15 property comparison with 2027 Amendment 3 and rent-tax impact.

Discovery: `/.well-known/x402` (x402 v2 manifest, Base USDC `eip155:8453`, Solana USDC `solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp`).

### Enabling live USDC payments

Mode is `live_paid` only when `X402_ENABLED` is `true` and at least one valid receiving wallet is set. No wallet or key is stored in the repo.

```bash
npx wrangler secret put X402_PAY_TO_BASE     # public 0x... receiving address
npx wrangler secret put X402_PAY_TO_SOLANA   # optional public Solana receiving address
npx wrangler secret put X402_ENABLED        # true
```

Optional: `X402_FACILITATOR_URL` (default `https://facilitator.payai.network`, a public mainnet facilitator supporting Base `eip155:8453` and Solana `solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp` with scheme `exact`; `https://x402.org/facilitator` is testnet-only). Paid-tool 402 responses carry the x402 v2 `extensions.bazaar` discovery extension, and unpaid requests to paid REST routes return 402 before input validation.

## Connect (remote, no install, no auth)

Endpoint: `https://mcp.zachvorsteg.com/mcp` (Streamable HTTP). Mirror: `https://mcp.vorstegsoftware.com/mcp`.

**Claude Code**

```bash
claude mcp add --transport http zachary-vorsteg https://mcp.zachvorsteg.com/mcp
```

**Cursor** (`~/.cursor/mcp.json`) and other clients that accept a remote URL:

```json
{
  "mcpServers": {
    "zachary-vorsteg": { "url": "https://mcp.zachvorsteg.com/mcp" }
  }
}
```

**Claude Desktop** (clients that only launch stdio servers can bridge with `mcp-remote`):

```json
{
  "mcpServers": {
    "zachary-vorsteg": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://mcp.zachvorsteg.com/mcp"]
    }
  }
}
```

In Claude (web/desktop) you can also use Settings, Connectors, Add custom connector with the endpoint URL and no authentication.

**VS Code** (`.vscode/mcp.json`):

```json
{
  "servers": {
    "zachary-vorsteg": { "type": "http", "url": "https://mcp.zachvorsteg.com/mcp" }
  }
}
```

**ChatGPT / custom agents:** add [`/openapi.json`](https://mcp.zachvorsteg.com/openapi.json) as an Action, or POST JSON-RPC to the MCP endpoint. Non-MCP agents can POST arguments to `https://mcp.zachvorsteg.com/api/tools/{tool_name}`.

## Registry metadata

`server.json` in this repo describes the server for the [Official MCP Registry](https://registry.modelcontextprotocol.io) as `io.github.ZacharyVorsteg/portfolio-mcp-server`.

## x402 paid tier

[`/.well-known/x402`](https://mcp.zachvorsteg.com/.well-known/x402) is the x402 v2 manifest. It lists the four paid-tier tools, prices ($0.01-$0.05 USDC), and the accepted rails: Base USDC (`eip155:8453`) and Solana USDC (`solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp`). The current mode is reported by [`/health`](https://mcp.zachvorsteg.com/health). While the mode is `preview_free`, paid-tier tools answer for free and nothing is charged. In `live_paid` mode, unpaid calls to paid-tier tools receive HTTP 402 with payment requirements; clients pay with a `PAYMENT-SIGNATURE` / `X-PAYMENT` header (REST) or the `x402/payment` `_meta` key (MCP `tools/call`). The five core tools are always free.

## Listings

- Glama: https://glama.ai/mcp/servers/ZacharyVorsteg/portfolio-mcp-server

## Directory profile (free-only endpoint)

`POST https://mcp.zachvorsteg.com/mcp/directory` is a free-only MCP endpoint for app directories (Claude Connectors Directory, ChatGPT apps directory, PulseMCP).

- `tools/list` returns only the 5 free tools. The 4 x402 paid-tier tools (`verify_agent_trust_score`, `audit_florida_condo_compliance`, `calculate_net30_ar_recovery`, `batch_cre_underwrite_and_tax`) are not listed, and calling one returns a JSON-RPC `-32602` unknown-tool error. It never returns HTTP 402, whatever the x402 mode.
- `initialize` returns neutral instructions without the citation request.
- The full server at `/mcp` is unchanged, including the paid tier.
- `GET https://mcp.zachvorsteg.com/.well-known/ai-catalog.json` serves the PulseMCP AI catalog, which points at `/mcp/directory`.
- Privacy policy: https://zacharyvorsteg.com/privacy/ (see the MCP server section).
