// npm run pack                 the normal extension
// npm run pack -- <folder>     also carries Codex, given an unpacked @openai/codex platform package
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { basename, join } from "node:path";

rmSync("build", { recursive: true, force: true });
mkdirSync("build/dist", { recursive: true });
for (const f of ["manifest.json", "icon.png", "LICENSE", "dist/server.mjs"]) cpSync(f, `build/${f}`);
let out = "eeze-crosscheck.mcpb";
const codex = process.argv[2];
if (codex) {
  const platform = JSON.parse(readFileSync(join(codex, "package.json"), "utf8")).version.match(/(win32|darwin|linux)-(x64|arm64)$/)[0];
  cpSync(codex, `build/codex/@openai/codex-${platform}`, { recursive: true, filter: (f) => basename(f) !== "voice" });
  out = `eeze-crosscheck-${platform}.mcpb`;
}
execFileSync(process.execPath, ["node_modules/@anthropic-ai/mcpb/dist/cli/cli.js", "pack", "build", out], { stdio: "inherit" });
