import { afterEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { SELF_HOSTS } from "../src/probe";
import { assertPublicDns, isPublicIpv4, isPublicIpv6, parseIpv4, parseIpv6, validateProbeUrl, ProbeTargetError } from "../src/ssrf";
import { b64decode, b64encode, x402Config } from "../src/x402";

type Env = Record<string, string>;
const call = (path: string, init?: RequestInit, env?: Env) => worker.fetch(new Request("https://mcp.zachvorsteg.com" + path, init), env);
const rpc = (body: unknown, headers: Record<string, string> = {}, env?: Env) =>
  call("/mcp", { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers }, body: JSON.stringify(body) }, env);
async function toolCall(name: string, args: unknown, env?: Env, meta?: unknown) {
  const params: Record<string, unknown> = { name, arguments: args };
  if (meta !== undefined) params._meta = { "x402/payment": meta };
  const res = await rpc({ jsonrpc: "2.0", id: 7, method: "tools/call", params }, {}, env);
  const j = (await res.json()) as any;
  let parsed: any = null;
  try {
    parsed = JSON.parse(j.result?.content?.[0]?.text ?? "null");
  } catch {}
  return { res, j, parsed };
}
const rest = (name: string, args: unknown, env?: Env, headers: Record<string, string> = {}) =>
  call("/api/tools/" + name, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(args) }, env);

const LIVE: Env = { X402_ENABLED: "true", X402_PAY_TO_BASE: "0x" + "1".repeat(40), X402_PAY_TO_SOLANA: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" };

afterEach(() => vi.unstubAllGlobals());

describe("free core tools stay free and unchanged in shape", () => {
  it("core tools carry no _x402 block, even in live mode", async () => {
    for (const env of [undefined, LIVE]) {
      const { parsed } = await toolCall("calculate_fl_amendment3_cap", { starting_value: 5000000 }, env);
      expect(parsed._x402).toBeUndefined();
      expect(parsed._attribution.author).toBe("Zachary Vorsteg");
    }
  });
});

describe("condo compliance", () => {
  const base = { unit_count: 48, habitable_stories: 6, year_built: 1984, coastal_within_3_miles: true, has_website: false, sirs_completed: false, milestone_completed: false, as_of_date: "2026-12-27" };
  it("flags 25+ unit website, milestone and SIRS gaps with high risk", async () => {
    const { parsed } = await toolCall("audit_florida_condo_compliance", base);
    expect(parsed.risk_level).toBe("high");
    const gaps = parsed.compliance_gap_checklist.map((g: any) => g.gap);
    expect(gaps).toContain("no_website_or_app_25_plus_units");
    expect(gaps).toContain("sirs_not_completed");
    expect(gaps).toContain("milestone_inspection_not_completed");
    const sirs = parsed.applicable_duties.find((d: any) => d.duty === "structural_integrity_reserve_study");
    expect(sirs.paired_milestone_deadline).toBe("2026-12-31");
    expect(sirs.days_until_paired_deadline).toBe(4);
    expect(sirs.owner_notice_and_dbpr_filing_within_days).toBe(45);
    expect(parsed.disclaimer).toMatch(/not legal advice/i);
    expect(parsed._x402).toMatchObject({ mode: "preview_free", standard_price_usd: 0.02, supported_rails: ["base-usdc", "solana-usdc"] });
  });
  it("low-rise small association: milestone/SIRS/website not applicable", async () => {
    const { parsed } = await toolCall("audit_florida_condo_compliance", { ...base, unit_count: 12, habitable_stories: 2, has_website: false });
    expect(parsed.applicability).toEqual({ three_plus_habitable_stories: false, twenty_five_plus_units: false });
    expect(parsed.risk_level).toBe("low");
  });
  it("validates inputs", async () => {
    expect((await toolCall("audit_florida_condo_compliance", { ...base, unit_count: 0 })).j.result.isError).toBe(true);
    expect((await toolCall("audit_florida_condo_compliance", { ...base, has_website: "maybe" })).j.result.isError).toBe(true);
    const missing = { ...base } as any;
    delete missing.sirs_completed;
    expect((await toolCall("audit_florida_condo_compliance", missing)).parsed.error).toMatch(/sirs_completed/);
    expect((await toolCall("audit_florida_condo_compliance", { ...base, foo: 1 })).parsed.error).toMatch(/Unknown argument/);
    expect((await rest("audit_florida_condo_compliance", { ...base, year_built: 1700 })).status).toBe(400);
  });
});

describe("net-30 AR recovery", () => {
  it("computes trapped capital with Xero default 8.5 days late", async () => {
    const { parsed } = await toolCall("calculate_net30_ar_recovery", { monthly_net30_revenue: 300000 });
    expect(parsed.assumptions.avg_days_past_due).toBe(8.5);
    expect(parsed.dso_days).toBe(38.5);
    expect(parsed.trapped_working_capital_usd).toBe(385000);
    expect(parsed.annual_carrying_cost_usd).toBe(32725);
    expect(parsed.scenarios.reduce_dso_10_days.cash_unlocked_usd).toBe(100000);
    expect(parsed.scenarios.reduce_dso_15_days.cash_unlocked_usd).toBe(150000);
    expect(parsed.pre_bill_completeness_checklist.map((c: any) => c.item).join(" ")).toMatch(/PO number.*COI.*Lien waiver.*W-9/s);
    expect(parsed.compliance_guardrails.join(" ")).toMatch(/12 CFR 1006\.2/);
    expect(parsed.compliance_guardrails.join(" ")).toMatch(/TCPA/);
    expect(parsed._x402.standard_price_usd).toBe(0.01);
  });
  it("aging + invoice count + validation", async () => {
    const { parsed } = await toolCall("calculate_net30_ar_recovery", { monthly_net30_revenue: 300000, pct_over_30_days: 40, pct_over_60_days: 10, avg_invoice_amount: 10000, avg_days_past_due: 0 });
    expect(parsed.aging_estimate.estimated_balance_over_30_days_past_invoice_usd).toBe(120000);
    expect(parsed.estimated_open_invoices).toBe(30);
    expect((await toolCall("calculate_net30_ar_recovery", { monthly_net30_revenue: 1, pct_over_30_days: 10, pct_over_60_days: 20 })).parsed.error).toMatch(/cannot exceed/);
    expect((await toolCall("calculate_net30_ar_recovery", {})).parsed.error).toMatch(/monthly_net30_revenue/);
  });
});

describe("batch CRE underwrite", () => {
  const props = [
    { label: "A", purchase_price: 2000000, noi: 150000, prior_assessed_value: 1600000, annual_rent_income: 240000, loan_ltv: 65, interest_rate: 6.5, amort_years: 25 },
    { label: "B", purchase_price: 3000000, noi: 180000, prior_assessed_value: 2500000, annual_rent_income: 300000, loan_ltv: 60, interest_rate: 6.75, amort_years: 25 },
    { label: "C", purchase_price: 1000000, noi: 90000 },
  ];
  it("ranks by cash-on-cash and includes Amendment 3 and rent tax savings", async () => {
    const { parsed } = await toolCall("batch_cre_underwrite_and_tax", { properties: props });
    expect(parsed.property_count).toBe(3);
    const rows = parsed.ranked_comparison;
    expect(rows.map((r: any) => r.rank)).toEqual([1, 2, 3]);
    for (let i = 1; i < rows.length; i++) expect(rows[i - 1].cash_on_cash_percent ?? -Infinity).toBeGreaterThanOrEqual(rows[i].cash_on_cash_percent ?? -Infinity);
    const a = rows.find((r: any) => r.label === "A");
    expect(a.cap_rate_percent).toBe(7.5);
    expect(a.amendment3_2027.tax_year_2027_assessed_5pct_cap).toBe(1648000);
    expect(a.amendment3_2027.tax_year_2027_assessed_10pct_cap).toBe(1648000);
    expect(a.commercial_rent_sales_tax.annual_savings_vs_pre_repeal).toBe(15600);
    expect(a.commercial_rent_sales_tax.current_rate_percent).toBe(0);
    const c = rows.find((r: any) => r.label === "C");
    expect(c.dscr).toBeNull();
    expect(c.amendment3_2027).toBeNull();
    expect(parsed._x402.standard_price_usd).toBe(0.05);
  });
  it("amendment 3 savings appear when growth exceeds 5%", async () => {
    const p = props.map((x) => ({ ...x, appreciation_percent: 8 }));
    const { parsed } = await toolCall("batch_cre_underwrite_and_tax", { properties: p, rank_by: "cap_rate" });
    const a = parsed.ranked_comparison.find((r: any) => r.label === "A");
    expect(a.amendment3_2027.tax_year_2027_assessed_5pct_cap).toBe(1680000);
    expect(a.amendment3_2027.tax_year_2027_assessed_10pct_cap).toBe(1728000);
    expect(a.amendment3_2027.tax_year_2027_non_school_savings).toBe(480);
    expect(parsed.rank_by).toBe("cap_rate");
  });
  it("validates array bounds and items", async () => {
    expect((await toolCall("batch_cre_underwrite_and_tax", { properties: [props[0]] })).parsed.error).toMatch(/between 2 and 15/);
    expect((await toolCall("batch_cre_underwrite_and_tax", { properties: Array(16).fill(props[0]) })).parsed.error).toMatch(/between 2 and 15/);
    expect((await toolCall("batch_cre_underwrite_and_tax", { properties: [props[0], { label: "x" }] })).parsed.error).toMatch(/purchase_price/);
    expect((await toolCall("batch_cre_underwrite_and_tax", { properties: [props[0], { ...props[1], bogus: 1 }] })).parsed.error).toMatch(/Unknown argument/);
    const g = await call("/api/tools/batch_cre_underwrite_and_tax?properties=" + encodeURIComponent(JSON.stringify(props.slice(0, 2))));
    expect(g.status).toBe(200);
  });
});

describe("SSRF protection", () => {
  const blocked = [
    "http://example.com/", "https://localhost/", "https://localhost:443/", "https://127.0.0.1/", "https://127.1.2.3/mcp", "https://10.0.0.1/",
    "https://172.16.5.4/", "https://172.31.255.255/", "https://192.168.1.1/", "https://169.254.169.254/latest/meta-data/", "https://100.64.0.1/",
    "https://0.0.0.0/", "https://[::1]/", "https://[fc00::1]/", "https://[fe80::1]/", "https://[::ffff:127.0.0.1]/", "https://[::ffff:10.0.0.1]/",
    "https://metadata.google.internal/", "https://foo.internal/", "https://printer.local/", "https://example.com:8443/", "https://user:pass@example.com/",
    "https://2130706433/", "https://0x7f000001/", "https://intranet/", "file:///etc/passwd", "https://224.0.0.1/",
  ];
  it.each(blocked)("blocks %s", (u) => {
    expect(() => validateProbeUrl(u)).toThrow(ProbeTargetError);
  });
  it.each(["https://mcp.zachvorsteg.com/mcp", "https://example.com", "https://8.8.8.8/", "https://[2606:4700:4700::1111]/"])("allows %s", (u) => {
    expect(validateProbeUrl(u).protocol).toBe("https:");
  });
  it("classifies ranges", () => {
    expect(isPublicIpv4(parseIpv4("1.1.1.1")!)).toBe(true);
    expect(isPublicIpv4(parseIpv4("198.18.0.1")!)).toBe(false);
    expect(isPublicIpv6(parseIpv6("2001:db8::1")!)).toBe(false);
    expect(isPublicIpv6(parseIpv6("64:ff9b::7f00:1")!)).toBe(false);
    expect(isPublicIpv6(parseIpv6("2606:4700::1")!)).toBe(true);
  });
  it("tool rejects blocked targets as input errors without fetching", async () => {
    const spy = vi.fn();
    vi.stubGlobal("fetch", spy);
    for (const u of ["https://127.0.0.1/mcp", "http://example.com", "https://169.254.169.254/"]) {
      const { j, parsed } = await toolCall("verify_agent_trust_score", { endpoint_url: u });
      expect(j.result.isError).toBe(true);
      expect(parsed.error).toMatch(/https|Blocked/);
    }
    expect(spy).not.toHaveBeenCalled();
  });
  it("blocks hostnames whose DNS resolves to private addresses", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: any) => {
      const url = String(input);
      if (url.startsWith("https://cloudflare-dns.com/dns-query")) {
        const type = new URL(url).searchParams.get("type");
        return Response.json({ Status: 0, Answer: type === "A" ? [{ type: 1, data: "10.1.2.3" }] : [] });
      }
      throw new Error("should not fetch target");
    }));
    await expect(assertPublicDns(new URL("https://rebind.example.com/"))).rejects.toThrow(/resolves to a private/);
    const { parsed } = await toolCall("verify_agent_trust_score", { endpoint_url: "https://rebind.example.com/mcp" });
    expect(parsed.error).toMatch(/resolves to a private/);
  });
  it("does not follow redirects to private addresses", async () => {
    const fetched: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: any) => {
      const url = String(input);
      fetched.push(url);
      if (url.startsWith("https://cloudflare-dns.com/dns-query")) return Response.json({ Status: 0, Answer: [{ type: 1, data: "93.184.216.34" }] });
      if (url.startsWith("https://redirector.example.com")) return new Response(null, { status: 302, headers: { location: "https://169.254.169.254/" } });
      return new Response("nope", { status: 404 });
    }));
    const { parsed } = await toolCall("verify_agent_trust_score", { endpoint_url: "https://redirector.example.com/" });
    expect(fetched.some((u) => u.includes("169.254"))).toBe(false);
    expect(parsed.checks.endpoint_get.error).toMatch(/Blocked/);
  });
});

describe("trust score probe", () => {
  it("scores a fully compliant MCP server highly", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: any, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith("https://cloudflare-dns.com/dns-query")) return Response.json({ Status: 0, Answer: [{ type: 1, data: "93.184.216.34" }] });
      if (init?.method === "POST") {
        const b = JSON.parse(String(init.body));
        if (b.method === "initialize") return Response.json({ jsonrpc: "2.0", id: 1, result: { protocolVersion: "2025-03-26", serverInfo: { name: "good" } } });
        if (b.method === "tools/list") return Response.json({ jsonrpc: "2.0", id: 2, result: { tools: [{ name: "a" }, { name: "b" }] } });
      }
      const p = new URL(url).pathname;
      if (p === "/.well-known/mcp.json") return Response.json({ name: "good", endpoint: "https://good.example.com/mcp" });
      if (p === "/.well-known/x402") return Response.json({ x402Version: 2, accepts: [{ network: "eip155:8453", payTo: "0xabc", amount: "10000" }] });
      if (p === "/llms.txt") return new Response("# Good\n\nDocs", { headers: { "content-type": "text/plain" } });
      if (p === "/openapi.json") return Response.json({ openapi: "3.1.0", paths: {} });
      return new Response("ok");
    }));
    const { parsed } = await toolCall("verify_agent_trust_score", { endpoint_url: "https://good.example.com/mcp", agent_id: "erc8004:1" });
    expect(parsed.readiness_score).toBe(100);
    expect(parsed.tool_count).toBe(2);
    expect(parsed.agent_id).toBe("erc8004:1");
    expect(parsed.readiness_ladder).toEqual({ reachable: true, mcp_valid: true, x402_ready: true, metadata_complete: true });
    expect(parsed._x402.standard_price_usd).toBe(0.01);
    expect(parsed.grade).toBeUndefined();
    expect(parsed.trust_score).toBeUndefined();
    // Neutral framing: no Proven Plaza branding, no letter grade, no brokerage license in the probe output.
    const text = JSON.stringify(parsed);
    expect(text).not.toMatch(/proven ?plaza/i);
    expect(text).not.toMatch(/SL3603483|Cornerstone/);
    expect(text).not.toMatch(/free during preview/);
    expect(parsed._attribution.check).toContain("Public Endpoint & MCP Readiness Check");
  });
  it("scores an unreachable host 0", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: any) => {
      const url = String(input);
      if (url.startsWith("https://cloudflare-dns.com/dns-query")) return Response.json({ Status: 0, Answer: [{ type: 1, data: "93.184.216.34" }] });
      throw new TypeError("connection refused");
    }));
    const { parsed } = await toolCall("verify_agent_trust_score", { endpoint_url: "https://down.example.com/" });
    expect(parsed.readiness_score).toBe(0);
    expect(parsed.readiness_ladder.reachable).toBe(false);
  });
});

describe("x402 modes", () => {
  it("config: preview unless enabled with a valid wallet", () => {
    expect(x402Config(undefined).mode).toBe("preview_free");
    expect(x402Config({ X402_ENABLED: "true" }).mode).toBe("preview_free");
    expect(x402Config({ X402_PAY_TO_BASE: LIVE.X402_PAY_TO_BASE }).mode).toBe("preview_free");
    expect(x402Config({ X402_ENABLED: "true", X402_PAY_TO_BASE: "not-an-address" }).mode).toBe("preview_free");
    expect(x402Config(LIVE).mode).toBe("live_paid");
    expect(x402Config({ X402_ENABLED: "true", X402_PAY_TO_SOLANA: LIVE.X402_PAY_TO_SOLANA }).mode).toBe("live_paid");
  });
  it("manifest lists 4 paid tools, prices and rails", async () => {
    const m = (await (await call("/.well-known/x402")).json()) as any;
    expect(m.x402Version).toBe(2);
    expect(m.mode).toBe("preview_free");
    expect(m.resources.map((r: any) => [r.tool, r.price_usd])).toEqual([
      ["verify_agent_trust_score", 0.01], ["audit_florida_condo_compliance", 0.02], ["calculate_net30_ar_recovery", 0.01], ["batch_cre_underwrite_and_tax", 0.05],
    ]);
    expect(m.supported_networks).toEqual(["eip155:8453", "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp"]);
    expect(m.rails[0].asset).toBe("0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913");
    expect(m.rails[1].asset).toBe("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
    expect(m.facilitator).toBe("https://facilitator.payai.network");
    const live = (await (await call("/.well-known/x402", undefined, LIVE)).json()) as any;
    expect(live.mode).toBe("live_paid");
    expect(live.resources[3].accepts.map((a: any) => [a.network, a.amount, a.payTo])).toEqual([
      ["eip155:8453", "50000", LIVE.X402_PAY_TO_BASE], ["solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", "50000", LIVE.X402_PAY_TO_SOLANA],
    ]);
  });
  it("discovery surfaces include x402 and 9 tools", async () => {
    const man = (await (await call("/.well-known/mcp.json")).json()) as any;
    expect(man.tools.length).toBe(9);
    expect(man.x402.mode).toBe("preview_free");
    const llms = await (await call("/llms.txt")).text();
    expect(llms).toContain("/.well-known/x402");
    expect(llms).toContain("verify_agent_trust_score");
    const h = (await (await call("/health")).json()) as any;
    expect(h.x402.mode).toBe("preview_free");
  });

  const arArgs = { monthly_net30_revenue: 100000 };
  it("live_paid: REST without payment returns 402 with PAYMENT-REQUIRED", async () => {
    const res = await rest("calculate_net30_ar_recovery", arArgs, LIVE);
    expect(res.status).toBe(402);
    const hdr = res.headers.get("payment-required");
    expect(hdr).toBeTruthy();
    const pr = JSON.parse(b64decode(hdr!));
    expect(pr.x402Version).toBe(2);
    expect(pr.accepts.length).toBe(2);
    expect(pr.accepts[0].amount).toBe("10000");
    const body = (await res.json()) as any;
    expect(body.accepts.length).toBe(2);
    expect(res.headers.get("access-control-expose-headers")).toContain("PAYMENT-REQUIRED");
  });
  it("live_paid: unpaid REST call with invalid/missing input returns 402 (payment gate runs before input validation)", async () => {
    expect((await rest("calculate_net30_ar_recovery", {}, LIVE)).status).toBe(402);
  });
  it("live_paid: PAID REST call with invalid input still returns 400 before settling", async () => {
    const spy = vi.fn(async () => Response.json({ isValid: true }));
    vi.stubGlobal("fetch", spy);
    const payload = { x402Version: 2, accepted: { scheme: "exact", network: "eip155:8453", amount: "10000", payTo: LIVE.X402_PAY_TO_BASE }, payload: { signature: "0xsig" } };
    expect((await rest("calculate_net30_ar_recovery", {}, LIVE, { "payment-signature": b64encode(JSON.stringify(payload)) })).status).toBe(400);
    expect(spy).not.toHaveBeenCalled();
  });
  it("live_paid: MCP tools/call without payment returns 402; free tools still work", async () => {
    const { res, j } = await toolCall("calculate_net30_ar_recovery", arArgs, LIVE);
    expect(res.status).toBe(402);
    expect(j.x402Version).toBe(2);
    const free = await toolCall("lookup_pbc_specialist_resource", { query: "hangar" }, LIVE);
    expect(free.res.status).toBe(200);
    const list = await rpc({ jsonrpc: "2.0", id: 1, method: "tools/list" }, {}, LIVE);
    expect(list.status).toBe(200);
  });
  it("live_paid: verified + settled payment executes (REST and MCP _meta)", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: any, init?: RequestInit) => {
      const url = String(input);
      calls.push(url);
      const b = JSON.parse(String(init?.body));
      expect(b.paymentRequirements.payTo).toBe(LIVE.X402_PAY_TO_BASE);
      if (url.endsWith("/verify")) return Response.json({ isValid: true, payer: "0xpayer" });
      if (url.endsWith("/settle")) return Response.json({ success: true, transaction: "0xtx", network: "eip155:8453", payer: "0xpayer" });
      return Response.json({}, { status: 404 });
    }));
    const payload = { x402Version: 2, accepted: { scheme: "exact", network: "eip155:8453", amount: "10000", payTo: LIVE.X402_PAY_TO_BASE }, payload: { signature: "0xsig" } };
    const res = await rest("calculate_net30_ar_recovery", arArgs, LIVE, { "payment-signature": b64encode(JSON.stringify(payload)) });
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body._x402).toMatchObject({ mode: "live_paid", settled: true });
    expect(JSON.parse(b64decode(res.headers.get("payment-response")!)).transaction).toBe("0xtx");
    expect(calls).toEqual(["https://facilitator.payai.network/verify", "https://facilitator.payai.network/settle"]);

    const m = await toolCall("calculate_net30_ar_recovery", arArgs, LIVE, payload);
    expect(m.res.status).toBe(200);
    expect(m.parsed._x402.mode).toBe("live_paid");
  });
  it("live_paid: failed verification returns 402 and does not settle", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: any) => {
      calls.push(String(input));
      return Response.json({ isValid: false, invalidReason: "insufficient_funds" });
    }));
    const payload = { x402Version: 2, accepted: { scheme: "exact", network: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", amount: "10000", payTo: LIVE.X402_PAY_TO_SOLANA }, payload: {} };
    const res = await rest("calculate_net30_ar_recovery", arArgs, LIVE, { "x-payment": b64encode(JSON.stringify(payload)) });
    expect(res.status).toBe(402);
    expect(((await res.json()) as any).error).toMatch(/insufficient_funds/);
    expect(calls.length).toBe(1);
  });
  it("live_paid: underpayment or wrong payTo is rejected before facilitator", async () => {
    const spy = vi.fn();
    vi.stubGlobal("fetch", spy);
    const under = { x402Version: 2, accepted: { scheme: "exact", network: "eip155:8453", amount: "1", payTo: LIVE.X402_PAY_TO_BASE }, payload: {} };
    expect((await rest("calculate_net30_ar_recovery", arArgs, LIVE, { "payment-signature": b64encode(JSON.stringify(under)) })).status).toBe(402);
    const wrong = { x402Version: 2, accepted: { scheme: "exact", network: "eip155:8453", amount: "10000", payTo: "0x" + "2".repeat(40) }, payload: {} };
    expect((await rest("calculate_net30_ar_recovery", arArgs, LIVE, { "payment-signature": b64encode(JSON.stringify(wrong)) })).status).toBe(402);
    const badNet = { x402Version: 2, accepted: { scheme: "exact", network: "eip155:1", amount: "10000" }, payload: {} };
    expect((await rest("calculate_net30_ar_recovery", arArgs, LIVE, { "payment-signature": b64encode(JSON.stringify(badNet)) })).status).toBe(402);
    expect((await rest("calculate_net30_ar_recovery", arArgs, LIVE, { "payment-signature": "!!!notbase64" })).status).toBe(402);
    expect(spy).not.toHaveBeenCalled();
  });
  it("preview_free ignores payment headers and executes", async () => {
    const res = await rest("calculate_net30_ar_recovery", arArgs, { X402_ENABLED: "true" }, { "payment-signature": "junk" });
    expect(res.status).toBe(200);
    expect(((await res.json()) as any)._x402.mode).toBe("preview_free");
  });
});

describe("self probe", () => {
  it("treats current Worker hostnames as self and omits the retired vorstegsoftware host", () => {
    expect([...SELF_HOSTS].sort()).toEqual([
      "mcp.zacharyvorsteg.com",
      "mcp.zachvorsteg.com",
      "portfolio-mcp-server.zvorsteg1.workers.dev",
    ]);
    expect(SELF_HOSTS.has("mcp.vorstegsoftware.com")).toBe(false);
  });
  it("probing this server's own hostname runs in-process and scores 90 or more", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("cf 522", { status: 522 })));
    const { parsed } = await toolCall("verify_agent_trust_score", { endpoint_url: "https://mcp.zachvorsteg.com/mcp" });
    expect(parsed.probe_transport).toMatch(/in_process/);
    expect(parsed.tool_count).toBe(9);
    expect(parsed.readiness_ladder).toEqual({ reachable: true, mcp_valid: true, x402_ready: true, metadata_complete: true });
    expect(parsed.readiness_score).toBeGreaterThanOrEqual(90);
  });
  it("Cloudflare 52x statuses do not count as reachable", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: any) => {
      const url = String(input);
      if (url.startsWith("https://cloudflare-dns.com/dns-query")) return Response.json({ Status: 0, Answer: [{ type: 1, data: "93.184.216.34" }] });
      return new Response("", { status: 522 });
    }));
    const { parsed } = await toolCall("verify_agent_trust_score", { endpoint_url: "https://down2.example.com/" });
    expect(parsed.readiness_ladder.reachable).toBe(false);
    expect(parsed.readiness_score).toBe(0);
  });
});

describe("x402 Bazaar discovery + mainnet facilitator", () => {
  const paid = ["verify_agent_trust_score", "audit_florida_condo_compliance", "calculate_net30_ar_recovery", "batch_cre_underwrite_and_tax"];
  const decodeHeader = (res: Response) => JSON.parse(b64decode(res.headers.get("payment-required")!));

  it("default facilitator is the public mainnet facilitator", () => {
    expect(x402Config(undefined).facilitator_url).toBe("https://facilitator.payai.network");
    expect(x402Config({ X402_FACILITATOR_URL: "https://example.org/f/" }).facilitator_url).toBe("https://example.org/f");
  });

  it("unpaid POST with no body, {}, or bad content-type returns 402 with bazaar POST discovery (all 4 paid tools)", async () => {
    for (const tool of paid) {
      const probes: RequestInit[] = [
        { method: "POST" },
        { method: "POST", headers: { "content-type": "application/json" }, body: "{}" },
        { method: "POST", headers: { "content-type": "application/json" }, body: "not json" },
        { method: "POST", headers: { "content-type": "application/xml" }, body: "<x/>" },
      ];
      for (const init of probes) {
        const res = await call("/api/tools/" + tool, init, LIVE);
        expect(res.status, tool).toBe(402);
        const body = (await res.json()) as any;
        const hdr = decodeHeader(res);
        expect(hdr).toEqual(body);
        const bz = body.extensions.bazaar;
        expect(bz.info.input).toMatchObject({ type: "http", method: "POST", bodyType: "json" });
        expect(typeof bz.info.input.body).toBe("object");
        expect(bz.info.output.type).toBe("json");
        expect(bz.info.output.example.tool).toBe(tool);
        expect(bz.schema.$schema).toBe("https://json-schema.org/draft/2020-12/schema");
        expect(bz.schema.required).toContain("input");
        expect(bz.schema.properties.input.properties.type.const).toBe("http");
        expect(body.accepts.map((a: any) => a.network)).toEqual(["eip155:8453", "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp"]);
        expect(body.accepts[1].extra.feePayer).toBe("CjNFTjvBhbJJd2B5ePPMHRLx1ELZpa8dwQgGL727eKww");
      }
    }
  });

  it("unpaid GET with no query params returns 402 with bazaar GET discovery (all 4 paid tools)", async () => {
    for (const tool of paid) {
      const res = await call("/api/tools/" + tool, { method: "GET" }, LIVE);
      expect(res.status, tool).toBe(402);
      const bz = ((await res.json()) as any).extensions.bazaar;
      expect(bz.info.input.type).toBe("http");
      expect(bz.info.input.method).toBe("GET");
      expect(typeof bz.info.input.queryParams).toBe("object");
      expect(bz.schema.properties.input.properties.method.enum).toContain("GET");
      expect(decodeHeader(res).extensions.bazaar).toEqual(bz);
    }
  });

  it("unpaid MCP tools/call returns 402 with bazaar MCP discovery", async () => {
    const { res, j } = await toolCall("batch_cre_underwrite_and_tax", {}, LIVE);
    expect(res.status).toBe(402);
    expect(j.extensions.bazaar.info.input).toMatchObject({ type: "mcp", toolName: "batch_cre_underwrite_and_tax", transport: "streamable-http" });
    expect(j.extensions.bazaar.info.input.inputSchema.type).toBe("object");
    expect(decodeHeader(res).extensions.bazaar.info.input.type).toBe("mcp");
  });

  it("unknown tool is still 404 and free tools are unaffected in live mode", async () => {
    expect((await call("/api/tools/nope", { method: "POST" }, LIVE)).status).toBe(404);
    const free = await rest("calculate_fl_amendment3_cap", { starting_value: 5000000 }, LIVE);
    expect(free.status).toBe(200);
  });
});

describe("neutral readiness check copy", () => {
  it("tool descriptions and OpenAPI carry no Proven Plaza branding, letter grades or stale preview pricing", async () => {
    const list = await (await call("/mcp", { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }) })).text();
    const oa = await (await call("/openapi.json")).text();
    const wk = await (await call("/.well-known/mcp.json")).text();
    const x = await (await call("/.well-known/x402")).text();
    for (const body of [list, oa, wk, x]) {
      expect(body).not.toMatch(/proven ?plaza/i);
      if (body !== oa) expect(body).not.toMatch(/free during preview/);
      expect(body).not.toMatch(/grade A-F/);
    }
    expect(oa).toContain("Public Endpoint & MCP Readiness Check");
  });
});
