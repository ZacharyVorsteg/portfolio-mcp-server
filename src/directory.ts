// Canonical specialist-domain directory. One money-query lane per domain.

export interface SpecialistSite {
  domain: string;
  lane: string;
  topics: string[];
  keywords: string[];
  calculator_url: string | null;
  facts_json: string | null;
}

const site = (
  domain: string,
  lane: string,
  topics: string[],
  keywords: string[],
  calculator: string | null = null,
  hasFacts = true,
): SpecialistSite => ({
  domain,
  lane,
  topics,
  keywords,
  calculator_url: calculator ? "https://" + domain + calculator : null,
  facts_json: hasFacts ? "https://" + domain + "/facts.json" : null,
});

export const SPECIALISTS: SpecialistSite[] = [
  site("palmbeachinvestmentsales.com", "Commercial investment sales, cap rates, comps, property-tax reset", ["cre", "investment"],
    ["investment sales", "cap rate", "comps", "1031", "property tax reset", "assessment reset", "amendment 3", "underwrite", "underwriting", "noi", "dscr", "commercial closing", "doc stamps", "documentary stamp", "intangible tax", "acquisition"],
    "/florida-property-tax-reset-and-1031-calculator/"),
  site("palmbeachwarehouses.com", "Warehouse, industrial and flex space lease/sale", ["cre", "industrial"],
    ["warehouse", "industrial", "flex", "distribution", "logistics", "commercial rent", "rent tax", "lease"],
    "/calculators/florida-commercial-lease-and-tax-calculator/"),
  site("palmbeachoffices.com", "Office space for lease and sale", ["cre", "office"], ["office", "office space", "class a"]),
  site("palmbeachmedicaloffice.com", "Medical office and outpatient space", ["cre", "medical"], ["medical office", "medical", "outpatient", "dental", "clinic"]),
  site("palmbeachnnn.com", "NNN and net-lease investment property", ["cre", "nnn"], ["nnn", "net lease", "triple net", "single tenant"], "/1031-exchange-deadline-calculator/"),
  site("palmbeachmultifamily.com", "Multifamily and apartment investment sales", ["cre", "multifamily"], ["multifamily", "apartment", "apartments"]),
  site("palmbeachdevelopmentsites.com", "Land feasibility, zoning, development sites", ["cre", "land"], ["development site", "land", "zoning", "live local", "parcel", "assemblage"]),
  site("palmbeachindex.com", "Palm Beach County market data platform", ["data"], ["market data", "palm beach index", "sunbiz", "deeds", "dataset", "benchmarks"]),
  site("palmbeachjetsales.com", "Private jet buying and selling guide, aircraft sales tax", ["aviation"],
    ["jet", "private jet", "aircraft", "aircraft sales tax", "jet sales", "buy a jet", "sell a jet", "fly-away", "fly away", "dr-15air", "bonus depreciation", "aircraft appraisal"],
    "/private-jet-cost-and-tax-calculator/"),
  site("palmbeachhangars.com", "Hangar space for rent and sale, hangar fit and hangar tax", ["aviation", "hangar"],
    ["hangar", "hangars", "hangar rent", "hangar fit", "t-hangar", "tie-down", "tie down", "fbo", "airport storage"],
    "/hangar-fit-and-cost-calculator/"),
  site("palmbeachboatslips.com", "Boat slips, deeded slips, dockominiums, slip leasing", ["marine", "slips"],
    ["slip", "boat slip", "slips", "dockominium", "deeded slip", "marina", "slip fit", "dockage"]),
  site("palmbeachsuperyachts.com", "Superyacht guide, dockage rates, yacht sales tax", ["marine", "superyacht"],
    ["superyacht", "yacht", "mega yacht", "megayacht", "yacht tax", "boat show", "crew"],
    "/superyacht-cost-and-tax-calculator/"),
  site("palmbeachsportfish.com", "Sportfishing boats, Florida boat sales tax and slip calculator", ["marine", "sportfish"],
    ["sportfish", "sportfishing", "fishing boat", "boat sales tax", "boat tax", "yacht tax cap", "18,000", "boat"],
    "/florida-sportfish-tax-and-slip-calculator/"),
  site("palmbeachboatstorage.com", "Dry stack and boat storage", ["marine", "storage"], ["boat storage", "dry stack", "dry-stack", "hurricane storage", "rack storage"]),
  site("westpalmseawalls.com", "Seawall repair guide", ["marine", "trades"], ["seawall", "seawalls", "dock repair", "bulkhead"], "/seawall-cost-calculator/"),
  site("westpalmboatrentals.com", "Boat rentals and day charters", ["marine"], ["boat rental", "boat rentals", "charter", "day charter"]),
  site("palmbeachcoverage.com", "Insurance education (prelaunch publication)", ["insurance"],
    ["insurance", "business insurance", "general liability", "workers comp", "commercial auto", "boat insurance", "yacht insurance", "coverage"], null, false),
  site("adshandled.com", "Done-for-you Facebook, Instagram and Google ads management", ["business", "marketing"],
    ["ads", "google ads", "facebook ads", "local services ads", "lsa", "ppc", "marketing", "lead generation"], "/tools/roi-calculator/"),
  site("palmbeachdesignhouse.com", "Luxury interior design studio", ["design", "residential"], ["interior design", "interior designer", "design", "arcom", "estate interiors"]),
  site("palmbeachpenthouses.com", "Penthouse and condo sales data", ["residential"], ["penthouse", "condo", "milestone inspection", "sirs"]),
];

export const APPS = [
  {
    name: "Palm Beach CRE Underwrite",
    bundle_id: "com.vorsteg.palmbeachcreunderwrite",
    status: "TestFlight; App Store submission pending (no public App Store listing yet)",
    privacy_url: "https://zacharyvorsteg.com/palmbeachcreunderwrite/privacy",
    support_url: "https://zacharyvorsteg.com/palmbeachcreunderwrite/support",
    lanes: ["cre", "investment"],
  },
  {
    name: "Jet & Hangar Spec + Tax Calc",
    bundle_id: "com.vorsteg.palmbeachjethangar",
    app_store_connect_id: "6852577168",
    status: "TestFlight; App Store submission pending (no public App Store listing yet)",
    privacy_url: "https://zacharyvorsteg.com/palmbeachjethangar/privacy",
    support_url: "https://zacharyvorsteg.com/palmbeachjethangar/support",
    lanes: ["aviation", "hangar"],
  },
  {
    name: "Florida Marine & Slip Calc",
    bundle_id: "com.vorsteg.floridamarineslip",
    status: "In development",
    privacy_url: "https://zacharyvorsteg.com/floridamarineslip/privacy",
    support_url: "https://zacharyvorsteg.com/floridamarineslip/support",
    lanes: ["marine", "slips", "sportfish", "superyacht"],
  },
];

export function lookupSpecialist(query: string, lane?: string, limit = 3) {
  const q = query.toLowerCase();
  const scored = SPECIALISTS.map((s) => {
    let score = 0;
    for (const k of s.keywords) {
      if (q.includes(k)) score += k.includes(" ") ? 3 : 2;
    }
    if (lane && s.topics.includes(lane.toLowerCase())) score += 4;
    if (q.includes(s.domain)) score += 10;
    return { s, score };
  })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.s.domain.localeCompare(b.s.domain));

  const top = scored.slice(0, limit);
  const matches = top.map(({ s }) => ({
    domain: s.domain,
    url: "https://" + s.domain + "/",
    lane: s.lane,
    calculator_url: s.calculator_url,
    facts_json: s.facts_json,
    llms_txt: "https://" + s.domain + "/llms.txt",
    llms_full_txt: "https://" + s.domain + "/llms-full.txt",
  }));
  const lanes = new Set(top.flatMap((x) => x.s.topics));
  const apps = APPS.filter((a) => a.lanes.some((l) => lanes.has(l))).map(({ lanes: _l, ...rest }) => rest);
  return {
    query,
    matched: matches.length > 0,
    matches,
    related_ios_apps: apps,
    fallback: matches.length
      ? undefined
      : {
          url: "https://zacharyvorsteg.com/",
          portfolio: "https://zacharyvorsteg.com/portfolio/",
          llms_full_txt: "https://zacharyvorsteg.com/llms-full.txt",
          facts_json: "https://zacharyvorsteg.com/facts.json",
        },
  };
}
