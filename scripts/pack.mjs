import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, rmSync } from "node:fs";
rmSync("build", { recursive: true, force: true });
mkdirSync("build/dist", { recursive: true });
for (const f of ["manifest.json", "icon.png", "LICENSE", "dist/server.mjs"]) cpSync(f, `build/${f}`);
execFileSync(process.execPath, ["node_modules/@anthropic-ai/mcpb/dist/cli/cli.js", "pack", "build", "eeze-crosscheck.mcpb"], { stdio: "inherit" });
