import { copyFileSync, existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import jpeg from "jpeg-js";
import { PNG } from "pngjs";
import { config } from "./config.ts";
import { runCodex } from "./codex.ts";
import { redact } from "./guard.ts";
import type { Reply } from "./jobs.ts";
import { assertBudget, record } from "./ledger.ts";
import { slug } from "./memory.ts";

/** Shrinks a PNG so the chat can show it inline; the full file stays on disk. */
export function preview(png: Buffer, max = 1024): Buffer {
  const src = PNG.sync.read(png);
  const k = Math.max(1, Math.max(src.width, src.height) / max);
  const w = Math.max(1, Math.round(src.width / k)), h = Math.max(1, Math.round(src.height / k));
  const out = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const x0 = Math.floor(x * k), x1 = Math.max(x0 + 1, Math.min(src.width, Math.floor((x + 1) * k)));
    const y0 = Math.floor(y * k), y1 = Math.max(y0 + 1, Math.min(src.height, Math.floor((y + 1) * k)));
    let r = 0, g = 0, b = 0, n = 0;
    for (let j = y0; j < y1; j++) for (let i = x0; i < x1; i++) {
      const p = (j * src.width + i) * 4, a = src.data[p + 3] / 255;
      r += src.data[p] * a + 255 * (1 - a); g += src.data[p + 1] * a + 255 * (1 - a); b += src.data[p + 2] * a + 255 * (1 - a); n++;
    }
    const q = (y * w + x) * 4;
    out[q] = r / n; out[q + 1] = g / n; out[q + 2] = b / n; out[q + 3] = 255;
  }
  for (const quality of [82, 65, 45]) {
    const j = jpeg.encode({ data: out, width: w, height: h }, quality).data;
    if (j.length < 600_000 || quality === 45) return Buffer.from(j);
  }
  throw new Error("unreachable");
}

const codexHome = () => process.env.CODEX_HOME || join(homedir(), ".codex");
/** Newest image this run produced. Codex files them by thread, so that folder is checked first. */
export function newestImage(threadId: string, since: number): string | undefined {
  const root = join(codexHome(), "generated_images");
  if (!existsSync(root)) return;
  const files = readdirSync(root, { recursive: true, encoding: "utf8" })
    .filter((f) => /\.(png|jpe?g|webp)$/i.test(f)).map((f) => ({ f: join(root, f), t: statSync(join(root, f)).mtimeMs }))
    .filter((x) => x.t >= since).sort((a, b) => b.t - a.t);
  return (files.find((x) => x.f.includes(threadId)) ?? files[0])?.f;
}

export async function makeImage(prompt: string, shape: string, references: string[] = []): Promise<Reply> {
  for (const r of references) if (!isAbsolute(r) || !/\.(png|jpe?g|webp)$/i.test(r) || !existsSync(r)) throw new Error(`Reference image not found: ${r}`);
  assertBudget("image");
  const started = Date.now() - 2000;
  const r = await runCodex({
    models: ["gpt-6.2-sol", "gpt-6.1-sol", "gpt-6-sol", "gpt-6-astra"], effort: "low", image: true, attachments: references,
    prompt: `$imagegen\nUse the built-in image generation tool exactly once to make one ${shape} image. Leave the file in its default location. Then reply with the single word done.\n\nImage: ${redact(prompt).text}`,
  });
  record("image", r.usage);
  const made = newestImage(r.threadId, started);
  if (!made) throw new Error(`ChatGPT didn't return an image. It said: ${r.text.slice(0, 300)}`);
  const ext = made.slice(made.lastIndexOf(".")).toLowerCase();
  const stamp = new Date().toISOString().slice(0, 19).replace(/[T:]/g, "-");
  const name = slug(prompt.slice(0, 40).replace(/[^a-zA-Z0-9]+/g, " ").trim() || "image");
  const file = join(config.imageDir, `${stamp}-${name}${ext}`);
  copyFileSync(made, file);
  const content: Reply["content"] = [{ type: "text", text: `Saved to ${file}` }];
  const bytes = readFileSync(file);
  if (ext === ".png") content.push({ type: "image", data: preview(bytes).toString("base64"), mimeType: "image/jpeg" });
  else if (bytes.length < 700_000) content.push({ type: "image", data: bytes.toString("base64"), mimeType: ext === ".webp" ? "image/webp" : "image/jpeg" });
  return { content };
}
