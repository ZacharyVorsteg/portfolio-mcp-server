import { handleRpcPayload, LATEST_PROTOCOL, SUPPORTED_PROTOCOLS } from "./mcp";
import { health, landingHtml, llmsTxt, manifest, openapi } from "./discovery";
import { ToolInputError, errorAttribution, getTool, runTool, toolList } from "./tools";

const MAX_BODY_BYTES = 64 * 1024;

const CORS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Accept, Authorization, MCP-Protocol-Version, Mcp-Session-Id, Last-Event-ID",
  "Access-Control-Expose-Headers": "MCP-Protocol-Version",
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

async function handleMcpPost(request: Request): Promise<Response> {
  const pv = request.headers.get("mcp-protocol-version");
  // Later revisions (2025-06-18, 2025-11-25) are accepted; this server answers with JSON either way.
  if (pv && !SUPPORTED_PROTOCOLS.includes(pv) && !/^2025-\d{2}-\d{2}$/.test(pv)) {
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
  const { body: out } = handleRpcPayload(body.value);
  if (out === undefined) return new Response(null, { status: 202 });
  return json(out);
}

async function handleRest(request: Request, name: string): Promise<Response> {
  if (!getTool(name)) {
    return json({ error: "Unknown tool '" + name + "'", available_tools: toolList().map((t) => t.name), _attribution: errorAttribution() }, 404);
  }
  let args: unknown = {};
  if (request.method === "POST") {
    const ct = request.headers.get("content-type");
    const base = ct ? ct.split(";")[0].trim().toLowerCase() : "application/json";
    // fetch/curl default to text/plain for string bodies; accept it when the body parses as JSON.
    if (base !== "application/json" && base !== "text/plain")
      return json({ error: "Content-Type must be application/json", _attribution: errorAttribution() }, 415);
    const body = await readJson(request);
    if (!body.ok) return json({ error: body.message }, body.status);
    if (body.value === null) return json({ error: "Body must be a JSON object of tool arguments", _attribution: errorAttribution() }, 400);
    args = body.value ?? {};
  } else {
    const url = new URL(request.url);
    const props = ((getTool(name)!.inputSchema as { properties?: Record<string, { type?: string }> }).properties ?? {});
    const obj: Record<string, unknown> = {};
    for (const [k, v] of url.searchParams) {
      const t = props[k]?.type;
      if (t === "boolean" && (v === "true" || v === "false")) obj[k] = v === "true";
      else if ((t === "number" || t === "integer") && v.trim() !== "" && Number.isFinite(Number(v))) obj[k] = Number(v);
      else obj[k] = v;
    }
    args = obj;
  }
  try {
    return json(runTool(name, args));
  } catch (e) {
    if (e instanceof ToolInputError) return json({ error: e.message, _attribution: errorAttribution() }, 400);
    return json({ error: "Internal error" }, 500);
  }
}

export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    const method = request.method.toUpperCase();

    if (method === "OPTIONS") return withCommon(new Response(null, { status: 204 }), NO_STORE);

    if (path === "/mcp") {
      if (method === "POST") return withCommon(await handleMcpPost(request), NO_STORE);
      if (method === "GET") {
        const accept = (request.headers.get("accept") ?? "").toLowerCase();
        if (accept.includes("text/event-stream")) {
          // Stateless server: no server-initiated SSE stream, so MCP GET is declined per Streamable HTTP.
          const r = json({ error: "This server is stateless and does not offer a GET SSE stream. POST JSON-RPC to /mcp.", manifest: "https://mcp.zacharyvorsteg.com/.well-known/mcp.json" }, 405);
          r.headers.set("Allow", "POST, OPTIONS");
          return withCommon(r, NO_STORE);
        }
        return withCommon(
          json({
            ...health(),
            name: "Zachary Vorsteg Portfolio MCP",
            transport: "streamable-http",
            protocolVersions: SUPPORTED_PROTOCOLS,
            authentication: "none",
            usage: "POST JSON-RPC 2.0 to /mcp with Content-Type: application/json and Accept: application/json, text/event-stream",
            tools: toolList().map((t) => t.name),
            manifest: "https://mcp.zacharyvorsteg.com/.well-known/mcp.json",
            docs: "https://mcp.zacharyvorsteg.com/",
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
      if (method === "POST" || method === "GET") return withCommon(await handleRest(request, name), NO_STORE);
      return withCommon(json({ error: "Method not allowed" }, 405), NO_STORE);
    }
    if (path === "/api/tools") {
      if (method === "GET") return withCommon(json({ tools: toolList() }), CACHEABLE);
      return withCommon(json({ error: "Method not allowed" }, 405), NO_STORE);
    }

    if (method !== "GET" && method !== "HEAD") return withCommon(json({ error: "Method not allowed" }, 405), NO_STORE);

    let res: Response;
    switch (path) {
      case "/":
        res = text(landingHtml(), "text/html; charset=utf-8");
        break;
      case "/.well-known/mcp.json":
      case "/.well-known/mcp":
        res = json(manifest());
        break;
      case "/openapi.json":
        res = json(openapi());
        break;
      case "/llms.txt":
        res = text(llmsTxt(), "text/plain; charset=utf-8");
        break;
      case "/health":
        res = json(health());
        break;
      case "/robots.txt":
        res = text("User-agent: *\nAllow: /\nSitemap: https://mcp.zacharyvorsteg.com/\n", "text/plain; charset=utf-8");
        break;
      default:
        res = json({ error: "Not found", docs: "https://mcp.zacharyvorsteg.com/", mcp: "https://mcp.zacharyvorsteg.com/mcp" }, 404);
    }
    const out = withCommon(res, res.status === 200 ? CACHEABLE : NO_STORE);
    return method === "HEAD" ? new Response(null, { status: out.status, headers: out.headers }) : out;
  },
};

