export interface DcfInput {
  revenue: number;
  growth: number[];
  operatingMargin: number[];
  taxRate: number;
  salesToCapital: number;
  wacc: number;
  terminalGrowth: number;
  terminalRoic?: number;
  netCash: number;
  shares: number;
  price?: number;
  midYear?: boolean;
}

const at = (a: number[], i: number) => a[Math.min(i, a.length - 1)];

export function validate(i: DcfInput) {
  const bad = (m: string): never => { throw new Error(m); };
  if (!i.growth.length || !i.operatingMargin.length) bad("Growth and operating margin each need at least one year.");
  if (i.revenue <= 0 || i.shares <= 0 || i.salesToCapital <= 0) bad("Revenue, shares and sales-to-capital must be above zero.");
  const rates = [...i.growth, ...i.operatingMargin, i.taxRate, i.wacc, i.terminalGrowth, i.terminalRoic ?? 0];
  if (rates.some((r) => Math.abs(r) > 3)) bad("Rates are decimals: write 12% as 0.12.");
  if (i.wacc <= i.terminalGrowth) bad("The discount rate must be higher than terminal growth.");
  if ((i.terminalRoic ?? i.wacc) <= i.terminalGrowth) bad("Terminal return on capital must be higher than terminal growth.");
}

export function dcf(i: DcfInput) {
  const years = [];
  let revenue = i.revenue, pv = 0;
  for (let y = 0; y < i.growth.length; y++) {
    const before = revenue;
    revenue *= 1 + i.growth[y];
    const ebit = revenue * at(i.operatingMargin, y);
    const nopat = ebit - Math.max(0, ebit) * i.taxRate;
    const reinvestment = (revenue - before) / i.salesToCapital;
    const fcf = nopat - reinvestment;
    const discount = (1 + i.wacc) ** -(y + (i.midYear === false ? 1 : 0.5));
    pv += fcf * discount;
    years.push({ year: y + 1, revenue, ebit, nopat, reinvestment, fcf, presentValue: fcf * discount });
  }
  const n = i.growth.length, g = i.terminalGrowth;
  const finalEbit = revenue * (1 + g) * at(i.operatingMargin, n - 1);
  const finalNopat = finalEbit - Math.max(0, finalEbit) * i.taxRate;
  // Growth has to be paid for: reinvest g / ROIC of profit forever.
  const finalFcf = finalNopat * (1 - g / (i.terminalRoic ?? i.wacc));
  const terminalValue = finalFcf / (i.wacc - g);
  const terminalPv = terminalValue * (1 + i.wacc) ** -(i.midYear === false ? n : n - 0.5);
  const enterpriseValue = pv + terminalPv;
  const equityValue = enterpriseValue + i.netCash;
  return { years, terminalValue, terminalPv, enterpriseValue, equityValue, perShare: equityValue / i.shares, terminalShare: terminalPv / enterpriseValue };
}

export function sensitivity(i: DcfInput) {
  const waccs = [-0.02, -0.01, 0, 0.01, 0.02].map((d) => i.wacc + d);
  const growths = [-0.01, -0.005, 0, 0.005, 0.01].map((d) => i.terminalGrowth + d);
  // Held at the base case, so each step changes only what the axis says.
  const terminalRoic = i.terminalRoic ?? i.wacc;
  return {
    heldFixed: { terminalRoic }, wacc: waccs, terminalGrowth: growths,
    perShare: waccs.map((wacc) => growths.map((terminalGrowth) => {
      const c = { ...i, wacc, terminalGrowth, terminalRoic };
      try { validate(c); } catch { return null; }
      return dcf(c).perShare;
    })),
  };
}

/** Growth added to every forecast year that makes the model match the market price. */
export function impliedGrowthShift(i: DcfInput): number | null {
  if (!i.price) return null;
  const f = (s: number) => dcf({ ...i, growth: i.growth.map((g) => g + s) }).perShare - i.price!;
  // Scan first: value isn't always monotonic in growth when margins are thin. Take the crossing nearest zero shift.
  const roots: number[] = [];
  const floor = Math.max(-0.5, -0.95 - Math.min(...i.growth));
  const step = 0.01;
  for (let a = floor; a < 1; a += step) {
    let lo = a, hi = a + step;
    if (f(lo) * f(hi) > 0) continue;
    for (let k = 0; k < 60; k++) { const m = (lo + hi) / 2; if (f(lo) * f(m) <= 0) hi = m; else lo = m; }
    roots.push((lo + hi) / 2);
  }
  return roots.length ? roots.reduce((a, b) => (Math.abs(b) < Math.abs(a) ? b : a)) : null;
}

function rng(seed: number) {
  let s = seed >>> 0;
  const u = () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32; };
  return () => Math.sqrt(-2 * Math.log(1 - u())) * Math.cos(2 * Math.PI * u());
}

export function monteCarlo(i: DcfInput, sd = { growth: 0.04, margin: 0.03, wacc: 0.01 }, runs = 10_000, seed = 7) {
  const z = rng(seed), out: number[] = [], terminalRoic = i.terminalRoic ?? i.wacc;
  while (out.length < runs) {
    const dg = z() * sd.growth, dm = z() * sd.margin;
    // Keep a one-point gap so a draw can't send the terminal value to infinity.
    const wacc = Math.max(i.wacc + z() * sd.wacc, i.terminalGrowth + 0.01);
    out.push(dcf({ ...i, wacc, terminalRoic, growth: i.growth.map((g) => Math.max(g + dg, -0.95)), operatingMargin: i.operatingMargin.map((m) => m + dm) }).perShare);
  }
  out.sort((a, b) => a - b);
  const q = (p: number) => out[Math.floor(p * (runs - 1))];
  return { runs, seed, method: "Independent normal draws. One growth shock and one margin shock apply to every forecast year, plus one discount-rate shock. The spreads are assumptions, not measured, and terminal ROIC is held fixed.", assumedSpread: sd, p10: q(0.1), p25: q(0.25), median: q(0.5), p75: q(0.75), p90: q(0.9), chanceAbovePrice: i.price ? out.filter((v) => v > i.price!).length / runs : null };
}

export function warnings(i: DcfInput, r: ReturnType<typeof dcf>) {
  const w: string[] = [];
  if (r.terminalShare > 0.75) w.push(`${Math.round(r.terminalShare * 100)}% of the value sits after the forecast, so small terminal changes move it a lot.`);
  if (i.terminalGrowth > 0.04) w.push("Terminal growth above 4% means outgrowing the economy forever.");
  if ((i.terminalRoic ?? i.wacc) > i.wacc + 0.1) w.push("Terminal return on capital is far above the discount rate, which assumes the advantage never fades.");
  if (i.wacc < 0.06) w.push("A discount rate under 6% is low for a stock.");
  if (r.years.every((y) => y.fcf < 0)) w.push("Free cash flow is negative in every forecast year.");
  if (r.equityValue < 0) w.push("Equity value is negative, so the per-share figure isn't meaningful.");
  return w;
}
