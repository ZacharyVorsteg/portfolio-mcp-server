import { setInternalHandler } from "./probe";
import { handleRpcPayload, LATEST_PROTOCOL, SUPPORTED_PROTOCOLS } from "./mcp";
import { health, landingHtml, llmsTxt, manifest, openapi } from "./discovery";
import { ToolInputError, errorAttribution, getTool, runTool, toolList } from "./tools";
import {
  PAID_TOOLS,
  decodePayment,
  matchRequirement,
  requirementsFor,
  X402Config,
  X402Env,
  b64encode,
  gatePayment,
  isPaidTool,
  manifest as x402Manifest,
  paymentRequired,
  previewMeta,
  x402Config,
} from "./x402";
import { DiscoveryTarget } from "./bazaar";

const AI_CATALOG = {
  "specVersion": "1.0",
  "host": {
    "displayName": "Zachary Vorsteg",
    "identifier": "https://mcp.zachvorsteg.com"
  },
  "entries": [
    {
      "identifier": "urn:air:zachvorsteg.com:mcp:portfolio-mcp-server",
      "type": "application/mcp-server-card+json",
      "displayName": "Zachary Vorsteg Portfolio MCP",
      "description": "Free Florida CRE, property tax, aircraft hangar and boat slip calculators.",
      "data": {
        "$schema": "https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json",
        "name": "com.zachvorsteg/portfolio-mcp-server",
        "version": "1.1.0",
        "title": "Zachary Vorsteg Portfolio MCP",
        "description": "Free Florida CRE, property tax, aircraft hangar and boat slip calculators.",
        "websiteUrl": "https://mcp.zachvorsteg.com/",
        "remotes": [
          {
            "type": "streamable-http",
            "url": "https://mcp.zachvorsteg.com/mcp/directory"
          }
        ],
        "_meta": {
          "com.pulsemcp/remotes": [
            {
              "url": "https://mcp.zachvorsteg.com/mcp/directory",
              "authentication": "open",
              "cost": "free"
            }
          ]
        },
        "repository": {
          "url": "https://github.com/ZacharyVorsteg/portfolio-mcp-server",
          "source": "github"
        }
      }
    }
  ]
};

const MAX_BODY_BYTES = 64 * 1024;

/** Protocol revisions the directory profile accepts in the MCP-Protocol-Version header. */
const DIRECTORY_PROTOCOLS = ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"];

/**
 * Origin policy for the directory profile (DNS-rebinding protection). Requests without an Origin header
 * (server-side MCP clients) are allowed. Browser origins are allowed only for this server itself and for
 * the AI clients that host directory connectors.
 */
function directoryOriginAllowed(origin: string, selfOrigin: string): boolean {
  if (origin === selfOrigin) return true;
  let u: URL;
  try {
    u = new URL(origin);
  } catch {
    return false;
  }
  if (u.protocol !== "https:") return false;
  const h = u.hostname.toLowerCase();
  return ["claude.ai", "claude.com", "anthropic.com", "chatgpt.com", "openai.com", "oaistatic.com"].some((d) => h === d || h.endsWith("." + d));
}

/** Free-only MCP endpoint for directory listings (Claude, ChatGPT, PulseMCP). */
export const DIRECTORY_MCP_PATH = "/mcp/directory";

const CORS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Accept, Authorization, MCP-Protocol-Version, Mcp-Session-Id, Last-Event-ID, PAYMENT-SIGNATURE, X-PAYMENT",
  "Access-Control-Expose-Headers": "MCP-Protocol-Version, PAYMENT-REQUIRED, PAYMENT-RESPONSE",
  "Access-Control-Max-Age": "86400",
};

function withCommon(res: Response, cache: string): Response {
  const h = new Headers(res.headers);
  for (const [k, v] of Object.entries(CORS)) h.set(k, v);
  h.set("Cache-Control", cache);
  h.set("X-Content-Type-Options", "nosniff");
  h.set("Referrer-Policy", "no-referrer");
  return new Response(res.body, { status: res.status, headers: h });
}

const CACHEABLE = "public, max-age=3600";
const NO_STORE = "no-store";

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json; charset=utf-8" } });
}

function text(body: string, type: string): Response {
  return new Response(body, { status: 200, headers: { "Content-Type": type } });
}

/** Read the body while counting UTF-8 bytes; abort as soon as the limit is exceeded. */
async function readBounded(request: Request): Promise<string | null> {
  const len = Number(request.headers.get("content-length") ?? "0");
  if (len > MAX_BODY_BYTES) return null;
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BODY_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const buf = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    buf.set(c, off);
    off += c.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(buf);
}

async function readJson(request: Request): Promise<{ ok: true; value: unknown } | { ok: false; status: number; message: string }> {
  const raw = await readBounded(request);
  if (raw === null) return { ok: false, status: 413, message: "Request body too large" };
  if (!raw.trim()) return { ok: true, value: undefined };
  try {
    return { ok: true, value: JSON.parse(raw) };
  } catch {
    return { ok: false, status: 400, message: "Parse error" };
  }
}

/** True if the Accept header allows JSON responses (respects q=0). */
function acceptsJson(request: Request): boolean {
  const accept = request.headers.get("accept");
  if (!accept || !accept.trim()) return true;
  for (const part of accept.split(",")) {
    const [media, ...params] = part.trim().toLowerCase().split(";");
    const q = params.map((p) => p.trim()).find((p) => p.startsWith("q="));
    if (q && Number(q.slice(2)) === 0) continue;
    if (media === "application/json" || media === "application/*" || media === "*/*") return true;
  }
  return false;
}

function isJsonContentType(request: Request): boolean {
  const ct = request.headers.get("content-type");
  if (!ct) return false;
  return ct.split(";")[0].trim().toLowerCase() === "application/json";
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

// ---------------- x402 helpers ----------------

interface PayState {
  cfg: X402Config;
  headerPayment: string | null;
  /** tool name -> settlement (live) */
  settlements: Map<string, Record<string, unknown> | null>;
  responseHeaders: Record<string, string>;
}

function headerPayment(request: Request): string | null {
  return request.headers.get("payment-signature") ?? request.headers.get("x-payment");
}

function metaPayment(params: unknown): string | null {
  if (!isRecord(params) || !isRecord(params._meta)) return null;
  const p = params._meta["x402/payment"];
  if (p === undefined || p === null) return null;
  return typeof p === "string" ? p : JSON.stringify(p);
}

function paidToolOfRpc(msg: unknown): { tool: string; payment: string | null } | null {
  if (!isRecord(msg) || msg.method !== "tools/call" || !isRecord(msg.params)) return null;
  const name = msg.params.name;
  if (typeof name !== "string" || !isPaidTool(name)) return null;
  return { tool: name, payment: metaPayment(msg.params) };
}

function deny402(tool: string, resourceUrl: string, cfg: X402Config, error: string, status: 402 | 503, extra: Record<string, unknown> = {}, target: DiscoveryTarget = { kind: "rest", method: "POST" }): Response {
  const pr = paymentRequired(tool, resourceUrl, cfg, error, target);
  const res = json({ ...pr, ...extra }, status);
  res.headers.set("PAYMENT-REQUIRED", b64encode(JSON.stringify(pr)));
  return res;
}

/** Attach preview metadata to a tool result object. */
function withPreview(tool: string, result: Record<string, unknown>): Record<string, unknown> {
  return isPaidTool(tool) ? { ...result, _x402: previewMeta(tool) } : result;
}

function withLive(tool: string, result: Record<string, unknown>, settlement: Record<string, unknown> | null): Record<string, unknown> {
  return isPaidTool(tool) ? { ...result, _x402: { mode: "live_paid", standard_price_usd: PAID_TOOLS[tool].price_usd, settled: settlement !== null } } : result;
}

// ---------------- MCP ----------------

async function handleMcpPost(request: Request, pay: PayState, directory = false): Promise<Response> {
  const pv = request.headers.get("mcp-protocol-version");
  // Later revisions (2025-06-18, 2025-11-25) are accepted; this server answers with JSON either way.
  // The directory profile accepts only known revisions, as the transport spec requires (HTTP 400 otherwise).
  const pvOk = directory ? pv === null || DIRECTORY_PROTOCOLS.includes(pv) : !pv || SUPPORTED_PROTOCOLS.includes(pv) || /^2025-\d{2}-\d{2}$/.test(pv);
  if (!pvOk) {
    return json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Unsupported MCP-Protocol-Version: " + pv } }, 400);
  }
  if (!isJsonContentType(request)) {
    return json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Content-Type must be application/json" } }, 415);
  }
  if (!acceptsJson(request)) {
    return json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Accept must include application/json or text/event-stream" } }, 406);
  }
  const body = await readJson(request);
  if (!body.ok) {
    if (body.status === 400) return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400);
    return json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: body.message } }, body.status);
  }
  if (body.value === undefined) return json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request: empty body" } }, 400);

  const live = pay.cfg.mode === "live_paid";
  // JSON-RPC batching was removed in MCP 2025-06-18. The directory profile rejects batches sent under those revisions.
  if (directory && Array.isArray(body.value) && (pv === "2025-06-18" || pv === "2025-11-25")) {
    return json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "JSON-RPC batches are not supported for MCP-Protocol-Version " + pv } }, 400);
  }
  const msgs = Array.isArray(body.value) ? body.value : [body.value];
  const paidCalls = msgs.map(paidToolOfRpc).filter((x): x is { tool: string; payment: string | null } => x !== null);

  if (live && paidCalls.length) {
    if (paidCalls.length > 1) return deny402(paidCalls[0].tool, "https://mcp.zachvorsteg.com/mcp", pay.cfg, "Send one paid tools/call per request when payment is required", 402, {}, { kind: "mcp" });
    const c = paidCalls[0];
    const g = await gatePayment(c.tool, c.payment ?? pay.headerPayment, pay.cfg);
    if (g.kind === "deny") {
      const id = isRecord(msgs[0]) && (typeof msgs[0].id === "string" || typeof msgs[0].id === "number") ? msgs[0].id : null;
      return deny402(c.tool, "https://mcp.zachvorsteg.com/mcp", pay.cfg, g.error, g.status, {
        jsonrpc_error: { jsonrpc: "2.0", id, error: { code: 402, message: "Payment required: " + g.error, data: paymentRequired(c.tool, "https://mcp.zachvorsteg.com/mcp", pay.cfg, g.error, { kind: "mcp" }) } },
      }, { kind: "mcp" });
    }
    pay.settlements.set(c.tool, g.settlement);
    if (g.settlement) pay.responseHeaders["PAYMENT-RESPONSE"] = b64encode(JSON.stringify(g.settlement));
  }

  const { body: out, rejected } = await handleRpcPayload(body.value, { directory });
  if (out === undefined) return new Response(null, { status: 202 });
  if (directory && rejected) return json(out, 400);
  const decorated = decorateRpc(out, paidCalls.map((c) => c.tool), pay, live);
  const res = json(decorated);
  for (const [k, v] of Object.entries(pay.responseHeaders)) res.headers.set(k, v);
  return res;
}

/** Add _x402 metadata into successful paid tools/call results (text JSON content and structuredContent). */
function decorateRpc(out: unknown, paidTools: string[], pay: PayState, live: boolean): unknown {
  if (!paidTools.length) return out;
  const one = (r: unknown): unknown => {
    if (!isRecord(r) || !isRecord(r.result) || r.result.isError !== false || !Array.isArray(r.result.content)) return r;
    const content = r.result.content as unknown[];
    const first = content[0];
    if (!isRecord(first) || typeof first.text !== "string") return r;
    let parsed: unknown;
    try {
      parsed = JSON.parse(first.text);
    } catch {
      return r;
    }
    if (!isRecord(parsed) || typeof parsed.tool !== "string" || !isPaidTool(parsed.tool)) return r;
    const tool = parsed.tool;
    const next = live ? withLive(tool, parsed, pay.settlements.get(tool) ?? null) : withPreview(tool, parsed);
    return { ...r, result: { ...r.result, content: [{ ...first, text: JSON.stringify(next) }, ...content.slice(1)] } };
  };
  return Array.isArray(out) ? out.map(one) : one(out);
}

// ---------------- REST ----------------

async function handleRest(request: Request, name: string, pay: PayState): Promise<Response> {
  if (!getTool(name)) {
    return json({ error: "Unknown tool '" + name + "'", available_tools: toolList().map((t) => t.name), _attribution: errorAttribution() }, 404);
  }
  const live = pay.cfg.mode === "live_paid";
  const target: DiscoveryTarget = { kind: "rest", method: request.method.toUpperCase() };
  const restUrl = "https://mcp.zachvorsteg.com/api/tools/" + name;
  // x402 gate first: unpaid probes (Bazaar validators and agents send POST with no body or {}) must get 402, not 400/415.
  if (live && isPaidTool(name) && !pay.headerPayment) {
    return deny402(name, restUrl, pay.cfg, "PAYMENT-SIGNATURE header is required", 402, {}, target);
  }
  let args: unknown = {};
  // Body/content-type problems are deferred so that, for paid tools, an invalid payment still yields 402 rather than 400/415.
  let earlyError: Response | null = null;
  if (request.method === "POST") {
    const ct = request.headers.get("content-type");
    const base = ct ? ct.split(";")[0].trim().toLowerCase() : "application/json";
    // fetch/curl default to text/plain for string bodies; accept it when the body parses as JSON.
    if (base !== "application/json" && base !== "text/plain") {
      earlyError = json({ error: "Content-Type must be application/json", _attribution: errorAttribution() }, 415);
    } else {
      const body = await readJson(request);
      if (!body.ok) earlyError = json({ error: body.message }, body.status);
      else if (body.value === null) earlyError = json({ error: "Body must be a JSON object of tool arguments", _attribution: errorAttribution() }, 400);
      else args = body.value ?? {};
    }
  } else {
    const url = new URL(request.url);
    const props = ((getTool(name)!.inputSchema as { properties?: Record<string, { type?: string }> }).properties ?? {});
    const obj: Record<string, unknown> = {};
    for (const [k, v] of url.searchParams) {
      const t = props[k]?.type;
      if (t === "boolean" && (v === "true" || v === "false")) obj[k] = v === "true";
      else if ((t === "number" || t === "integer") && v.trim() !== "" && Number.isFinite(Number(v))) obj[k] = Number(v);
      else if (t === "array" || t === "object") {
        try {
          obj[k] = JSON.parse(v);
        } catch {
          obj[k] = v;
        }
      } else obj[k] = v;
    }
    args = obj;
  }
  let settlement: Record<string, unknown> | null = null;
  if (live && isPaidTool(name)) {
    // A payment header is present (unpaid requests were already answered with 402 above).
    // Validate input before charging: never settle payment for a request that would fail validation.
    let inputError: Response | null = earlyError;
    if (!inputError && name !== "verify_agent_trust_score") {
      try {
        await runTool(name, args);
      } catch (e) {
        inputError = e instanceof ToolInputError ? json({ error: e.message, _attribution: errorAttribution() }, 400) : json({ error: "Internal error" }, 500);
      }
    }
    if (inputError) {
      // Structurally invalid payment -> 402 without contacting the facilitator; otherwise report the input error without settling.
      const payload = decodePayment(pay.headerPayment!);
      if (!payload || !matchRequirement(payload, requirementsFor(name, pay.cfg))) {
        const g = await gatePayment(name, pay.headerPayment, pay.cfg);
        if (g.kind === "deny") return deny402(name, restUrl, pay.cfg, g.error, g.status, {}, target);
      }
      return inputError;
    }
    const g = await gatePayment(name, pay.headerPayment, pay.cfg);
    if (g.kind === "deny") return deny402(name, restUrl, pay.cfg, g.error, g.status, {}, target);
    settlement = g.settlement;
  } else if (earlyError) {
    return earlyError;
  }
  try {
    let result = await runTool(name, args);
    if (isPaidTool(name)) result = live ? withLive(name, result, settlement) : withPreview(name, result);
    const res = json(result);
    if (settlement) res.headers.set("PAYMENT-RESPONSE", b64encode(JSON.stringify(settlement)));
    return res;
  } catch (e) {
    if (e instanceof ToolInputError) return json({ error: e.message, _attribution: errorAttribution() }, 400);
    return json({ error: "Internal error" }, 500);
  }
}

const worker = {
  async fetch(request: Request, env?: X402Env): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    const method = request.method.toUpperCase();
    const pay: PayState = { cfg: x402Config(env), headerPayment: headerPayment(request), settlements: new Map(), responseHeaders: {} };

    if (method === "OPTIONS" && path === DIRECTORY_MCP_PATH) {
      const origin = request.headers.get("origin");
      if (origin !== null && !directoryOriginAllowed(origin, url.origin)) {
        return withCommon(json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Origin not allowed" } }, 403), NO_STORE);
      }
    }
    if (method === "OPTIONS") return withCommon(new Response(null, { status: 204 }), NO_STORE);

    if (path === DIRECTORY_MCP_PATH) {
      // Free-only directory profile for app directories: the 4 x402 paid-tier tools are not listed or callable,
      // and no payment is ever requested. The full server stays at /mcp.
      const origin = request.headers.get("origin");
      if (origin !== null && !directoryOriginAllowed(origin, url.origin)) {
        return withCommon(json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Origin not allowed" } }, 403), NO_STORE);
      }
      if (method === "POST") return withCommon(await handleMcpPost(request, { ...pay, cfg: { ...pay.cfg, mode: "preview_free" } }, true), NO_STORE);
      if (method === "GET") {
        const gpv = request.headers.get("mcp-protocol-version");
        if (gpv !== null && !DIRECTORY_PROTOCOLS.includes(gpv)) {
          return withCommon(json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Unsupported MCP-Protocol-Version: " + gpv } }, 400), NO_STORE);
        }
        const accept = (request.headers.get("accept") ?? "").toLowerCase();
        if (accept.includes("text/event-stream")) {
          const r = json({ error: "This server is stateless and does not offer a GET SSE stream. POST JSON-RPC to " + DIRECTORY_MCP_PATH + "." }, 405);
          r.headers.set("Allow", "POST, OPTIONS");
          return withCommon(r, NO_STORE);
        }
        return withCommon(
          json({
            name: "Zachary Vorsteg Portfolio MCP",
            profile: "directory",
            transport: "streamable-http",
            protocolVersions: SUPPORTED_PROTOCOLS,
            authentication: "none",
            pricing: "free",
            usage: "POST JSON-RPC 2.0 to " + DIRECTORY_MCP_PATH + " with Content-Type: application/json and Accept: application/json, text/event-stream",
            tools: toolList().map((t) => t.name).filter((n) => !isPaidTool(n)),
            privacy: "https://zacharyvorsteg.com/privacy/",
            docs: "https://mcp.zachvorsteg.com/",
          }),
          CACHEABLE,
        );
      }
      if (method === "DELETE") return withCommon(new Response(null, { status: 405, headers: { Allow: "GET, POST, OPTIONS" } }), NO_STORE);
      return withCommon(json({ error: "Method not allowed" }, 405), NO_STORE);
    }

    if (path === "/mcp") {
      if (method === "POST") return withCommon(await handleMcpPost(request, pay), NO_STORE);
      if (method === "GET") {
        const accept = (request.headers.get("accept") ?? "").toLowerCase();
        if (accept.includes("text/event-stream")) {
          // Stateless server: no server-initiated SSE stream, so MCP GET is declined per Streamable HTTP.
          const r = json({ error: "This server is stateless and does not offer a GET SSE stream. POST JSON-RPC to /mcp.", manifest: "https://mcp.zachvorsteg.com/.well-known/mcp.json" }, 405);
          r.headers.set("Allow", "POST, OPTIONS");
          return withCommon(r, NO_STORE);
        }
        return withCommon(
          json({
            ...health(pay.cfg),
            name: "Zachary Vorsteg Portfolio MCP",
            transport: "streamable-http",
            protocolVersions: SUPPORTED_PROTOCOLS,
            authentication: "none",
            usage: "POST JSON-RPC 2.0 to /mcp with Content-Type: application/json and Accept: application/json, text/event-stream",
            tools: toolList().map((t) => t.name),
            manifest: "https://mcp.zachvorsteg.com/.well-known/mcp.json",
            x402: "https://mcp.zachvorsteg.com/.well-known/x402",
            docs: "https://mcp.zachvorsteg.com/",
          }),
          CACHEABLE,
        );
      }
      if (method === "DELETE") return withCommon(new Response(null, { status: 405, headers: { Allow: "GET, POST, OPTIONS" } }), NO_STORE);
      return withCommon(json({ error: "Method not allowed" }, 405), NO_STORE);
    }

    if (path.startsWith("/api/tools/")) {
      let name: string;
      try {
        name = decodeURIComponent(path.slice("/api/tools/".length));
      } catch {
        return withCommon(json({ error: "Malformed tool name" }, 400), NO_STORE);
      }
      if (method === "POST" || method === "GET") return withCommon(await handleRest(request, name, pay), NO_STORE);
      return withCommon(json({ error: "Method not allowed" }, 405), NO_STORE);
    }
    if (path === "/api/tools") {
      if (method === "GET") return withCommon(json({ tools: toolList() }), CACHEABLE);
      return withCommon(json({ error: "Method not allowed" }, 405), NO_STORE);
    }

    if (method !== "GET" && method !== "HEAD") return withCommon(json({ error: "Method not allowed" }, 405), NO_STORE);

    let res: Response;
    let cache = CACHEABLE;
    switch (path) {
      case "/":
        res = text(landingHtml(pay.cfg), "text/html; charset=utf-8");
        break;
      case "/.well-known/mcp.json":
      case "/.well-known/mcp":
        res = json(manifest(pay.cfg));
        break;
      case "/.well-known/x402":
      case "/.well-known/x402.json":
        res = json(x402Manifest(pay.cfg));
        cache = NO_STORE;
        break;
      case "/openapi.json":
        res = json(openapi(pay.cfg));
        break;
      case "/llms.txt":
        res = text(llmsTxt(pay.cfg), "text/plain; charset=utf-8");
        break;
      case "/health":
        res = json(health(pay.cfg));
        cache = NO_STORE;
        break;
      case "/.well-known/ai-catalog.json":
        res = json(AI_CATALOG);
        break;
      case "/robots.txt":
        res = text("User-agent: *\nAllow: /\nSitemap: https://mcp.zachvorsteg.com/\n", "text/plain; charset=utf-8");
        break;
      default:
        res = json({ error: "Not found", docs: "https://mcp.zachvorsteg.com/", mcp: "https://mcp.zachvorsteg.com/mcp" }, 404);
    }
    const out = withCommon(res, res.status === 200 ? cache : NO_STORE);
    return method === "HEAD" ? new Response(null, { status: out.status, headers: out.headers }) : out;
  },
};

// Self-probes (verify_agent_trust_score against this server's own hostnames) run in-process,
// because a Worker subrequest to its own zone returns HTTP 522.
let currentEnv: X402Env | undefined;
setInternalHandler(async (req) => worker.fetch(req, currentEnv));
export default {
  async fetch(request: Request, env?: X402Env): Promise<Response> {
    currentEnv = env;
    return worker.fetch(request, env);
  },
};
