import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { config } from "./config.ts";

export type Kind = "quick" | "standard" | "deep" | "image" | "work-small" | "work-medium" | "work-large";
// Rough relative cost against the ChatGPT plan, used only for the daily cap.
export const UNITS: Record<Kind, number> = { quick: 1, standard: 2, deep: 4, image: 6, "work-small": 1, "work-medium": 3, "work-large": 6 };

export interface Entry { at: string; kind: Kind; units: number; input: number; cached: number; output: number }
const file = () => join(config.stateDir, "usage.jsonl");
const day = (d: Date) => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;

export function record(kind: Kind, usage: { input: number; cached: number; output: number }) {
  const e: Entry = { at: new Date().toISOString(), kind, units: UNITS[kind], ...usage };
  appendFileSync(file(), JSON.stringify(e) + "\n");
}

export function today(): { calls: number; units: number; input: number; cached: number; output: number } {
  const t = { calls: 0, units: 0, input: 0, cached: 0, output: 0 };
  if (!existsSync(file())) return t;
  const now = day(new Date());
  for (const line of readFileSync(file(), "utf8").split("\n")) {
    if (!line) continue;
    let e: Entry;
    try { e = JSON.parse(line); } catch { continue; }
    if (day(new Date(e.at)) !== now) continue;
    t.calls++; t.units += e.units; t.input += e.input; t.cached += e.cached; t.output += e.output;
  }
  return t;
}

export function assertBudget(kind: Kind) {
  const used = today().units;
  if (used + UNITS[kind] > config.dailyUnits) {
    throw new Error(`Daily Crosscheck cap reached (${used}/${config.dailyUnits} units). It resets at midnight, or raise it in the extension settings.`);
  }
}
