import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import jpeg from "jpeg-js";
import { PNG } from "pngjs";

process.env.CROSSCHECK_HOME = mkdtempSync(join(tmpdir(), "cc-a-"));
const { config, ensureDirs } = await import("../src/config.ts");
const { looksLikeTransactions, redact } = await import("../src/guard.ts");
const memory = await import("../src/memory.ts");
const { preview } = await import("../src/image.ts");
ensureDirs();

test("secrets are removed and ordinary finance figures are left alone", () => {
  const r = redact("card 4111 1111 1111 1111, SSN 123-45-6789, account number: 000123456789, me@x.com, sk-abcdefghijklmnopqrstu");
  assert.ok(!/4111|6789|me@x|sk-abc/.test(r.text), r.text);
  assert.equal(r.removed.length, 5);
  const fine = "Revenue 3,912,000,000; shares 882,114,003; revenue 391035000000; FY2025-12-31; EPS 2.15; CAGR 12.4%";
  assert.equal(redact(fine).text, fine);
});
test("bank statements are spotted, forecasts aren't", () => {
  assert.ok(looksLikeTransactions("12/01 Coffee 4.50\n12/02 Uber 11.20\n12/03 Food 9.99\n12/04 Gas 30.00"));
  assert.ok(!looksLikeTransactions("FY2026 revenue 4100.50\nFY2027 revenue 5100.50\nFY2028 revenue 6100.50\nFY2029 revenue 7000.10"));
});
test("memory saves, skips repeats, searches, and protects personal notes", () => {
  memory.save("research", "Robinhood HOOD", "Crypto revenue is cyclical.");
  assert.ok(memory.save("research", "Robinhood HOOD", "Crypto revenue is cyclical.").unchanged);
  memory.save("personal", "Budget", "Rent is the biggest cost.");
  assert.equal(memory.search("robinhood crypto")[0].id, "research/robinhood-hood");
  assert.match(memory.forAstra(["research/robinhood-hood"]), /cyclical/);
  assert.throws(() => memory.forAstra(["personal/budget"]), /can't be sent/);
  assert.throws(() => memory.read("research/../../../etc/passwd"));
  assert.throws(() => memory.read("../x"));
});
test("two computers can add to the same note and both entries survive", async () => {
  const root = mkdtempSync(join(tmpdir(), "cc-r-")), remote = join(root, "r.git");
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
  const a = config.memoryDir, b = join(root, "b");
  await memory.sync(remote);
  (config as any).memoryDir = b;
  await memory.sync(remote);
  assert.ok(existsSync(join(b, "research/robinhood-hood.md")));
  assert.ok(!existsSync(join(b, "personal")), "personal notes must not travel");
  memory.save("research", "Robinhood HOOD", "From computer B.");
  await memory.sync();
  (config as any).memoryDir = a;
  memory.save("research", "Robinhood HOOD", "From computer A.");
  await memory.sync();
  const merged = readFileSync(join(a, "research/robinhood-hood.md"), "utf8");
  assert.match(merged, /computer A/); assert.match(merged, /computer B/);
});
test("previews shrink, keep colour, and flatten transparency to white", () => {
  const p = new PNG({ width: 2048, height: 1024 });
  for (let i = 0; i < p.data.length; i += 4) { p.data[i] = 200; p.data[i + 1] = 30; p.data[i + 2] = 30; p.data[i + 3] = (i / 4) % 2048 < 1024 ? 255 : 0; }
  const j = jpeg.decode(preview(PNG.sync.write(p)));
  assert.deepEqual([j.width, j.height], [1024, 512]);
  assert.ok(Math.abs(j.data[4 * 100] - 200) < 8); assert.ok(j.data[4 * 1000 + 1] > 245);
});
test("the right generated image is picked", async () => {
  const home = mkdtempSync(join(tmpdir(), "cc-i-"));
  process.env.CODEX_HOME = home;
  const { newestImage } = await import("../src/image.ts");
  const { mkdirSync, writeFileSync } = await import("node:fs");
  assert.equal(newestImage("t1", 0), undefined);
  for (const t of ["t1", "t2"]) { mkdirSync(join(home, "generated_images", t), { recursive: true }); writeFileSync(join(home, "generated_images", t, "ig_1.png"), "x"); }
  assert.match(newestImage("t1", 0)!, /t1/);
  assert.equal(newestImage("t1", Date.now() + 9999), undefined);
});
test("finds the Codex inside the ChatGPT app on Windows", { skip: process.platform !== "win32" && "Windows only" }, async () => {
  const { mkdirSync, writeFileSync } = await import("node:fs");
  const { candidates } = await import("../src/codex.ts");
  const root = mkdtempSync(join(tmpdir(), "cc-w-"));
  const old = { PATH: process.env.PATH, APPDATA: process.env.APPDATA, LOCALAPPDATA: process.env.LOCALAPPDATA };
  Object.assign(process.env, { PATH: "", APPDATA: root, LOCALAPPDATA: root });
  for (const d of ["aaa", "bbb"]) {
    const dir = join(root, "OpenAI", "Codex", "bin", d);
    mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, "codex.exe"), "");
  }
  assert.equal(candidates().filter((c) => c.path.startsWith(root)).length, 2);
  Object.assign(process.env, old);
});
test("the newest Codex that starts wins, and broken ones are skipped", { skip: process.platform === "win32" && "uses shell scripts" }, async () => {
  const { chmodSync, mkdirSync, writeFileSync } = await import("node:fs");
  const { findCodex, newer } = await import("../src/codex.ts");
  assert.ok(newer("codex-cli 0.177.4", "codex-cli 0.167.0-alpha.4.1"));
  assert.ok(newer("0.167.0", "0.167.0-alpha.9") && newer("0.167.0-alpha.10", "0.167.0-alpha.9") && !newer("0.9.0", "0.10.0"));
  const root = mkdtempSync(join(tmpdir(), "cc-v-")), old = process.env.PATH;
  const make = (d: string, body: string) => { mkdirSync(join(root, d)); writeFileSync(join(root, d, "codex"), `#!/bin/sh\n${body}\n`); chmodSync(join(root, d, "codex"), 0o755); return join(root, d); };
  process.env.PATH = [make("a", "echo codex-cli 900.1.0"), make("b", "echo codex-cli 900.2.0"), make("c", "echo codex-cli 999.0.0; exit 1")].join(":");
  assert.match((await findCodex()).path, /\/b\/codex$/);
  process.env.PATH = old;
});
