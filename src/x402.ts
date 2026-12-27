// x402 v2 payment gating (Base USDC + Solana USDC parallel rails).
// Mode is "preview_free" unless X402_ENABLED === "true" AND at least one valid receiving wallet is configured.
// No wallet address or private key is ever hardcoded; everything comes from Worker vars/secrets.

import { DiscoveryTarget, bazaarExtension } from "./bazaar";

export interface X402Env {
  X402_ENABLED?: string;
  X402_PAY_TO_BASE?: string;
  X402_PAY_TO_SOLANA?: string;
  X402_FACILITATOR_URL?: string;
}

export const BASE_NETWORK = "eip155:8453";
export const BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
export const SOLANA_NETWORK = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
export const SOLANA_USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
/**
 * Public mainnet facilitator (no API key). Verified live 2026-12-27 via GET /supported:
 * lists x402Version 2 + scheme "exact" for BOTH eip155:8453 (Base mainnet) and
 * solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp (Solana mainnet), and advertises the "bazaar" extension.
 * (https://x402.org/facilitator is testnet-only; Coinbase CDP's facilitator requires CDP API keys.)
 */
export const DEFAULT_FACILITATOR = "https://facilitator.payai.network";
/** PayAI Solana mainnet fee payer (sponsor) as advertised by its /supported endpoint. */
export const PAYAI_SOLANA_FEE_PAYER = "CjNFTjvBhbJJd2B5ePPMHRLx1ELZpa8dwQgGL727eKww";

/** Paid tools and standard prices in USD. */
export const PAID_TOOLS: Record<string, { price_usd: number; description: string }> = {
  verify_agent_trust_score: { price_usd: 0.01, description: "Live bounded probe of a public MCP/agent endpoint returning a 0-100 technical readiness score (Public Endpoint & MCP Readiness Check)." },
  audit_florida_condo_compliance: { price_usd: 0.02, description: "Deterministic 2026-2027 Florida condo statutory compliance audit (SIRS, milestone, 25+ unit website, estoppels)." },
  calculate_net30_ar_recovery: { price_usd: 0.01, description: "Deterministic B2B Net-30 AR trapped working capital, carrying cost and DSO-reduction scenarios." },
  batch_cre_underwrite_and_tax: { price_usd: 0.05, description: "Ranked side-by-side underwriting of 2-15 CRE properties with 2027 Amendment 3 and FL rent-tax impact." },
};

export const isPaidTool = (name: string) => Object.prototype.hasOwnProperty.call(PAID_TOOLS, name);

const validBase = (s?: string) => !!s && /^0x[0-9a-fA-F]{40}$/.test(s.trim());
const validSolana = (s?: string) => !!s && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s.trim());

export interface X402Config {
  mode: "preview_free" | "live_paid";
  enabled_flag: boolean;
  pay_to_base: string | null;
  pay_to_solana: string | null;
  facilitator_url: string;
  notes: string[];
}

export function x402Config(env: X402Env | undefined): X402Config {
  const e = env ?? {};
  const enabled = (e.X402_ENABLED ?? "").trim().toLowerCase() === "true";
  const base = validBase(e.X402_PAY_TO_BASE) ? e.X402_PAY_TO_BASE!.trim() : null;
  const sol = validSolana(e.X402_PAY_TO_SOLANA) ? e.X402_PAY_TO_SOLANA!.trim() : null;
  const notes: string[] = [];
  if (e.X402_PAY_TO_BASE && !base) notes.push("X402_PAY_TO_BASE is set but is not a valid 0x EVM address; Base rail disabled.");
  if (e.X402_PAY_TO_SOLANA && !sol) notes.push("X402_PAY_TO_SOLANA is set but is not a valid Solana address; Solana rail disabled.");
  if (enabled && !base && !sol) notes.push("X402_ENABLED is true but no valid receiving wallet is configured; staying in preview_free.");
  let facilitator = DEFAULT_FACILITATOR;
  if (e.X402_FACILITATOR_URL) {
    try {
      const f = new URL(e.X402_FACILITATOR_URL);
      if (f.protocol === "https:") facilitator = f.toString().replace(/\/+$/, "");
    } catch {
      /* keep default */
    }
  }
  return { mode: enabled && (base || sol) ? "live_paid" : "preview_free", enabled_flag: enabled, pay_to_base: base, pay_to_solana: sol, facilitator_url: facilitator, notes };
}

export const atomicUsdc = (usd: number) => String(Math.round(usd * 1_000_000));

export interface PaymentRequirement {
  scheme: "exact";
  network: string;
  amount: string;
  asset: string;
  payTo: string;
  maxTimeoutSeconds: number;
  extra: Record<string, unknown>;
}

export function requirementsFor(tool: string, cfg: X402Config): PaymentRequirement[] {
  const price = PAID_TOOLS[tool].price_usd;
  const out: PaymentRequirement[] = [];
  if (cfg.pay_to_base) out.push({ scheme: "exact", network: BASE_NETWORK, amount: atomicUsdc(price), asset: BASE_USDC, payTo: cfg.pay_to_base, maxTimeoutSeconds: 300, extra: { name: "USD Coin", version: "2", rail: "base-usdc", price_usd: price } });
  if (cfg.pay_to_solana) {
    // SVM exact scheme: clients need extra.feePayer (the sponsor that co-signs and pays fees) to build the transaction.
    const extra: Record<string, unknown> = { name: "USDC", rail: "solana-usdc", price_usd: price };
    if (cfg.facilitator_url === DEFAULT_FACILITATOR) {
      extra.feePayer = PAYAI_SOLANA_FEE_PAYER;
      extra.transactionVersions = [0, 1];
    }
    out.push({ scheme: "exact", network: SOLANA_NETWORK, amount: atomicUsdc(price), asset: SOLANA_USDC, payTo: cfg.pay_to_solana, maxTimeoutSeconds: 300, extra });
  }
  return out;
}

export function previewMeta(tool: string) {
  return {
    mode: "preview_free" as const,
    standard_price_usd: PAID_TOOLS[tool].price_usd,
    supported_rails: ["base-usdc", "solana-usdc"],
    networks: [BASE_NETWORK, SOLANA_NETWORK],
    payment_manifest: "https://mcp.zachvorsteg.com/.well-known/x402",
    note: "Free preview: this paid-tier tool is currently free to call. Standard price applies once live USDC payments are enabled.",
  };
}

export function b64encode(s: string): string {
  const bytes = new TextEncoder().encode(s);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}
export function b64decode(s: string): string {
  const norm = s.trim().replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(norm + "=".repeat((4 - (norm.length % 4)) % 4));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

export function paymentRequired(tool: string, resourceUrl: string, cfg: X402Config, error: string, target: DiscoveryTarget = { kind: "rest", method: "POST" }) {
  return {
    x402Version: 2,
    error,
    resource: { url: resourceUrl, description: PAID_TOOLS[tool].description, mimeType: "application/json", serviceName: "Zachary Vorsteg Portfolio MCP" },
    accepts: requirementsFor(tool, cfg),
    extensions: {
      bazaar: bazaarExtension(tool, target),
      tool: { name: tool, price_usd: PAID_TOOLS[tool].price_usd },
      manifest: "https://mcp.zachvorsteg.com/.well-known/x402",
    },
  };
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

export function decodePayment(raw: string): Obj | null {
  try {
    const j = JSON.parse(raw.trim().startsWith("{") ? raw : b64decode(raw));
    return isObj(j) ? j : null;
  } catch {
    return null;
  }
}

/** Find which requirement the payload claims to satisfy. */
export function matchRequirement(payload: Obj, reqs: PaymentRequirement[]): PaymentRequirement | null {
  const accepted = isObj(payload.accepted) ? payload.accepted : payload; // v2 uses "accepted"; v1 carries network/scheme at top level
  const network = typeof accepted.network === "string" ? accepted.network : typeof payload.network === "string" ? payload.network : "";
  const scheme = typeof accepted.scheme === "string" ? accepted.scheme : typeof payload.scheme === "string" ? payload.scheme : "exact";
  const alias: Record<string, string> = { base: BASE_NETWORK, solana: SOLANA_NETWORK };
  const net = alias[network] ?? network;
  return reqs.find((r) => r.network === net && r.scheme === scheme) ?? null;
}

async function facilitatorCall(cfg: X402Config, path: "/verify" | "/settle", payload: Obj, req: PaymentRequirement): Promise<Obj> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 8000);
  try {
    const res = await fetch(cfg.facilitator_url + path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ x402Version: typeof payload.x402Version === "number" ? payload.x402Version : 2, paymentPayload: payload, paymentRequirements: req }),
      signal: ctl.signal,
    });
    const j = (await res.json().catch(() => ({}))) as Obj;
    return { http_status: res.status, ...j };
  } finally {
    clearTimeout(t);
  }
}

export type GateResult =
  | { kind: "allow"; settlement: Obj | null; requirement: PaymentRequirement }
  | { kind: "deny"; status: 402 | 503; error: string };

/** Verify then settle a payment for a paid tool. Only called in live_paid mode. */
export async function gatePayment(tool: string, rawPayment: string | null, cfg: X402Config): Promise<GateResult> {
  if (!rawPayment) return { kind: "deny", status: 402, error: "PAYMENT-SIGNATURE header is required" };
  const payload = decodePayment(rawPayment);
  if (!payload) return { kind: "deny", status: 402, error: "Payment payload is not valid base64 JSON" };
  const reqs = requirementsFor(tool, cfg);
  const req = matchRequirement(payload, reqs);
  if (!req) return { kind: "deny", status: 402, error: "Payment network/scheme is not accepted for this tool" };
  const accepted = isObj(payload.accepted) ? payload.accepted : null;
  if (accepted) {
    if (typeof accepted.payTo === "string" && accepted.payTo !== req.payTo && accepted.payTo.toLowerCase() !== req.payTo.toLowerCase()) return { kind: "deny", status: 402, error: "Payment payTo does not match" };
    const amt = accepted.amount ?? accepted.maxAmountRequired;
    if (typeof amt === "string" && /^\d+$/.test(amt) && BigInt(amt) < BigInt(req.amount)) return { kind: "deny", status: 402, error: "Payment amount is below the required price" };
  }
  let v: Obj;
  try {
    v = await facilitatorCall(cfg, "/verify", payload, req);
  } catch {
    return { kind: "deny", status: 503, error: "Payment facilitator unavailable; try again shortly" };
  }
  if (v.isValid !== true) return { kind: "deny", status: 402, error: "Payment verification failed" + (typeof v.invalidReason === "string" ? ": " + v.invalidReason : "") };
  let s: Obj;
  try {
    s = await facilitatorCall(cfg, "/settle", payload, req);
  } catch {
    return { kind: "deny", status: 503, error: "Payment settlement unavailable; try again shortly" };
  }
  if (s.success !== true) return { kind: "deny", status: 402, error: "Payment settlement failed" + (typeof s.errorReason === "string" ? ": " + s.errorReason : "") };
  const { http_status: _h, ...settlement } = s;
  return { kind: "allow", settlement, requirement: req };
}

export function manifest(cfg: X402Config) {
  const rails = [
    { rail: "base-usdc", network: BASE_NETWORK, asset: BASE_USDC, asset_symbol: "USDC", decimals: 6, pay_to: cfg.pay_to_base, configured: !!cfg.pay_to_base },
    { rail: "solana-usdc", network: SOLANA_NETWORK, asset: SOLANA_USDC, asset_symbol: "USDC", decimals: 6, pay_to: cfg.pay_to_solana, configured: !!cfg.pay_to_solana },
  ];
  return {
    x402Version: 2,
    mode: cfg.mode,
    service: "Zachary Vorsteg Portfolio MCP",
    facilitator: cfg.facilitator_url,
    rails,
    supported_networks: [BASE_NETWORK, SOLANA_NETWORK],
    free_tools_note: "All other tools are free and zero-auth: calculate_cre_underwrite, calculate_fl_amendment3_cap, calculate_aircraft_hangar_tax_and_fit, calculate_fl_boat_tax_and_slip_fit, lookup_pbc_specialist_resource.",
    resources: Object.entries(PAID_TOOLS).map(([name, p]) => ({
      tool: name,
      description: p.description,
      price_usd: p.price_usd,
      price_usdc_atomic: atomicUsdc(p.price_usd),
      currently_charged: cfg.mode === "live_paid",
      mcp: { endpoint: "https://mcp.zachvorsteg.com/mcp", method: "tools/call", payment_meta_key: "x402/payment" },
      rest: { url: "https://mcp.zachvorsteg.com/api/tools/" + name, methods: ["GET", "POST"], payment_headers: ["PAYMENT-SIGNATURE", "X-PAYMENT"] },
      accepts: cfg.mode === "live_paid" ? requirementsFor(name, cfg) : rails.map((r) => ({ scheme: "exact", network: r.network, amount: atomicUsdc(p.price_usd), asset: r.asset, payTo: r.pay_to, maxTimeoutSeconds: 300 })),
    })),
    payment_flow: {
      request: "Send the signed payment as base64 JSON in the PAYMENT-SIGNATURE header (or legacy X-PAYMENT), or in MCP params._meta['x402/payment'].",
      response_402: "HTTP 402 with base64 PaymentRequired in the PAYMENT-REQUIRED header and the same JSON body.",
      settlement: "Successful paid responses include the PAYMENT-RESPONSE header (base64 SettlementResponse).",
    },
    notes: cfg.notes,
    author: { name: "Zachary Vorsteg", url: "https://zacharyvorsteg.com" },
  };
}
