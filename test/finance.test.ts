import assert from "node:assert/strict";
import { test } from "node:test";
import { dcf, impliedGrowthShift, monteCarlo, sensitivity, validate, type DcfInput } from "../src/finance/dcf.ts";
import { extract } from "../src/finance/sec.ts";
import { budget, comps, portfolio } from "../src/finance/simple.ts";

const near = (a: number, b: number, tol = 1e-6) => assert.ok(Math.abs(a - b) < tol * Math.max(1, Math.abs(b)), `${a} vs ${b}`);
const base: DcfInput = { revenue: 1000, growth: [0.2, 0.15, 0.1, 0.08, 0.05], operatingMargin: [0.2, 0.22, 0.25], taxRate: 0.21, salesToCapital: 2, wacc: 0.1, terminalGrowth: 0.03, netCash: 100, shares: 100, price: 30 };

test("a steady company matches the perpetuity formula", () => {
  const g = 0.03, m = 0.2 * 0.75, s = 1.5;
  const i: DcfInput = { revenue: 1000, growth: Array(7).fill(g), operatingMargin: [0.2], taxRate: 0.25, salesToCapital: s, wacc: 0.09, terminalGrowth: g, terminalRoic: (1 + g) * s * m, netCash: 0, shares: 1, midYear: false };
  const firstFcf = 1000 * (1 + g) * m - (1000 * g) / s;
  near(dcf(i).perShare, firstFcf / (0.09 - g));
  near(dcf({ ...i, growth: [g] }).perShare, dcf(i).perShare);
});
test("year one by hand", () => {
  const y = dcf(base).years[0];
  near(y.revenue, 1200); near(y.nopat, 189.6); near(y.reinvestment, 100); near(y.fcf, 89.6); near(y.presentValue, 89.6 / Math.sqrt(1.1));
});
test("implied growth reproduces the price", () => {
  const s = impliedGrowthShift(base)!;
  near(dcf({ ...base, growth: base.growth.map((g) => g + s) }).perShare, 30, 1e-5);
});
test("sensitivity centre is the base case and value falls as the discount rate rises", () => {
  const t = sensitivity(base);
  near(t.perShare[2][2]!, dcf(base).perShare);
  assert.ok(t.perShare[0][2]! > t.perShare[4][2]!);
});
test("sensitivity changes only the discount rate, not the terminal return on capital", () => {
  const i = { ...base, price: undefined };
  near(sensitivity(i).perShare[4][2]!, dcf({ ...i, wacc: 0.12, terminalRoic: 0.1 }).perShare);
  near(sensitivity(i).perShare[4][2]!, 24.769723, 1e-6);
});
test("Monte Carlo repeats exactly and is centred near the base case", () => {
  const a = monteCarlo(base);
  assert.deepEqual(a, monteCarlo(base));
  assert.ok(a.p10 < a.median && a.median < a.p90);
  near(a.median, dcf(base).perShare, 0.05);
});
test("bad DCF inputs are refused", () => {
  assert.throws(() => validate({ ...base, wacc: 0.02 }), /higher than terminal/);
  assert.throws(() => validate({ ...base, growth: [12] }), /decimals/);
});
test("comps", () => {
  const r = comps({ metric: 50, basis: "enterprise", peers: [{ name: "A", multiple: 10 }, { name: "B", multiple: 20 }, { name: "C", multiple: 30 }, { name: "D", multiple: -4 }], netCash: 100, shares: 10, price: 110 });
  near(r.median.perShare, 110); near(r.low.multiple, 15); near(r.ownMultiple!, 20); assert.deepEqual(r.dropped, ["D"]);
});
test("portfolio", () => {
  const r = portfolio([{ ticker: "A", value: 600, cost: 500, sector: "Tech", beta: 1.5, target: 0.5 }, { ticker: "B", value: 400, sector: "Health", beta: 0.5, target: 0.5 }]);
  near(r.concentration.hhi, 0.52); near(r.beta!.value, 1.1); near(r.rows[0].gain!, 0.2);
  assert.deepEqual(r.rebalance, [{ ticker: "A", change: -100 }, { ticker: "B", change: 100 }]);
  assert.throws(() => portfolio([{ ticker: "A", value: 1, target: 0.4 }]), /add up/);
});
test("budget", () => {
  const r = budget({ income: 1000, items: [{ name: "rent", amount: 600, type: "need" }, { name: "fun", amount: 100, type: "want" }, { name: "save", amount: 200, type: "saving" }], goal: { target: 1000, saved: 100 } });
  assert.equal(r.left, 100); assert.equal(r.goal!.months, 3);
});
test("SEC parsing: totals beat partial revenue, restatements win, trailing year adds up", () => {
  const f = (start: string, end: string, val: number, form: string, filed: string) => ({ start, end, val, form, filed });
  const raw = { entityName: "Test Broker", facts: { "us-gaap": {
    Revenues: { units: { USD: [
      f("2024-01-01", "2024-12-31", 290, "10-K", "2025-02-01"), f("2024-01-01", "2024-12-31", 295, "10-K", "2026-02-01"),
      f("2025-01-01", "2025-12-31", 400, "10-K", "2026-02-01"),
      f("2025-01-01", "2025-09-30", 280, "10-Q", "2025-11-01"), f("2026-01-01", "2026-09-30", 350, "10-Q", "2026-11-01"), f("2026-07-01", "2026-09-30", 130, "10-Q", "2026-11-01"),
    ] } },
    RevenueFromContractWithCustomerExcludingAssessedTax: { units: { USD: [f("2025-01-01", "2025-12-31", 250, "10-K", "2026-02-01")] } },
    CashAndCashEquivalentsAtCarryingValue: { units: { USD: [{ end: "2026-09-30", val: 90, form: "10-Q", filed: "2026-11-01" }] } },
  } } };
  const r = extract(raw) as any;
  assert.deepEqual(r.annual, [{ yearEnd: "2024-12-31", revenue: 295 }, { yearEnd: "2025-12-31", revenue: 400 }]);
  assert.deepEqual(r.trailingTwelveMonths, { end: "2026-09-30", revenue: 470 });
  assert.equal(r.latest.cash.value, 90);
});
