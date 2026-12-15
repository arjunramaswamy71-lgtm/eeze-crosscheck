// Registers the server with Claude Code for every project on this computer.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

const server = resolve("dist/server.mjs");
if (!existsSync(server)) { console.error("Run `npm run build` first."); process.exit(1); }
const win = process.platform === "win32";
const run = (args) => win
  ? spawnSync(["claude", ...args.map((a) => `"${a}"`)].join(" "), { stdio: "inherit", shell: true })
  : spawnSync("claude", args, { stdio: "inherit" });
run(["mcp", "remove", "-s", "user", "eeze-crosscheck"]);
const r = run(["mcp", "add", "-s", "user", "eeze-crosscheck", "--", "node", server]);
process.exit(r.status ?? 1);
