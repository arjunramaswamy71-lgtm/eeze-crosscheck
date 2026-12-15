import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { config } from "../config.ts";

interface Fact { start?: string; end: string; val: number; form: string; filed: string }
type Facts = Record<string, { units: Record<string, Fact[]> }>;

async function get(url: string) {
  if (!config.secEmail) throw new Error("SEC EDGAR asks callers to identify themselves. Add your email in the extension settings (it only goes to the SEC).");
  const r = await fetch(url, { headers: { "user-agent": `EEZE Crosscheck ${config.secEmail}`, accept: "application/json" } });
  if (!r.ok) throw new Error(`SEC EDGAR returned ${r.status} for ${url.split("/").pop()}.`);
  return r.json() as Promise<any>;
}
async function cached(name: string, url: string, days: number) {
  const f = join(config.stateDir, name);
  if (existsSync(f) && Date.now() - statSync(f).mtimeMs < days * 86_400_000) return JSON.parse(readFileSync(f, "utf8"));
  const j = await get(url);
  writeFileSync(f, JSON.stringify(j));
  return j;
}

// [line, tags in order of preference, sum or point in time]
const FLOWS: Record<string, string[]> = {
  netIncome: ["NetIncomeLoss", "ProfitLoss"],
  operatingIncome: ["OperatingIncomeLoss"],
  operatingCashFlow: ["NetCashProvidedByUsedInOperatingActivities", "NetCashProvidedByUsedInOperatingActivitiesContinuingOperations"],
  capex: ["PaymentsToAcquirePropertyPlantAndEquipment", "PaymentsToAcquireProductiveAssets"],
  stockCompensation: ["ShareBasedCompensation"],
};
// Brokers and banks tag only part of revenue as customer contracts, so the largest figure is the total.
const REVENUE = ["Revenues", "RevenuesNetOfInterestExpense", "RevenueFromContractWithCustomerExcludingAssessedTax", "SalesRevenueNet"];
const POINTS: Record<string, string[]> = {
  cash: ["CashAndCashEquivalentsAtCarryingValue"],
  longTermDebt: ["LongTermDebtNoncurrent", "LongTermDebt"],
  equity: ["StockholdersEquity"],
};

const days = (f: Fact) => (Date.parse(f.end) - Date.parse(f.start!)) / 86_400_000;
const usd = (facts: Facts, tag: string) => (facts[tag]?.units.USD ?? []).filter((f) => /^10-[KQ]/.test(f.form));
/** Later filings restate earlier periods, so the newest filing wins. */
const newest = (a: Fact[], key: (f: Fact) => string) => {
  const m = new Map<string, Fact>();
  for (const f of a) if (!m.has(key(f)) || m.get(key(f))!.filed <= f.filed) m.set(key(f), f);
  return m;
};

function flow(facts: Facts, tag: string) {
  const all = [...newest(usd(facts, tag).filter((f) => f.start), (f) => `${f.start}|${f.end}`).values()];
  const annual: Record<string, number> = {};
  for (const f of all) if (days(f) > 340 && days(f) < 380) annual[f.end] = f.val;
  const lastYear = Object.keys(annual).sort().pop();
  let trailing: { end: string; value: number } | null = null;
  if (lastYear) {
    const near = (a: string, b: string, yearsApart: number) => Math.abs((Date.parse(a) - Date.parse(b)) / 86_400_000 - 365 * yearsApart) < 12;
    const ytd = all.filter((f) => days(f) < 300 && near(f.start!, lastYear, 0)).sort((a, b) => a.end.localeCompare(b.end)).pop();
    const prior = ytd && all.find((f) => near(ytd.start!, f.start!, 1) && near(ytd.end, f.end, 1));
    if (ytd && prior) trailing = { end: ytd.end, value: annual[lastYear] + ytd.val - prior.val };
  }
  return { annual, trailing };
}

export function extract(raw: any) {
  const facts: Facts = raw.facts["us-gaap"] ?? {};
  const annual: Record<string, Record<string, number>> = {};
  const trailing: Record<string, number> = {};
  let trailingEnd: string | null = null;
  const ttm: Record<string, { end: string; value: number }> = {};
  const put = (line: string, tags: string[], largest: boolean) => {
    for (const tag of tags) {
      const f = flow(facts, tag);
      for (const [end, v] of Object.entries(f.annual)) {
        const row = (annual[end] ??= {});
        if (row[line] === undefined || (largest && v > row[line])) row[line] = v;
      }
      if (f.trailing && (!ttm[line] || f.trailing.end > ttm[line].end || (largest && f.trailing.end === ttm[line].end && f.trailing.value > ttm[line].value))) ttm[line] = f.trailing;
    }
  };
  put("revenue", REVENUE, true);
  for (const [line, tags] of Object.entries(FLOWS)) put(line, tags, false);
  trailingEnd = Object.values(ttm).map((t) => t.end).sort().pop() ?? null;
  for (const [line, t] of Object.entries(ttm)) if (t.end === trailingEnd) trailing[line] = t.value;

  const balance: Record<string, { asOf: string; value: number }> = {};
  for (const [line, tags] of Object.entries(POINTS)) for (const tag of tags) {
    const f = [...newest(usd(facts, tag), (x) => x.end).values()].sort((a, b) => a.end.localeCompare(b.end)).pop();
    if (f && (!balance[line] || f.end > balance[line].asOf)) balance[line] = { asOf: f.end, value: f.val };
  }
  const latestShares = (list: Fact[] = []) => [...list].sort((a, b) => a.end.localeCompare(b.end) || a.filed.localeCompare(b.filed)).pop();
  const diluted = latestShares(facts.WeightedAverageNumberOfDilutedSharesOutstanding?.units.shares);
  if (diluted) balance.dilutedShares = { asOf: diluted.end, value: diluted.val };

  const years = Object.entries(annual).filter(([, r]) => r.revenue !== undefined || r.netIncome !== undefined).sort(([a], [b]) => a.localeCompare(b)).slice(-5).map(([end, r]) => ({ yearEnd: end, ...r }));
  return { company: raw.entityName, annual: years, trailingTwelveMonths: trailingEnd ? { end: trailingEnd, ...trailing } : null, latest: balance };
}

export async function financials(ticker: string) {
  const t = ticker.trim().toUpperCase().replace(".", "-");
  if (!/^[A-Z0-9-]{1,10}$/.test(t)) throw new Error("That doesn't look like a ticker.");
  const index = await cached("sec-tickers.json", "https://www.sec.gov/files/company_tickers.json", 7);
  const hit: any = Object.values(index).find((c: any) => c.ticker === t);
  if (!hit) throw new Error(`${t} isn't in the SEC list. It covers US-listed filers only.`);
  const cik = String(hit.cik_str).padStart(10, "0");
  const data = extract(await cached(`sec-${cik}.json`, `https://data.sec.gov/api/xbrl/companyfacts/CIK${cik}.json`, 1));
  if (!data.annual.length) throw new Error(`${t} has no US GAAP annual figures on EDGAR (foreign filers often use other forms).`);
  return { ticker: t, ...data, source: `https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=${cik}&type=10-K` };
}
