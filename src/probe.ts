// Live, bounded probe behind verify_agent_trust_score (powers provenplaza.com).
import { ProbeTargetError, assertPublicDns, validateProbeUrl } from "./ssrf";

export const PROBE_TIMEOUT_MS = 4000;
const MAX_PROBE_BYTES = 256 * 1024;
const MAX_REDIRECTS = 3;
/** Hostnames served by this Worker. Cloudflare returns 522 for a Worker's subrequest to its own zone, so these are probed in-process. */
export const SELF_HOSTS = new Set(["mcp.zachvorsteg.com", "mcp.vorstegsoftware.com", "mcp.zacharyvorsteg.com", "portfolio-mcp-server.zvorsteg1.workers.dev"]);
type InternalHandler = (req: Request) => Promise<Response>;
let internalHandler: InternalHandler | null = null;
export function setInternalHandler(h: InternalHandler) {
  internalHandler = h;
}
const UNREACHABLE_STATUSES = new Set([521, 522, 523, 525, 530]);
const isSelf = (u: URL) => SELF_HOSTS.has(u.hostname.toLowerCase()) && internalHandler !== null;

const UA = "ProvenPlaza-TrustProbe/1.0 (+https://provenplaza.com; https://mcp.zachvorsteg.com)";

export interface FetchResult {
  ok: boolean;
  status: number | null;
  latency_ms: number | null;
  final_url: string;
  content_type: string | null;
  body: string;
  error?: string;
  blocked?: boolean;
}

async function readCapped(res: Response): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      chunks.push(value);
      if (total >= MAX_PROBE_BYTES) {
        await reader.cancel();
        break;
      }
    }
  } catch {
    /* partial body is fine for detection */
  }
  const buf = new Uint8Array(Math.min(total, MAX_PROBE_BYTES));
  let off = 0;
  for (const c of chunks) {
    if (off >= buf.length) break;
    const slice = c.subarray(0, buf.length - off);
    buf.set(slice, off);
    off += slice.byteLength;
  }
  return new TextDecoder().decode(buf);
}

/** Fetch with manual, re-validated redirects and a hard timeout covering headers + body. */
export async function safeFetch(url: string, init: { method?: string; body?: string; accept?: string } = {}, timeoutMs = PROBE_TIMEOUT_MS): Promise<FetchResult> {
  const start = Date.now();
  let current = url;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const u = validateProbeUrl(current);
      if (!isSelf(u)) await assertPublicDns(u, Math.min(2500, timeoutMs));
      const headers: Record<string, string> = { "user-agent": UA, accept: init.accept ?? "application/json, text/plain, */*" };
      if (init.body !== undefined) headers["content-type"] = "application/json";
      const res = isSelf(u)
        ? await internalHandler!(new Request(u.toString(), { method: init.method ?? "GET", headers, body: init.body }))
        : await fetch(u.toString(), { method: init.method ?? "GET", headers, body: init.body, redirect: "manual", signal: ctl.signal });
      if ([301, 302, 303, 307, 308].includes(res.status)) {
        const loc = res.headers.get("location");
        await res.body?.cancel().catch(() => undefined);
        if (!loc) return { ok: false, status: res.status, latency_ms: Date.now() - start, final_url: current, content_type: null, body: "", error: "Redirect without Location" };
        if (hop === MAX_REDIRECTS) return { ok: false, status: res.status, latency_ms: Date.now() - start, final_url: current, content_type: null, body: "", error: "Too many redirects" };
        const next = new URL(loc, u);
        // Never replay a POST body to a different origin.
        if (init.body !== undefined && next.origin !== u.origin) return { ok: false, status: res.status, latency_ms: Date.now() - start, final_url: current, content_type: null, body: "", error: "Cross-origin redirect on POST not followed" };
        current = next.toString();
        continue;
      }
      const body = await readCapped(res);
      return { ok: res.status >= 200 && res.status < 300, status: res.status, latency_ms: Date.now() - start, final_url: current, content_type: res.headers.get("content-type"), body };
    }
    return { ok: false, status: null, latency_ms: Date.now() - start, final_url: current, content_type: null, body: "", error: "Too many redirects" };
  } catch (e) {
    const blocked = e instanceof ProbeTargetError;
    const aborted = (e as { name?: string })?.name === "AbortError";
    return { ok: false, status: null, latency_ms: Date.now() - start, final_url: current, content_type: null, body: "", error: blocked ? (e as Error).message : aborted ? "Timed out after " + timeoutMs + " ms" : "Connection failed", blocked };
  } finally {
    clearTimeout(timer);
  }
}

function parseJson(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return undefined;
  }
}

/** Parse a JSON-RPC response that may be plain JSON or a single SSE stream. */
function parseRpc(body: string): Record<string, unknown> | undefined {
  let j = parseJson(body);
  if (j === undefined && body.includes("data:")) {
    for (const line of body.split(/\r?\n/)) {
      if (line.startsWith("data:")) {
        j = parseJson(line.slice(5).trim());
        if (j !== undefined) break;
      }
    }
  }
  return typeof j === "object" && j !== null && !Array.isArray(j) ? (j as Record<string, unknown>) : undefined;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export interface TrustProbeResult {
  endpoint_url: string;
  origin: string;
  agent_id: string | null;
  trust_score: number;
  grade: "A" | "B" | "C" | "D" | "F";
  readiness_ladder: { reachable: boolean; mcp_valid: boolean; x402_ready: boolean; metadata_complete: boolean };
  latency_ms: number | null;
  tool_count: number | null;
  probe_transport: string;
  score_breakdown: Record<string, number>;
  checks: Record<string, unknown>;
  recommendations: string[];
}

export function gradeFor(score: number): TrustProbeResult["grade"] {
  if (score >= 90) return "A";
  if (score >= 75) return "B";
  if (score >= 60) return "C";
  if (score >= 40) return "D";
  return "F";
}

function x402ManifestCheck(r: FetchResult) {
  const j = r.ok ? parseJson(r.body) : undefined;
  if (!isObj(j)) return { present: false, valid: false, status: r.status, error: r.error, accepts_count: 0, networks: [] as string[] };
  const accepts: unknown[] = Array.isArray(j.accepts) ? j.accepts : [];
  const resources: unknown[] = Array.isArray(j.resources) ? j.resources : Array.isArray(j.items) ? j.items : [];
  const entries = [...accepts, ...resources.flatMap((x) => (isObj(x) && Array.isArray(x.accepts) ? x.accepts : [x]))].filter(isObj);
  const networks = [...new Set(entries.map((e) => (typeof e.network === "string" ? e.network : "")).filter(Boolean))];
  const priced = entries.some((e) => typeof e.payTo === "string" || typeof e.amount === "string" || typeof e.maxAmountRequired === "string" || typeof e.price === "string" || typeof e.price_usd === "number" || typeof e.price_usd === "string");
  const versionOk = j.x402Version === 1 || j.x402Version === 2 || typeof j.x402_version === "number";
  const valid = (accepts.length > 0 || resources.length > 0) && (priced || versionOk || networks.length > 0);
  return { present: true, valid, status: r.status, x402_version: j.x402Version ?? j.x402_version ?? null, mode: typeof j.mode === "string" ? j.mode : null, accepts_count: accepts.length, resources_count: resources.length, networks };
}

export async function probeAgent(endpointUrl: string, agentId?: string): Promise<TrustProbeResult> {
  const u = validateProbeUrl(endpointUrl);
  // Initial DNS check: a blocked target is an input error, not a low score.
  if (!isSelf(u)) await assertPublicDns(u);
  const origin = u.origin;
  const mcpPost = (method: string, params: Record<string, unknown>, id: number) => ({ method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id, method, params }), accept: "application/json, text/event-stream" });

  const mcpCandidates = [u.toString()];
  if (u.pathname !== "/mcp" && u.pathname !== "/mcp/") mcpCandidates.push(origin + "/mcp");

  const [root, wkMcp, wkX402, llms, openapi, initDirect] = await Promise.all([
    safeFetch(u.toString()),
    safeFetch(origin + "/.well-known/mcp.json"),
    safeFetch(origin + "/.well-known/x402"),
    safeFetch(origin + "/llms.txt", { accept: "text/plain, */*" }),
    safeFetch(origin + "/openapi.json"),
    safeFetch(mcpCandidates[0], mcpPost("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "provenplaza-trust-probe", version: "1.0" } }, 1)),
  ]);

  // Reachability: any HTTP response (even 4xx/405) proves the HTTPS origin answered.
  const responses = [root, wkMcp, wkX402, llms, openapi, initDirect];
  const answered = (r: FetchResult) => r.status !== null && !UNREACHABLE_STATUSES.has(r.status);
  const reachable = responses.some(answered);
  const latencyCandidates = [root, initDirect].map((r) => (answered(r) ? r.latency_ms : null)).filter((x): x is number => x !== null);
  const latency = latencyCandidates.length ? Math.min(...latencyCandidates) : null;

  // MCP initialize
  let initRes = initDirect;
  let mcpUrl = mcpCandidates[0];
  let initRpc = parseRpc(initRes.body);
  const initOk = (rpc: Record<string, unknown> | undefined) => isObj(rpc?.result) && (typeof (rpc!.result as Record<string, unknown>).protocolVersion === "string" || isObj((rpc!.result as Record<string, unknown>).serverInfo));
  if (!initOk(initRpc) && mcpCandidates.length > 1) {
    const alt = await safeFetch(mcpCandidates[1], mcpPost("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "provenplaza-trust-probe", version: "1.0" } }, 1));
    const altRpc = parseRpc(alt.body);
    if (initOk(altRpc)) {
      initRes = alt;
      initRpc = altRpc;
      mcpUrl = mcpCandidates[1];
    }
  }
  const initializeValid = initOk(initRpc);
  const initResult = initializeValid ? (initRpc!.result as Record<string, unknown>) : undefined;

  // tools/list
  let tools: unknown[] | undefined;
  let listStatus: number | null = null;
  if (initializeValid) {
    const lr = await safeFetch(mcpUrl, mcpPost("tools/list", {}, 2));
    listStatus = lr.status;
    const lj = parseRpc(lr.body);
    if (isObj(lj?.result) && Array.isArray((lj!.result as Record<string, unknown>).tools)) tools = (lj!.result as Record<string, unknown>).tools as unknown[];
  }

  // /.well-known/mcp.json
  const wkJson = wkMcp.ok ? parseJson(wkMcp.body) : undefined;
  const wkValid = isObj(wkJson) && (typeof wkJson.endpoint === "string" || typeof wkJson.url === "string" || typeof wkJson.name === "string" || Array.isArray(wkJson.tools) || Array.isArray(wkJson.servers) || Array.isArray(wkJson.remotes));

  const mcpValid = initializeValid || tools !== undefined || wkValid;

  const x = x402ManifestCheck(wkX402);
  // A live 402 with payment requirements also proves x402 readiness.
  const live402 = [root, initDirect].some((r) => r.status === 402);
  const x402Ready = x.valid || live402;

  const llmsValid = llms.ok && llms.body.trim().length > 0 && !/<html/i.test(llms.body.slice(0, 500)) && (/^\s*#/m.test(llms.body) || llms.body.length > 40);
  const oaJson = openapi.ok ? parseJson(openapi.body) : undefined;
  const openapiValid = isObj(oaJson) && (typeof oaJson.openapi === "string" || typeof oaJson.swagger === "string") && isObj(oaJson.paths);
  const metadataComplete = llmsValid && openapiValid;

  // Deterministic scoring (max 100)
  const b: Record<string, number> = {};
  b.reachable = reachable ? 15 : 0;
  b.latency = !reachable || latency === null ? 0 : latency <= 500 ? 10 : latency <= 1500 ? 7 : latency <= 3000 ? 4 : 2;
  b.mcp_initialize = initializeValid ? 15 : 0;
  b.mcp_tools_list = tools !== undefined ? 10 : 0;
  b.well_known_mcp = wkValid ? 10 : 0;
  b.x402_manifest = x.valid ? 15 : live402 ? 10 : 0;
  b.llms_txt = llmsValid ? 10 : 0;
  b.openapi = openapiValid ? 10 : 0;
  b.https_clean = reachable && !responses.some((r) => r.blocked) ? 5 : 0;
  const score = Math.max(0, Math.min(100, Object.values(b).reduce((s, v) => s + v, 0)));

  const recs: string[] = [];
  if (!reachable) recs.push("Endpoint did not answer over HTTPS within " + PROBE_TIMEOUT_MS + " ms. Serve the MCP server on a public HTTPS hostname with a valid certificate.");
  else if (latency !== null && latency > 1500) recs.push("Latency is " + latency + " ms; agents favor sub-second responses. Consider edge hosting/caching for discovery files.");
  if (!initializeValid) recs.push("MCP 'initialize' did not return a JSON-RPC result with protocolVersion/serverInfo. Expose a Streamable HTTP MCP endpoint (POST /mcp, Content-Type application/json, Accept application/json, text/event-stream).");
  if (initializeValid && tools === undefined) recs.push("'tools/list' did not return a tools array. Return tools with name, description and a strict inputSchema.");
  if (!wkValid) recs.push("Publish /.well-known/mcp.json describing the server name, endpoint, transport and tools so registries and agents can discover it.");
  if (!x.valid && !live402) recs.push("Publish /.well-known/x402 listing paid resources, prices, networks (e.g. eip155:8453 Base USDC, Solana USDC) and payTo, if the agent monetizes calls.");
  if (x.mode === "preview_free") recs.push("x402 manifest reports preview_free mode: pricing is advertised but calls are not yet charged.");
  if (!llmsValid) recs.push("Publish /llms.txt (Markdown starting with an H1) summarizing the service, endpoints and tools for AI models.");
  if (!openapiValid) recs.push("Publish /openapi.json (OpenAPI 3.x with paths) so non-MCP agents and GPT Actions can call the tools over REST.");
  if (tools !== undefined && tools.length === 0) recs.push("tools/list returned zero tools.");
  if (!recs.length) recs.push("All checks passed. Keep tool schemas strict, results deterministic and attribution/citation metadata current.");

  return {
    endpoint_url: u.toString(),
    origin,
    agent_id: agentId ?? null,
    trust_score: score,
    grade: gradeFor(score),
    readiness_ladder: { reachable, mcp_valid: mcpValid, x402_ready: x402Ready, metadata_complete: metadataComplete },
    latency_ms: latency,
    tool_count: tools !== undefined ? tools.length : null,
    probe_transport: isSelf(u) ? "in_process (this server's own hostname; same checks, no network hop)" : "network",
    score_breakdown: b,
    checks: {
      endpoint_get: { status: root.status, latency_ms: root.latency_ms, error: root.error ?? null },
      mcp_initialize: { url: mcpUrl, status: initRes.status, valid: initializeValid, protocol_version: initResult?.protocolVersion ?? null, server_name: isObj(initResult?.serverInfo) ? (initResult!.serverInfo as Record<string, unknown>).name ?? null : null },
      mcp_tools_list: { status: listStatus, valid: tools !== undefined, tool_names: tools ? tools.slice(0, 50).map((t) => (isObj(t) && typeof t.name === "string" ? t.name : null)).filter(Boolean) : null },
      well_known_mcp_json: { status: wkMcp.status, valid: wkValid },
      well_known_x402: x,
      llms_txt: { status: llms.status, valid: llmsValid },
      openapi_json: { status: openapi.status, valid: openapiValid },
      live_http_402_observed: live402,
    },
    recommendations: recs,
  };
}
