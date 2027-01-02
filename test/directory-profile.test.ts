import { describe, expect, it } from "vitest";
import worker from "../src/index";

type Env = Record<string, string>;
const LIVE: Env = { X402_ENABLED: "true", X402_PAY_TO_BASE: "0x" + "1".repeat(40), X402_PAY_TO_SOLANA: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" };
const PAID = ["verify_agent_trust_score", "audit_florida_condo_compliance", "calculate_net30_ar_recovery", "batch_cre_underwrite_and_tax"];
const call = (path: string, init?: RequestInit, env?: Env) => worker.fetch(new Request("https://mcp.zachvorsteg.com" + path, init), env);
const rpc = (path: string, body: unknown, env?: Env) =>
  call(path, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify(body) }, env);

describe("directory profile at /mcp/directory exposes only free tools", () => {
  for (const env of [undefined, LIVE]) {
    const label = env ? "live_paid" : "preview_free";
    it(`tools/list returns the 5 free tools and no paid-tier tool (${label})`, async () => {
      const res = await rpc("/mcp/directory", { jsonrpc: "2.0", id: 1, method: "tools/list" }, env);
      expect(res.status).toBe(200);
      const names = ((await res.json()) as any).result.tools.map((t: any) => t.name);
      expect(names).toHaveLength(5);
      for (const p of PAID) expect(names).not.toContain(p);
      expect(JSON.stringify(names)).not.toMatch(/x402/i);
    });

    it(`calling a paid-tier tool is an unknown-tool error, never a 402 (${label})`, async () => {
      for (const p of PAID) {
        const res = await rpc("/mcp/directory", { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: p, arguments: {} } }, env);
        expect(res.status).toBe(200);
        const j = (await res.json()) as any;
        expect(j.error?.code).toBe(-32602);
        expect(j.error?.message).toMatch(/^Unknown tool/);
      }
    });
  }

  it("a paid tool inside a batch is also hidden", async () => {
    const res = await rpc("/mcp/directory", [
      { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "calculate_net30_ar_recovery", arguments: {} } },
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
    ], LIVE);
    expect(res.status).toBe(200);
    const j = (await res.json()) as any[];
    expect(j[0].error?.code).toBe(-32602);
    expect(j[1].result.tools).toHaveLength(5);
  });

  it("free tools still work and initialize uses neutral instructions", async () => {
    const init = (await (await rpc("/mcp/directory", { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "t", version: "1" } } })).json()) as any;
    expect(init.result.instructions).not.toMatch(/please cite|_attribution/);
    const res = await rpc("/mcp/directory", { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "calculate_fl_amendment3_cap", arguments: { starting_value: 1000000 } } });
    const j = (await res.json()) as any;
    expect(j.result?.isError).toBe(false);
  });

  it("GET /mcp/directory describes the free profile", async () => {
    const j = (await (await call("/mcp/directory")).json()) as any;
    expect(j.profile).toBe("directory");
    expect(j.pricing).toBe("free");
    expect(j.tools).toHaveLength(5);
  });

  it("the full /mcp endpoint still lists all 9 tools", async () => {
    const j = (await (await rpc("/mcp", { jsonrpc: "2.0", id: 1, method: "tools/list" })).json()) as any;
    expect(j.result.tools).toHaveLength(9);
  });

  it("serves the PulseMCP AI catalog pointing at the free directory endpoint", async () => {
    const res = await call("/.well-known/ai-catalog.json");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/application\/json/);
    const j = (await res.json()) as any;
    expect(j.entries[0].data.remotes[0].url).toBe("https://mcp.zachvorsteg.com/mcp/directory");
    expect(j.entries[0].data._meta["com.pulsemcp/remotes"][0].cost).toBe("free");
  });
});

describe("directory profile hardening (Codex round 1)", () => {
  it("unknown tool names do not reveal paid-tier tool names", async () => {
    const j = (await (await rpc("/mcp/directory", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "typo", arguments: {} } }, LIVE)).json()) as any;
    expect(j.error?.code).toBe(-32602);
    for (const p of PAID) expect(j.error.message).not.toContain(p);
  });

  it("rejects unknown MCP-Protocol-Version values with HTTP 400, accepts known revisions", async () => {
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    const bad = await call("/mcp/directory", { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-99-99" }, body });
    expect(bad.status).toBe(400);
    for (const v of ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"]) {
      const ok = await call("/mcp/directory", { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": v }, body });
      expect(ok.status, v).toBe(200);
    }
  });

  it("rejects disallowed browser Origins, allows no Origin and AI client origins", async () => {
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    const h = { "content-type": "application/json", accept: "application/json, text/event-stream" };
    expect((await call("/mcp/directory", { method: "POST", headers: { ...h, origin: "https://evil.example" }, body })).status).toBe(403);
    expect((await call("/mcp/directory", { method: "POST", headers: { ...h, origin: "null" }, body })).status).toBe(403);
    expect((await call("/mcp/directory", { method: "POST", headers: h, body })).status).toBe(200);
    expect((await call("/mcp/directory", { method: "POST", headers: { ...h, origin: "https://claude.ai" }, body })).status).toBe(200);
    expect((await call("/mcp/directory", { method: "POST", headers: { ...h, origin: "https://chatgpt.com" }, body })).status).toBe(200);
  });

  it("returns HTTP 400 for an oversized notification-only batch", async () => {
    const batch = Array.from({ length: 21 }, () => ({ jsonrpc: "2.0", method: "notifications/initialized" }));
    const res = await rpc("/mcp/directory", batch);
    expect(res.status).toBe(400);
  });

  it("catalog descriptions do not advertise tools missing from the directory endpoint", async () => {
    const j = (await (await call("/.well-known/ai-catalog.json")).json()) as any;
    const d = j.entries[0].description + " " + j.entries[0].data.description;
    expect(d).not.toMatch(/condo|Net-30|paid/i);
    expect(j.entries[0].data.description.length).toBeLessThanOrEqual(100);
  });
});

describe("directory profile hardening (Codex round 2)", () => {
  const h = { "content-type": "application/json", accept: "application/json, text/event-stream" };
  it("rejects an empty protocol version header and a bogus version on GET", async () => {
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" });
    expect((await call("/mcp/directory", { method: "POST", headers: { ...h, "mcp-protocol-version": "" }, body })).status).toBe(400);
    expect((await call("/mcp/directory", { method: "GET", headers: { accept: "text/event-stream", "mcp-protocol-version": "bogus" } })).status).toBe(400);
  });
  it("rejects JSON-RPC batches under revisions that removed batching, and still accepts legacy batches", async () => {
    const batch = JSON.stringify([{ jsonrpc: "2.0", id: 1, method: "ping" }]);
    expect((await call("/mcp/directory", { method: "POST", headers: { ...h, "mcp-protocol-version": "2025-11-25" }, body: batch })).status).toBe(400);
    expect((await call("/mcp/directory", { method: "POST", headers: { ...h, "mcp-protocol-version": "2025-06-18" }, body: batch })).status).toBe(400);
    expect((await call("/mcp/directory", { method: "POST", headers: { ...h, "mcp-protocol-version": "2025-03-26" }, body: batch })).status).toBe(200);
  });
  it("rejects a disallowed Origin on directory preflight", async () => {
    expect((await call("/mcp/directory", { method: "OPTIONS", headers: { origin: "https://evil.example" } })).status).toBe(403);
    expect((await call("/mcp/directory", { method: "OPTIONS", headers: { origin: "https://claude.ai" } })).status).toBe(204);
    expect((await call("/mcp", { method: "OPTIONS", headers: { origin: "https://evil.example" } })).status).toBe(204);
  });
});

describe("directory profile protocol version on DELETE", () => {
  it("returns 400 for an invalid or empty version header on DELETE, and 405 otherwise", async () => {
    expect((await call("/mcp/directory", { method: "DELETE", headers: { "mcp-protocol-version": "bogus" } })).status).toBe(400);
    expect((await call("/mcp/directory", { method: "DELETE", headers: { "mcp-protocol-version": "" } })).status).toBe(400);
    expect((await call("/mcp/directory", { method: "DELETE", headers: { "mcp-protocol-version": "2025-06-18" } })).status).toBe(405);
    expect((await call("/mcp/directory", { method: "DELETE" })).status).toBe(405);
  });
});
