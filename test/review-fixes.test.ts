import { describe, expect, it } from "vitest";
import worker from "../src/index";
import { roundCents } from "../src/money";
import { annualDebtService } from "../src/engines/cre";

const call = (path: string, init?: RequestInit) => worker.fetch(new Request("https://mcp.zacharyvorsteg.com" + path, init));
const rpc = (body: unknown, headers: Record<string, string> = {}) =>
  call("/mcp", { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });
async function tool(name: string, args: unknown) {
  const j = (await (await rpc({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })).json()) as any;
  return j;
}
const parsed = (j: any) => JSON.parse(j.result.content[0].text);

describe("Codex review regressions", () => {
  it("resource not found uses -32002", async () => {
    const j = (await (await rpc({ jsonrpc: "2.0", id: 5, method: "resources/read", params: { uri: "x" } })).json()) as any;
    expect(j.error.code).toBe(-32002);
  });
  it("empty object is invalid request, client responses get no reply", async () => {
    const a = await rpc({});
    expect(a.status).toBe(200);
    expect(((await a.json()) as any).error.code).toBe(-32600);
    const b = await rpc({ jsonrpc: "2.0", id: 1, result: {} });
    expect(b.status).toBe(202);
  });
  it("malformed tools/call params -> -32602", async () => {
    expect((await tool("calculate_cre_underwrite", [1])).error.code).toBe(-32602);
    const j = (await (await rpc({ jsonrpc: "2.0", id: 1, method: "tools/call" })).json()) as any;
    expect(j.error.code).toBe(-32602);
  });
  it("near-zero interest rate stays near principal/term", () => {
    expect(annualDebtService(100_000, 1e-14, 25, false)).toBeCloseTo(4000, 3);
    expect(annualDebtService(100_000, 0, 25, false)).toBeCloseTo(4000, 6);
  });
  it("negative half-cent rounding is symmetric", () => {
    expect(roundCents(-1.005)).toBe(-1.01);
    expect(roundCents(1.005)).toBe(1.01);
  });
  it("exact clearance boundary is fits despite float noise", async () => {
    const j = await tool("calculate_aircraft_hangar_tax_and_fit", { wingspan_ft: 55.1, tail_height_ft: 10, length_ft: 10, hangar_door_width_ft: 55.3, hangar_door_height_ft: 20, hangar_depth_ft: 20, wingtip_margin_ft: 0.2 });
    expect(parsed(j).hangar_fit.axes[0].status).toBe("fits");
  });
  it("per-foot dockage without LOA is rejected", async () => {
    const j = await tool("calculate_fl_boat_tax_and_slip_fit", { rate_per_foot_per_month: 50 });
    expect(j.result.isError).toBe(true);
    expect(parsed(j)._attribution.author).toBe("Zachary Vorsteg");
  });
  it("bridge clearance without air draft is rejected", async () => {
    const j = await tool("calculate_fl_boat_tax_and_slip_fit", { vessel_loa_ft: 40, vessel_beam_ft: 12, vessel_draft_ft: 3, slip_length_ft: 50, slip_width_ft: 16, slip_depth_mlw_ft: 6, bridge_clearance_mhw_ft: 20 });
    expect(j.result.isError).toBe(true);
  });
  it("null and junk numeric strings rejected; huge amounts rejected", async () => {
    expect((await tool("calculate_cre_underwrite", { purchase_price: 1, gross_scheduled_income: null })).result.isError).toBe(true);
    expect((await tool("calculate_cre_underwrite", { purchase_price: "$", net_operating_income: 1 })).result.isError).toBe(true);
    expect((await tool("calculate_cre_underwrite", { purchase_price: 2e12, net_operating_income: 1 })).result.isError).toBe(true);
  });
  it("aircraft trade-in credit reported capped at price", async () => {
    const j = await tool("calculate_aircraft_hangar_tax_and_fit", { purchase_price: 100, trade_in_credit: 500 });
    expect(parsed(j).aircraft_purchase_tax.trade_in_credit).toBe(100);
  });
  it("fly-away cites 212.05(1)(a)2", async () => {
    const j = await tool("calculate_aircraft_hangar_tax_and_fit", { purchase_price: 100 });
    expect(parsed(j).aircraft_purchase_tax.fly_away_note).toContain("212.05(1)(a)2");
  });
  it("body limit counts streamed bytes", async () => {
    const big = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping", pad: "x".repeat(70_000) });
    const stream = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(big)); c.close(); } });
    const res = await call("/mcp", { method: "POST", headers: { "content-type": "application/json" }, body: stream, duplex: "half" } as RequestInit);
    expect(res.status).toBe(413);
  });
  it("requires JSON content type; rejects q=0 accept", async () => {
    const a = await call("/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }) });
    expect(a.status).toBe(415);
    const b = await rpc({ jsonrpc: "2.0", id: 1, method: "ping" }, { accept: "application/json;q=0, text/plain" });
    expect(b.status).toBe(406);
  });
  it("REST GET keeps string queries as strings and is not cached", async () => {
    const r = await call("/api/tools/lookup_pbc_specialist_resource?query=123");
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    const bad = await call("/api/tools/%E0%A4%A");
    expect(bad.status).toBe(400);
  });
});

describe("Third review regressions", () => {
  it("tiny physical deficit is no_fit", async () => {
    const j = await tool("calculate_aircraft_hangar_tax_and_fit", { wingspan_ft: 50.004, tail_height_ft: 15, length_ft: 45, hangar_door_width_ft: 50, hangar_door_height_ft: 25, hangar_depth_ft: 60, wingtip_margin_ft: 0 });
    expect(parsed(j).hangar_fit.axes[0].status).toBe("no_fit");
    const b = await tool("calculate_fl_boat_tax_and_slip_fit", { vessel_loa_ft: 40.003, vessel_beam_ft: 12, vessel_draft_ft: 3, slip_length_ft: 40, slip_width_ft: 16, slip_depth_mlw_ft: 6, length_margin_ft: 0 });
    expect(parsed(b).slip_fit.axes[0].status).toBe("no_fit");
  });
  it("NOI-only input does not fabricate EGI or expenses", async () => {
    const j = await tool("calculate_cre_underwrite", { purchase_price: 1000000, net_operating_income: 100000 });
    expect(parsed(j).income.effective_gross_income).toBeNull();
    expect(parsed(j).income.operating_expenses).toBeNull();
  });
  it("ambiguous aircraft is rejected; batch initialize rejected; batch limit", async () => {
    const j = await tool("calculate_aircraft_hangar_tax_and_fit", { aircraft: "Citation" });
    expect(j.result.isError).toBe(true);
    const b = (await (await rpc([{ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }])).json()) as any;
    expect(b.error.code).toBe(-32600);
    const big = Array.from({ length: 21 }, (_, i) => ({ jsonrpc: "2.0", id: i, method: "ping" }));
    expect(((await (await rpc(big)).json()) as any).error.message).toContain("Batch too large");
  });
  it("custom county requires custom rate", async () => {
    const j = await tool("calculate_fl_boat_tax_and_slip_fit", { purchase_price: 1000, county: "custom" });
    expect(j.result.isError).toBe(true);
  });
});
