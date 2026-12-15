const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
const quantile = (sorted: number[], p: number) => {
  const k = (sorted.length - 1) * p, f = Math.floor(k);
  return sorted[f] + (sorted[Math.min(f + 1, sorted.length - 1)] - sorted[f]) * (k - f);
};

export interface CompsInput { metric: number; basis: "equity" | "enterprise"; peers: { name: string; multiple: number }[]; netCash: number; shares: number; price?: number }
export function comps(i: CompsInput) {
  if (i.shares <= 0) throw new Error("Shares must be above zero.");
  if (i.metric <= 0) throw new Error("The metric must be above zero, because multiples don't work on a loss.");
  const used = i.peers.filter((p) => p.multiple > 0);
  if (used.length < 2) throw new Error("Comparables need at least two peers with a positive multiple.");
  const m = used.map((p) => p.multiple).sort((a, b) => a - b);
  const value = (x: number) => (x * i.metric + (i.basis === "enterprise" ? i.netCash : 0)) / i.shares;
  const row = (p: number) => ({ multiple: quantile(m, p), perShare: value(quantile(m, p)) });
  const own = i.price ? (i.price * i.shares - (i.basis === "enterprise" ? i.netCash : 0)) / i.metric : null;
  return { low: row(0.25), median: row(0.5), high: row(0.75), ownMultiple: own, dropped: i.peers.filter((p) => p.multiple <= 0).map((p) => p.name) };
}

export interface Holding { ticker: string; value: number; cost?: number; sector?: string; beta?: number; target?: number }
export function portfolio(holdings: Holding[]) {
  if (holdings.some((h) => h.value < 0)) throw new Error("Short positions aren't supported.");
  const total = sum(holdings.map((h) => h.value));
  if (total <= 0) throw new Error("The portfolio needs a positive total value.");
  const rows = holdings.map((h) => ({ ticker: h.ticker, value: h.value, weight: h.value / total, gain: h.cost ? h.value / h.cost - 1 : null })).sort((a, b) => b.value - a.value);
  const sectors: Record<string, number> = {};
  for (const h of holdings) sectors[h.sector ?? "Unlabelled"] = (sectors[h.sector ?? "Unlabelled"] ?? 0) + h.value / total;
  const hhi = sum(rows.map((r) => r.weight ** 2));
  const betas = holdings.filter((h) => h.beta !== undefined);
  const covered = sum(betas.map((h) => h.value));
  const targets = holdings.filter((h) => h.target !== undefined);
  let rebalance = null;
  if (targets.length) {
    const t = sum(targets.map((h) => h.target!));
    if (targets.length !== holdings.length || Math.abs(t - 1) > 0.005) throw new Error(`Targets must be set for every holding and add up to 1.00 (now ${t.toFixed(2)}).`);
    rebalance = holdings.map((h) => ({ ticker: h.ticker, change: h.target! * total - h.value }));
  }
  const flags = [
    ...rows.filter((r) => r.weight > 0.25).map((r) => `${r.ticker} is ${(r.weight * 100).toFixed(0)}% of the portfolio.`),
    ...Object.entries(sectors).filter(([s, w]) => s !== "Unlabelled" && w > 0.4).map(([s, w]) => `${s} is ${(w * 100).toFixed(0)}% of the portfolio.`),
  ];
  return { total, rows, sectors, concentration: { hhi, effectiveHoldings: 1 / hhi }, beta: covered ? { value: sum(betas.map((h) => h.value * h.beta!)) / covered, coverage: covered / total } : null, rebalance, flags };
}

export interface BudgetInput { income: number; items: { name: string; amount: number; type: "need" | "want" | "saving" | "debt" }[]; goal?: { target: number; saved: number; monthly?: number; annualReturn?: number } }
export function budget(i: BudgetInput) {
  if (i.income <= 0) throw new Error("Income must be above zero.");
  const by = { need: 0, want: 0, saving: 0, debt: 0 };
  for (const x of i.items) by[x.type] += x.amount;
  const spent = sum(Object.values(by)), left = i.income - spent;
  let goal = null;
  if (i.goal) {
    const monthly = i.goal.monthly ?? by.saving + Math.max(0, left);
    const r = (1 + (i.goal.annualReturn ?? 0)) ** (1 / 12) - 1;
    let balance = i.goal.saved, months = 0;
    while (balance < i.goal.target && months < 1200) { balance = balance * (1 + r) + monthly; months++; }
    goal = { monthly, months: balance >= i.goal.target ? months : null };
  }
  return { income: i.income, totals: by, shares: Object.fromEntries(Object.entries(by).map(([k, v]) => [k, v / i.income])), left, goal, flags: left < 0 ? [`Spending is ${(-left).toFixed(2)} over income each month.`] : [] };
}
