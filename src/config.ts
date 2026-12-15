import { homedir } from "node:os";
import { join } from "node:path";
import { mkdirSync } from "node:fs";

const env = (name: string) => {
  const v = process.env[name]?.trim();
  // Claude Desktop leaves the placeholder in place when an optional setting is blank.
  return v && !v.startsWith("${") ? v : undefined;
};

const positive = (name: string, fallback: number) => {
  const n = Number(env(name));
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

const home = env("CROSSCHECK_HOME") ?? join(homedir(), "EEZE-Crosscheck");

export const config = {
  home,
  memoryDir: join(home, "memory"),
  imageDir: join(home, "images"),
  stateDir: join(home, ".state"),
  codexPath: env("CROSSCHECK_CODEX_PATH"),
  secEmail: env("CROSSCHECK_SEC_EMAIL"),
  dailyUnits: positive("CROSSCHECK_DAILY_UNITS", 40),
  maxRounds: 2,
  // How long a tool call waits before handing back a job id. Claude Desktop drops slow calls.
  waitMs: positive("CROSSCHECK_WAIT_MS", 45_000),
  timeoutMs: positive("CROSSCHECK_TIMEOUT_MS", 15 * 60_000),
};

export function ensureDirs() {
  for (const d of [config.memoryDir, config.imageDir, config.stateDir]) mkdirSync(d, { recursive: true });
}
