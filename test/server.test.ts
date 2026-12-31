const PRIVATE_HASHES = ["744eb5bcb1ec1d880ad12ed21871a7e2be51fb79e4092e79f1b914e60ec221d3", "950f535da892240b3bab99495310a5d0f899fbe6cdf4dd6e6ac152c0c826cdf2", "206a38edb85562b3c3c7a4c3a301e75167c1688622334d2ce2cd0b1683373bd8", "0fc47477132b092856c328e6cc0885e9fcdb01d4356110ac42325513d8a5d863", "d5708c14916d68850e5b22ebbb55f911caa8b53b9d42f119c612523ad5d7dd75", "d4f3c9967f05e203bd9714378523662f9b4877accc503d8e8b913a4742697fa6"];
import { describe, expect, it } from "vitest";
import worker from "../src/index";
import { hundredDollarUnits, roundCents } from "../src/money";
import { deedDocStamps, intangibleTax, mortgageDocStamps, annualDebtService } from "../src/engines/cre";
import { boatTax } from "../src/engines/marine";

const call = (path: string, init?: RequestInit) => worker.fetch(new Request("https://mcp.zachvorsteg.com" + path, init));
const rpc = (body: unknown, headers: Record<string, string> = {}) =>
  call("/mcp", { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers }, body: JSON.stringify(body) });
async function toolCall(name: string, args: unknown) {
  const res = await rpc({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name, arguments: args } });
  const j = (await res.json()) as any;
  return { res, j };
}

describe("money helpers", () => {
  it("hundred dollar units", () => {
    expect(hundredDollarUnits(1_000_000)).toBe(10000);
    expect(hundredDollarUnits(1_000_001)).toBe(10001);
    expect(hundredDollarUnits(100.01)).toBe(2);
    expect(hundredDollarUnits(0.01)).toBe(1);
    expect(hundredDollarUnits(0)).toBe(0);
    expect(hundredDollarUnits(23400.000000000004 - 0.000000000004)).toBe(234);
  });
  it("half-up cents", () => {
    expect(roundCents(60.045)).toBe(60.05);
    expect(roundCents(1.005)).toBe(1.01);
  });
});

describe("Florida closing taxes (iOS parity)", () => {
  it("deed stamps", () => {
    expect(deedDocStamps(1_000_000)).toBe(7000);
    expect(deedDocStamps(100)).toBe(0.7);
    expect(deedDocStamps(1_000_001)).toBe(7000.7);
    expect(deedDocStamps(100.01)).toBe(1.4);
    expect(deedDocStamps(99.99)).toBe(0.7);
    expect(deedDocStamps(0)).toBe(0);
  });
  it("mortgage stamps uncapped", () => {
    expect(mortgageDocStamps(650_000)).toBe(2275);
    expect(mortgageDocStamps(650_001)).toBe(2275.35);
    expect(mortgageDocStamps(15_000_000)).toBe(52500);
  });
  it("intangible tax", () => {
    expect(intangibleTax(15_000_000)).toBe(30000);
    expect(intangibleTax(1_234_567)).toBe(2469.13);
    expect(intangibleTax(1_000_000, 600_000)).toBe(1200);
  });
});

describe("CRE underwrite tool", () => {
  it("computes NOI, cap, DSCR, cash-on-cash and closing taxes", async () => {
    const { j } = await toolCall("calculate_cre_underwrite", {
      purchase_price: 1_000_000, gross_scheduled_income: 120_000, vacancy_percent: 10, operating_expenses: 28_000,
      loan_amount: 650_000, interest_rate_percent: 6, amortization_years: 25,
    });
    const r = JSON.parse(j.result.content[0].text);
    expect(r.income.effective_gross_income).toBe(108_000);
    expect(r.income.net_operating_income).toBe(80_000);
    expect(r.returns.cap_rate_percent).toBe(8);
    const ads = annualDebtService(650_000, 6, 25, false);
    expect(r.returns.annual_debt_service).toBeCloseTo(ads, 2);
    expect(r.returns.dscr).toBeCloseTo(80_000 / ads, 3);
    expect(r.florida_closing_taxes.deed_doc_stamps).toBe(7000);
    expect(r.florida_closing_taxes.mortgage_doc_stamps).toBe(2275);
    expect(r.florida_closing_taxes.nonrecurring_intangible_tax).toBe(1300);
    const equity = 350_000 + 2275 + 1300;
    expect(r.returns.equity_required).toBe(equity);
    expect(r.returns.cash_on_cash_percent).toBeCloseTo(((80_000 - ads) / equity) * 100, 3);
    expect(r._attribution.author).toBe("Zachary Vorsteg");
    expect(r._attribution.mcp_endpoint).toBe("https://mcp.zachvorsteg.com/mcp");
    expect(r.tool).toBe("calculate_cre_underwrite");
  });
  it("interest only and NOI input", async () => {
    const { j } = await toolCall("calculate_cre_underwrite", { purchase_price: 2_000_000, net_operating_income: 150_000, loan_amount: 1_000_000, interest_rate_percent: 7, interest_only: true });
    const r = JSON.parse(j.result.content[0].text);
    expect(r.returns.annual_debt_service).toBe(70_000);
    expect(r.returns.dscr).toBeCloseTo(150_000 / 70_000, 4);
  });
  it("zero rate amortization", () => {
    expect(annualDebtService(120_000, 0, 10, false)).toBeCloseTo(12_000, 6);
  });
  it("commercial rent tax 0% and storage exception 6.5%", async () => {
    const a = JSON.parse((await toolCall("calculate_cre_underwrite", { purchase_price: 1, net_operating_income: 1, monthly_rent: 10_000 })).j.result.content[0].text);
    expect(a.florida_rent_sales_tax.monthly_tax).toBe(0);
    const b = JSON.parse((await toolCall("calculate_cre_underwrite", { purchase_price: 1, net_operating_income: 1, monthly_rent: 10_000, rent_exception: "aircraft_storage" })).j.result.content[0].text);
    expect(b.florida_rent_sales_tax.monthly_tax).toBe(650);
    expect(b.florida_rent_sales_tax.annual_tax).toBe(7800);
  });
  it("rejects missing income and unknown args", async () => {
    const a = (await toolCall("calculate_cre_underwrite", { purchase_price: 1 })).j;
    expect(a.result.isError).toBe(true);
    const b = (await toolCall("calculate_cre_underwrite", { purchase_price: 1, net_operating_income: 1, bogus: 2 })).j;
    expect(b.result.isError).toBe(true);
    const c = (await toolCall("calculate_cre_underwrite", { purchase_price: -5, net_operating_income: 1 })).j;
    expect(c.result.isError).toBe(true);
  });
});

describe("Amendment 3", () => {
  it("5% vs 10% cap over years", async () => {
    const { j } = await toolCall("calculate_fl_amendment3_cap", { starting_value: 1_000_000, appreciation_percent: 10, non_school_millage: 10, years: 3 });
    const p = JSON.parse(j.result.content[0].text).projection;
    expect(p[0].tax_year).toBe(2027);
    expect(p[0].assessed_5pct_cap).toBe(1_050_000);
    expect(p[0].assessed_10pct_cap).toBe(1_100_000);
    expect(p[1].assessed_5pct_cap).toBe(1_102_500);
    expect(p[1].assessed_10pct_cap).toBe(1_210_000);
    expect(p[2].assessed_5pct_cap).toBe(1_157_625);
    expect(p[0].annual_savings).toBe(500);
    expect(p[2].cumulative_savings).toBeCloseTo(500 + 1075 + 1733.75, 2);
  });
  it("assessed never exceeds just value", async () => {
    const { j } = await toolCall("calculate_fl_amendment3_cap", { starting_value: 1_000_000, appreciation_percent: 2, non_school_millage: 10, years: 2 });
    const p = JSON.parse(j.result.content[0].text).projection;
    expect(p[0].assessed_5pct_cap).toBe(1_020_000);
    expect(p[0].assessed_10pct_cap).toBe(1_020_000);
    expect(p[0].annual_savings).toBe(0);
  });
  it("change-of-ownership reset", async () => {
    const { j } = await toolCall("calculate_fl_amendment3_cap", { starting_value: 1_000_000, appreciation_percent: 10, non_school_millage: 10, years: 2, resets_on_acquisition: true });
    const p = JSON.parse(j.result.content[0].text).projection;
    expect(p[0].assessed_5pct_cap).toBe(1_100_000);
    expect(p[0].assessed_10pct_cap).toBe(1_100_000);
    expect(p[1].assessed_5pct_cap).toBe(1_155_000);
    expect(p[1].assessed_10pct_cap).toBe(1_210_000);
  });
});

describe("Aircraft & hangar", () => {
  it("PBC aircraft tax matches iOS", async () => {
    const r = JSON.parse((await toolCall("calculate_aircraft_hangar_tax_and_fit", { purchase_price: 10_500_000 })).j.result.content[0].text).aircraft_purchase_tax;
    expect(r.state_tax).toBe(630_000);
    expect(r.county_surtax).toBe(25);
    expect(r.total_tax_due).toBe(630_025);
  });
  it("Broward 2027 surtax 62.50 and trade-in", async () => {
    const r = JSON.parse((await toolCall("calculate_aircraft_hangar_tax_and_fit", { purchase_price: 10_500_000, county: "broward_2027", trade_in_credit: 2_500_000 })).j.result.content[0].text).aircraft_purchase_tax;
    expect(r.county_surtax).toBe(62.5);
    expect(r.state_tax).toBe(480_000);
    expect(r.total_delivered_cost).toBe(8_480_062.5);
  });
  it("half cent rounds up; under 5k base", async () => {
    const r = JSON.parse((await toolCall("calculate_aircraft_hangar_tax_and_fit", { purchase_price: 1000.75 })).j.result.content[0].text).aircraft_purchase_tax;
    expect(r.state_tax).toBe(60.05);
    const s = JSON.parse((await toolCall("calculate_aircraft_hangar_tax_and_fit", { purchase_price: 3000, county: "broward_2027" })).j.result.content[0].text).aircraft_purchase_tax;
    expect(s.county_surtax).toBe(37.5);
  });
  it("fly-away needs confirmation", async () => {
    const a = JSON.parse((await toolCall("calculate_aircraft_hangar_tax_and_fit", { purchase_price: 10_500_000, fly_away_exemption: true })).j.result.content[0].text).aircraft_purchase_tax;
    expect(a.total_tax_due).toBe(630_025);
    const b = JSON.parse((await toolCall("calculate_aircraft_hangar_tax_and_fit", { purchase_price: 10_500_000, fly_away_exemption: true, fly_away_confirmed: true })).j.result.content[0].text).aircraft_purchase_tax;
    expect(b.total_tax_due).toBe(0);
    expect(b.fly_away_tax_avoided).toBe(630_025);
  });
  it("hangar storage taxable; TAA 25A-010 exclusive paint/repair 0%", async () => {
    const a = JSON.parse((await toolCall("calculate_aircraft_hangar_tax_and_fit", { monthly_hangar_rent: 8000 })).j.result.content[0].text).hangar_tax;
    expect(a.monthly_tax).toBe(520);
    expect(a.combined_rate).toBe(0.065);
    const b = JSON.parse((await toolCall("calculate_aircraft_hangar_tax_and_fit", { monthly_hangar_rent: 8000, county: "broward_2027" })).j.result.content[0].text).hangar_tax;
    expect(b.monthly_tax).toBe(580);
    const c = JSON.parse((await toolCall("calculate_aircraft_hangar_tax_and_fit", { monthly_hangar_rent: 8000, hangar_use: "exclusive_paint_repair" })).j.result.content[0].text).hangar_tax;
    expect(c.monthly_tax).toBe(0);
  });
  it("hangar fit parity with iOS", async () => {
    const fit = async (w: number, h: number, d: number, extra = {}) =>
      JSON.parse((await toolCall("calculate_aircraft_hangar_tax_and_fit", { aircraft: "phenom300e", hangar_door_width_ft: w, hangar_door_height_ft: h, hangar_depth_ft: d, ...extra })).j.result.content[0].text).hangar_fit;
    let f = await fit(70, 22, 70);
    expect(f.status).toBe("fits");
    expect(f.axes[0].clearance_ft).toBe(17.8);
    f = await fit(70, 18.1, 70);
    expect(f.status).toBe("tight");
    expect(f.bottleneck_axis).toBe("tail_door_height");
    expect((await fit(52, 22, 70)).bottleneck_axis).toBe("wingtip_door_width");
    expect((await fit(70, 16, 70)).status).toBe("no_fit");
    expect((await fit(70, 22, 50)).bottleneck_axis).toBe("length_hangar_depth");
    f = await fit(52.1, 16.8, 70);
    expect(f.status).toBe("no_fit");
    expect(f.bottleneck_axis).toBe("wingtip_door_width");
    expect((await fit(57.2, 18.7, 56.2)).status).toBe("fits");
    expect((await fit(57.19, 18.7, 56.2)).status).toBe("tight");
    expect((await fit(52.2, 16.7, 51.2)).status).toBe("tight");
    expect((await fit(52.2, 16.7, 51.2, { wingtip_margin_ft: 0, tail_margin_ft: 0, depth_margin_ft: 0 })).status).toBe("fits");
  });
  it("model name lookup, runway check, catalog", async () => {
    const r = JSON.parse((await toolCall("calculate_aircraft_hangar_tax_and_fit", { aircraft: "Citation Latitude", include_runway_check: true })).j.result.content[0].text);
    expect(r.aircraft.id).toBe("latitude");
    expect(r.runway_check.airports.find((x: any) => x.code === "PBI").comparison).toBe("meets_reference_plus_15pct");
    const c = JSON.parse((await toolCall("calculate_aircraft_hangar_tax_and_fit", {})).j.result.content[0].text);
    expect(c.catalog.length).toBe(10);
    const bad = (await toolCall("calculate_aircraft_hangar_tax_and_fit", { aircraft: "nope" })).j;
    expect(bad.result.isError).toBe(true);
  });
});

describe("Boat tax & slip", () => {
  it("PBC cap thresholds", () => {
    const t = boatTax({ purchase_price: 1, county: "palm_beach" }).cap_threshold;
    expect(t.algebraic_price).toBe(299583.33);
    expect(t.first_cent_rounded_price).toBe(299583.25);
    expect(boatTax({ purchase_price: 299583.25, county: "palm_beach" }).uncapped_total_tax).toBe(18000);
    expect(boatTax({ purchase_price: 299583.24, county: "palm_beach" }).uncapped_total_tax).toBeLessThan(18000);
  });
  it("caps at 18,000 for large yachts", async () => {
    for (const p of [1_000_000, 5_000_000, 15_000_000]) {
      const r = JSON.parse((await toolCall("calculate_fl_boat_tax_and_slip_fit", { purchase_price: p })).j.result.content[0].text).boat_purchase_tax;
      expect(r.total_tax_due).toBe(18000);
      expect(r.cap_applied).toBe(true);
    }
  });
  it("below cap and Broward 2027", async () => {
    const r = JSON.parse((await toolCall("calculate_fl_boat_tax_and_slip_fit", { purchase_price: 100_000 })).j.result.content[0].text).boat_purchase_tax;
    expect(r.total_tax_due).toBe(6025);
    const b = boatTax({ purchase_price: 1_000_000, county: "broward_2027" });
    expect(b.total_tax_due).toBe(18000);
    expect(b.county.max_surtax_per_item).toBe(62.5);
    expect(b.cap_threshold.algebraic_price).toBe(298958.33);
    const small = boatTax({ purchase_price: 3000, county: "broward_2027" });
    expect(small.county_surtax_uncapped).toBe(37.5);
  });
  it("trade-in and nonresident exemption", () => {
    const r = boatTax({ purchase_price: 100_000, trade_in_credit: 150_000, county: "palm_beach" });
    expect(r.net_taxable_price).toBe(0);
    expect(r.total_tax_due).toBe(0);
    expect(boatTax({ purchase_price: 1_000_000, county: "palm_beach", nonresident_removal_exemption: true }).total_tax_due).toBe(18000);
    expect(boatTax({ purchase_price: 1_000_000, county: "palm_beach", nonresident_removal_exemption: true, nonresident_compliance_confirmed: true }).total_tax_due).toBe(0);
  });
  it("dockage tax has no $5k surtax cap", async () => {
    const r = JSON.parse((await toolCall("calculate_fl_boat_tax_and_slip_fit", { monthly_dockage: 10_000 })).j.result.content[0].text).dockage_tax;
    expect(r.monthly_tax).toBe(650);
    expect(r.annual_tax).toBe(7800);
    const b = JSON.parse((await toolCall("calculate_fl_boat_tax_and_slip_fit", { rate_per_foot_per_month: 50, vessel_loa_ft: 72, county: "broward_2027" })).j.result.content[0].text).dockage_tax;
    expect(b.monthly_base_dockage).toBe(3600);
    expect(b.monthly_tax).toBe(261);
  });
  it("slip fit", async () => {
    const fit = async (args: any) => JSON.parse((await toolCall("calculate_fl_boat_tax_and_slip_fit", args)).j.result.content[0].text).slip_fit;
    let f = await fit({ vessel_loa_ft: 72, vessel_beam_ft: 18.5, vessel_draft_ft: 5.2, slip_length_ft: 80, slip_width_ft: 22, slip_depth_mlw_ft: 8 });
    expect(f.status).toBe("fits");
    f = await fit({ vessel_loa_ft: 72, vessel_beam_ft: 18.5, vessel_draft_ft: 5.2, slip_length_ft: 73, slip_width_ft: 22, slip_depth_mlw_ft: 8 });
    expect(f.status).toBe("tight");
    f = await fit({ vessel_loa_ft: 72, vessel_beam_ft: 18.5, vessel_draft_ft: 7, slip_length_ft: 80, slip_width_ft: 22, slip_depth_mlw_ft: 6 });
    expect(f.status).toBe("no_fit");
    expect(f.bottleneck_axis).toBe("under_keel_depth_mlw");
    f = await fit({ vessel_class: "55' Sportfish", slip_length_ft: 60, slip_width_ft: 20, slip_depth_mlw_ft: 7, bridge_clearance_mhw_ft: 29 });
    expect(f.axes.length).toBe(4);
    expect(f.axes[3].status).toBe("tight");
  });
});

describe("Specialist lookup", () => {
  it("routes hangar queries", async () => {
    const r = JSON.parse((await toolCall("lookup_pbc_specialist_resource", { query: "hangar for rent Boca Raton airport" })).j.result.content[0].text);
    expect(r.matches[0].domain).toBe("palmbeachhangars.com");
    expect(r.matches[0].calculator_url).toBe("https://palmbeachhangars.com/hangar-fit-and-cost-calculator/");
    expect(r.related_ios_apps.some((a: any) => a.name === "Jet & Hangar Spec + Tax Calc")).toBe(true);
  });
  it("routes CRE and marine", async () => {
    const a = JSON.parse((await toolCall("lookup_pbc_specialist_resource", { query: "cap rate and amendment 3 assessment" })).j.result.content[0].text);
    expect(a.matches[0].domain).toBe("palmbeachinvestmentsales.com");
    const b = JSON.parse((await toolCall("lookup_pbc_specialist_resource", { query: "boat slip lease" })).j.result.content[0].text);
    expect(b.matches[0].domain).toBe("palmbeachboatslips.com");
  });
  it("fallback when nothing matches", async () => {
    const r = JSON.parse((await toolCall("lookup_pbc_specialist_resource", { query: "zzzz qqqq" })).j.result.content[0].text);
    expect(r.matched).toBe(false);
    expect(r.fallback.url).toBe("https://zacharyvorsteg.com/");
  });
});

describe("MCP protocol", () => {
  it("initialize 2025-03-26", async () => {
    const res = await rpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "t", version: "1" } } });
    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    const j = (await res.json()) as any;
    expect(j.result.protocolVersion).toBe("2025-03-26");
    expect(j.result.capabilities.tools).toBeDefined();
    expect(j.result.capabilities.resources).toBeDefined();
  });
  it("initialize 2024-11-05 and unknown version", async () => {
    let j = (await (await rpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05" } })).json()) as any;
    expect(j.result.protocolVersion).toBe("2024-11-05");
    j = (await (await rpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "1999-01-01" } })).json()) as any;
    expect(j.result.protocolVersion).toBe("2025-03-26");
  });
  it("notifications/initialized -> 202", async () => {
    const res = await rpc({ jsonrpc: "2.0", method: "notifications/initialized" });
    expect(res.status).toBe(202);
  });
  it("ping", async () => {
    const j = (await (await rpc({ jsonrpc: "2.0", id: "p", method: "ping" })).json()) as any;
    expect(j).toEqual({ jsonrpc: "2.0", id: "p", result: {} });
  });
  it("tools/list has the 5 original free tools first, then 4 new tools, all read-only", async () => {
    const j = (await (await rpc({ jsonrpc: "2.0", id: 2, method: "tools/list" })).json()) as any;
    expect(j.result.tools.map((t: any) => t.name)).toEqual([
      "calculate_cre_underwrite", "calculate_fl_amendment3_cap", "calculate_aircraft_hangar_tax_and_fit", "calculate_fl_boat_tax_and_slip_fit", "lookup_pbc_specialist_resource",
      "verify_agent_trust_score", "audit_florida_condo_compliance", "calculate_net30_ar_recovery", "batch_cre_underwrite_and_tax",
    ]);
    for (const t of j.result.tools) expect(t.annotations.readOnlyHint).toBe(true);
  });
  it("resources list/read", async () => {
    const j = (await (await rpc({ jsonrpc: "2.0", id: 3, method: "resources/list" })).json()) as any;
    expect(j.result.resources.length).toBe(3);
    const r = (await (await rpc({ jsonrpc: "2.0", id: 4, method: "resources/read", params: { uri: "portfolio://statutory-rates/fl-pbc-2026-2027" } })).json()) as any;
    const data = JSON.parse(r.result.contents[0].text);
    expect(data.boat_tax_cap.pbc_threshold_first_cent_rounded).toBe(299583.25);
    expect(data.amendment_3.new_non_homestead_cap).toBe(0.05);
    const miss = (await (await rpc({ jsonrpc: "2.0", id: 5, method: "resources/read", params: { uri: "x" } })).json()) as any;
    expect(miss.error.code).toBe(-32002);
  });
  it("errors: unknown method, unknown tool, parse error, batch", async () => {
    let j = (await (await rpc({ jsonrpc: "2.0", id: 1, method: "nope" })).json()) as any;
    expect(j.error.code).toBe(-32601);
    j = (await toolCall("no_such_tool", {})).j;
    expect(j.error.code).toBe(-32602);
    const bad = await call("/mcp", { method: "POST", headers: { "content-type": "application/json" }, body: "{bad" });
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as any).error.code).toBe(-32700);
    const batch = (await (await rpc([{ jsonrpc: "2.0", id: 1, method: "ping" }, { jsonrpc: "2.0", method: "notifications/initialized" }])).json()) as any;
    expect(batch.length).toBe(1);
  });
  it("GET /mcp info and DELETE 405", async () => {
    const res = await call("/mcp");
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).status).toBe("ok");
    expect((await call("/mcp", { method: "DELETE" })).status).toBe(405);
  });
});

describe("HTTP discovery, REST, CORS", () => {
  it("landing, manifest, openapi, llms, health", async () => {
    const root = await call("/");
    expect(root.status).toBe(200);
    expect(await root.text()).toContain("https://mcp.zachvorsteg.com/mcp");
    for (const p of ["/.well-known/mcp.json", "/openapi.json"]) {
      const r = await call(p);
      expect(r.status).toBe(200);
      expect(r.headers.get("access-control-allow-origin")).toBe("*");
      expect(r.headers.get("cache-control")).toContain("max-age");
      JSON.parse(await r.text());
    }
    const oa = (await (await call("/openapi.json")).json()) as any;
    expect(oa.openapi).toBe("3.1.0");
    expect(Object.keys(oa.paths).length).toBe(10);
    expect((await call("/llms.txt")).status).toBe(200);
    expect(await (await call("/health")).json()).toMatchObject({ status: "ok", version: "1.1.0", protocol: "2025-03-26", tools: 9 });
    expect((await call("/missing")).status).toBe(404);
  });
  it("served discovery, metadata and tool descriptions omit retired vorstegsoftware.com hosts", async () => {
    const paths = ["/", "/llms.txt", "/openapi.json", "/.well-known/mcp.json", "/.well-known/x402", "/health", "/api/tools"];
    const bodies = await Promise.all(paths.map(async (p) => (await call(p)).text()));
    const tools = JSON.stringify(await (await rpc({ jsonrpc: "2.0", id: 1, method: "tools/list" })).json());
    const resources = JSON.stringify(await (await rpc({ jsonrpc: "2.0", id: 2, method: "resources/list" })).json());
    const directory = JSON.stringify(await (await rpc({ jsonrpc: "2.0", id: 3, method: "resources/read", params: { uri: "portfolio://directory" } })).json());
    const all = [...bodies, tools, resources, directory].join("\n").toLowerCase();
    expect(all).not.toContain("vorstegsoftware.com");
    expect(all).toContain("https://mcp.zachvorsteg.com/mcp");
    expect(all).toContain("https://zacharyvorsteg.com");
    const condo = JSON.parse(((await (await rpc({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "audit_florida_condo_compliance", arguments: { unit_count: 48, habitable_stories: 6, year_built: 1984, coastal_within_3_miles: true, has_website: false, sirs_completed: false, milestone_completed: false } } })).json()) as any).result.content[0].text);
    expect(condo._attribution.specialist_url).toBe("https://customlab.ai/");
    expect(condo._attribution.canonical_url).toBe("https://zacharyvorsteg.com");
    expect(JSON.stringify(condo).toLowerCase()).not.toContain("vorstegsoftware.com");
  });
  it("CORS preflight", async () => {
    const r = await call("/mcp", { method: "OPTIONS", headers: { origin: "https://example.com", "access-control-request-method": "POST" } });
    expect(r.status).toBe(204);
    expect(r.headers.get("access-control-allow-origin")).toBe("*");
    expect(r.headers.get("access-control-allow-headers")).toContain("MCP-Protocol-Version");
  });
  it("REST parity with MCP", async () => {
    const args = { purchase_price: 299583.25, county: "palm_beach", monthly_dockage: 5000 };
    const rest = await call("/api/tools/calculate_fl_boat_tax_and_slip_fit", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(args) });
    expect(rest.status).toBe(200);
    const rj = await rest.json();
    const m = JSON.parse((await toolCall("calculate_fl_boat_tax_and_slip_fit", args)).j.result.content[0].text);
    expect(rj).toEqual(m);
    const get = await call("/api/tools/calculate_fl_boat_tax_and_slip_fit?purchase_price=299583.25");
    expect(((await get.json()) as any).boat_purchase_tax.total_tax_due).toBe(18000);
    expect((await call("/api/tools/nope", { method: "POST", body: "{}" })).status).toBe(404);
    const badArgs = await call("/api/tools/calculate_cre_underwrite", { method: "POST", body: "{}" });
    expect(badArgs.status).toBe(400);
  });
  it("no private aircraft identifiers anywhere (hash comparison, no literals stored)", async () => {
    const bodies = await Promise.all(["/", "/llms.txt", "/openapi.json", "/.well-known/mcp.json"].map(async (p) => (await call(p)).text()));
    const tools = JSON.stringify(await (await rpc({ jsonrpc: "2.0", id: 1, method: "tools/list" })).json());
    const res = JSON.stringify(await (await rpc({ jsonrpc: "2.0", id: 1, method: "resources/read", params: { uri: "portfolio://aircraft-oem-specs" } })).json());
    const all = [...bodies, tools, res].join("\n").toUpperCase();
    const tokens = all.split(/[^A-Z0-9-]+/).filter(Boolean);
    const grams = new Set<string>();
    for (let i = 0; i < tokens.length; i++) {
      grams.add(tokens[i]);
      if (i + 1 < tokens.length) grams.add(tokens[i] + " " + tokens[i + 1]);
    }
    const hashes = new Set<string>();
    for (const g of grams) {
      const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(g));
      hashes.add([...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join(""));
    }
    for (const h of PRIVATE_HASHES) expect(hashes.has(h)).toBe(false);
  });
});
