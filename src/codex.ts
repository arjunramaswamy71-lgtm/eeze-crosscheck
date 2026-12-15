import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "./config.ts";

export interface Codex { command: string; prefix: string[]; path: string }

const win = process.platform === "win32";

/** Finds the real executable inside an npm install, skipping the .cmd shim that Node can't spawn safely. */
function nativeInNpm(root: string): string | undefined {
  const scope = join(root, "@openai");
  for (const base of [scope, join(scope, "codex", "node_modules", "@openai")]) {
    if (!existsSync(base)) continue;
    for (const pkg of readdirSync(base).filter((n) => n.startsWith(`codex-${process.platform}-${process.arch}`))) {
      const vendor = join(base, pkg, "vendor");
      if (!existsSync(vendor)) continue;
      for (const triple of readdirSync(vendor)) {
        for (const sub of ["bin", "codex"]) {
          const exe = join(vendor, triple, sub, win ? "codex.exe" : "codex");
          if (existsSync(exe)) return exe;
        }
      }
    }
  }
}

/** Windows: the ChatGPT app's own Codex, both the copy it leaves in AppData and the one inside its package. */
function chatGptAppCopies(): string[] {
  const bin = join(process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"), "OpenAI", "Codex", "bin");
  const apps = join(process.env.ProgramFiles ?? "C:\\Program Files", "WindowsApps");
  const list = (dir: string) => { try { return readdirSync(dir); } catch { return []; } };
  return [
    ...list(bin).map((d) => join(bin, d, "codex.exe")),
    ...list(apps).filter((d) => d.startsWith("OpenAI.Codex_")).map((d) => join(apps, d, "app", "resources", "codex.exe")),
  ];
}

function searchDirs() {
  const h = homedir();
  const dirs = (process.env.PATH ?? "").split(delimiter).filter(Boolean);
  if (win) {
    if (process.env.APPDATA) dirs.push(join(process.env.APPDATA, "npm"));
    if (process.env.LOCALAPPDATA) dirs.push(join(process.env.LOCALAPPDATA, "Programs", "OpenAI", "Codex", "bin"), join(process.env.LOCALAPPDATA, "Microsoft", "WinGet", "Links"));
  } else {
    // Apps opened from the Dock don't inherit the shell PATH.
    dirs.push("/opt/homebrew/bin", "/usr/local/bin", join(h, ".local/bin"), join(h, ".npm-global/bin"), join(h, ".volta/bin"), join(h, ".bun/bin"));
    const nvm = join(h, ".nvm/versions/node");
    if (existsSync(nvm)) for (const v of readdirSync(nvm).sort().reverse()) dirs.push(join(nvm, v, "bin"));
    dirs.push("/Applications/Codex.app/Contents/Resources", "/Applications/ChatGPT.app/Contents/Resources");
  }
  return [...new Set(dirs)];
}

/** Every Codex on this computer that might work. */
export function candidates(): Codex[] {
  const paths: string[] = [];
  // Some builds of the extension carry their own copy.
  const bundled = nativeInNpm(join(dirname(fileURLToPath(import.meta.url)), "..", "codex"));
  if (bundled) paths.push(bundled);
  for (const dir of searchDirs()) {
    if (win) {
      if (existsSync(join(dir, "codex.cmd"))) paths.push(nativeInNpm(join(dir, "node_modules")) ?? "");
      paths.push(join(dir, "codex.exe"));
    } else {
      const shim = join(dir, "codex");
      if (!existsSync(shim) || statSync(shim).isDirectory()) continue;
      const real = realpathSync(shim);
      // npm's shim needs `node` on PATH, so go straight to the binary it wraps.
      paths.push((real.endsWith(".js") ? nativeInNpm(join(real, "../../../..")) : undefined) ?? shim);
    }
  }
  if (win) paths.push(...chatGptAppCopies());
  return [...new Set(paths)].filter((p) => p && existsSync(p)).map((p) => ({ command: p, prefix: [], path: p }));
}

export function newer(a: string, b: string) {
  const parts = (v: string) => {
    const m = v.match(/(\d+)\.(\d+)\.(\d+)(?:-[a-z]+\.([\d.]+))?/);
    // A release outranks its own alphas.
    return m ? [+m[1], +m[2], +m[3], ...(m[4] ? m[4].split(".").map(Number) : [Infinity])] : [0];
  };
  const x = parts(a), y = parts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d) return d > 0;
  }
  return false;
}

function fixedPath(path: string): Codex {
  if (!existsSync(path)) throw new Error(`Codex path in settings doesn't exist: ${path}`);
  const real = /\.(cmd|ps1|bat)$/i.test(path) ? nativeInNpm(join(dirname(path), "node_modules")) ?? path : path;
  return /\.m?js$/.test(real) ? { command: process.execPath, prefix: [real], path: real } : { command: real, prefix: [], path: real };
}

let chosen: Codex | undefined;
/** Newest Codex that actually starts, because only recent versions can reach the newest Astra. */
export async function findCodex(): Promise<Codex> {
  if (config.codexPath) return fixedPath(config.codexPath);
  if (chosen && existsSync(chosen.path)) return chosen;
  let best: { codex: Codex; version: string } | undefined;
  for (const codex of candidates()) {
    // Windows refuses to start some packaged copies. Skip those.
    const version = await exec(codex, ["--version"], "", 20_000).then((r) => (r.code === 0 ? r.out.trim() : ""), () => "");
    if (version && (!best || newer(version, best.version))) best = { codex, version };
  }
  if (!best) throw new Error("Codex not found. Install it with `npm install -g @openai/codex`, run `codex login`, or set its path in the extension settings.");
  return (chosen = best.codex);
}

/** We skip the user's Codex config, but still need where it keeps the sign-in and which Windows sandbox is set up. */
function carriedSettings(): string[] {
  let text: string;
  try { text = readFileSync(join(process.env.CODEX_HOME || join(homedir(), ".codex"), "config.toml"), "utf8"); } catch { return []; }
  const out: string[] = [];
  const store = text.match(/^cli_auth_credentials_store\s*=\s*"(file|keyring|auto)"/m);
  if (store) out.push("-c", `cli_auth_credentials_store="${store[1]}"`);
  const sandbox = text.match(/^\[windows\][^[]*?^sandbox\s*=\s*"(elevated|unelevated|mxc)"/m);
  if (sandbox) out.push("-c", `windows.sandbox="${sandbox[1]}"`);
  return out;
}

function childEnv() {
  const e = { ...process.env };
  // An API key here would bill per token instead of using the ChatGPT plan.
  for (const k of ["OPENAI_API_KEY", "CODEX_API_KEY", "OPENAI_BASE_URL", "CODEX_ACCESS_TOKEN", "ELECTRON_RUN_AS_NODE"]) delete e[k];
  return e;
}

function exec(codex: Codex, args: string[], input: string, timeoutMs: number, onLine?: (l: string) => void) {
  return new Promise<{ code: number | null; out: string; err: string }>((resolve, reject) => {
    const child = spawn(codex.command, [...codex.prefix, ...args], { env: childEnv(), windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    let out = "", err = "", tail = "";
    const timer = setTimeout(() => { child.kill(); reject(new Error(`Codex took longer than ${Math.round(timeoutMs / 60000)} minutes and was stopped.`)); }, timeoutMs);
    child.stdout.setEncoding("utf8").on("data", (d: string) => {
      out += d;
      if (!onLine) return;
      tail += d;
      const lines = tail.split("\n");
      tail = lines.pop()!;
      lines.forEach(onLine);
    });
    child.stderr.setEncoding("utf8").on("data", (d: string) => { err += d; });
    child.stdin.on("error", () => {});
    child.on("error", (e) => { clearTimeout(timer); reject(e); });
    child.on("close", (code) => { clearTimeout(timer); if (tail && onLine) onLine(tail); resolve({ code, out, err }); });
    child.stdin.end(input);
  });
}

export async function loginState(codex: Codex) {
  const r = await exec(codex, ["login", "status"], "", 20_000);
  const text = `${r.out}\n${r.err}`.trim();
  const version = (await exec(codex, ["--version"], "", 20_000)).out.trim();
  return { version, ok: /logged in using chatgpt/i.test(text), text: text.split("\n").find((l) => /logged in/i.test(l)) ?? text.slice(0, 200) };
}

let planLogin = false;
async function requirePlanLogin(codex: Codex) {
  if (planLogin || process.env.CROSSCHECK_TEST_PROVIDER) return;
  const s = await loginState(codex);
  if (!s.ok) throw new Error(`Codex isn't signed in with your ChatGPT plan (${s.text}). Run \`codex login\` and choose "Sign in with ChatGPT". Crosscheck won't run on an API key, because that costs extra.`);
  planLogin = true;
}

const FEATURES_OFF = ["apps", "plugins", "multi_agent", "goals", "hooks", "browser_use", "computer_use", "tool_suggest", "sleep_tool"];
const toml = (v: unknown) => JSON.stringify(v);

export interface RunOptions {
  prompt: string;
  instructions?: string;
  models: string[];
  effort: "low" | "medium" | "high";
  schema?: object;
  resume?: string;
  /** Folder Codex may read. Without one it gets no shell at all. */
  repo?: string;
  /** Folder Codex may read, run code in and change. */
  workspace?: string;
  image?: boolean;
  attachments?: string[];
}
export interface RunResult { threadId: string; text: string; model: string; usage: { input: number; cached: number; output: number } }

export async function runCodex(o: RunOptions): Promise<RunResult> {
  const codex = await findCodex();
  await requirePlanLogin(codex);
  const scratch = mkdtempSync(join(tmpdir(), "crosscheck-"));
  try {
    const empty = join(scratch, "empty");
    mkdirSync(empty);
    const off = [...FEATURES_OFF];
    const folder = o.workspace ?? o.repo;
    if (!folder) off.push("shell_tool", "unified_exec");
    if (!o.image) off.push("image_generation", "view_image");
    const settings: Record<string, unknown> = {
      approval_policy: "never",
      sandbox_mode: o.workspace ? "workspace-write" : "read-only",
      web_search: "disabled",
      model_reasoning_effort: o.effort,
      project_doc_max_bytes: 0,
      include_environment_context: Boolean(folder),
      include_permissions_instructions: Boolean(folder),
      "skills.include_instructions": Boolean(o.image),
    };
    if (o.instructions) {
      const f = join(scratch, "instructions.txt");
      writeFileSync(f, o.instructions);
      settings.model_instructions_file = f;
    }
    let last: Error | undefined;
    for (const model of o.models) {
      const args = ["exec", ...(o.resume ? ["resume"] : []), "--json", "--skip-git-repo-check", "--ignore-user-config", "--ignore-rules", "-m", model, ...carriedSettings()];
      if (!o.resume) args.push("-C", folder ?? empty);
      for (const f of off) args.push("--disable", f);
      for (const [k, v] of Object.entries(settings)) args.push("-c", `${k}=${toml(v)}`);
      if (process.env.CROSSCHECK_TEST_PROVIDER) args.push("-c", 'model_provider="test"', "-c", `model_providers.test=${process.env.CROSSCHECK_TEST_PROVIDER}`);
      if (o.schema) {
        const f = join(scratch, "schema.json");
        writeFileSync(f, JSON.stringify(o.schema));
        args.push("--output-schema", f);
      }
      for (const a of o.attachments ?? []) args.push(`--image=${a}`);
      if (o.resume) args.push(o.resume);
      args.push("-");
      try {
        return { ...(await once(codex, args, o.prompt)), model };
      } catch (e) {
        last = e as Error;
        // Astra is rolling out in stages; fall through to the next model only for that.
        if (!/model.{0,80}(not (supported|available|found)|does not exist|no access|requires a newer)/is.test(last.message)) throw last;
      }
    }
    throw last!;
  } finally {
    rmSync(scratch, { recursive: true, force: true, maxRetries: 3 });
  }
}

async function once(codex: Codex, args: string[], prompt: string) {
  let threadId = "", text = "", failure = "";
  const usage = { input: 0, cached: 0, output: 0 };
  const r = await exec(codex, args, prompt, config.timeoutMs, (line) => {
    let e: any;
    try { e = JSON.parse(line); } catch { return; }
    if (e.type === "thread.started") threadId = e.thread_id;
    else if (e.type === "item.completed" && e.item?.type === "agent_message") text = e.item.text;
    else if (e.type === "turn.completed" && e.usage) {
      usage.input = e.usage.input_tokens ?? 0;
      usage.cached = e.usage.cached_input_tokens ?? 0;
      usage.output = e.usage.output_tokens ?? 0;
    } else if (e.type === "turn.failed") failure = e.error?.message ?? "turn failed";
    else if (e.type === "error") failure = e.message ?? "error";
  });
  if (r.code !== 0 || !text) {
    const why = failure || r.err.trim().split("\n").slice(-3).join(" ") || "no answer came back";
    if (/usage limit|rate limit|quota/i.test(why)) throw new Error(`ChatGPT plan limit reached: ${why}. Nothing was charged. Carry on without the second opinion and say so.`);
    throw new Error(`Codex failed: ${why}`);
  }
  return { threadId, text, usage };
}
