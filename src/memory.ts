import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { config } from "./config.ts";
import { redact } from "./guard.ts";

export const CATEGORIES = ["projects", "research", "models", "code", "decisions", "preferences", "personal"] as const;
export type Category = (typeof CATEGORIES)[number];

export const slug = (s: string) => {
  const out = s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
  if (!out) throw new Error("The topic needs at least one letter or number.");
  return /^(con|prn|aux|nul|com\d|lpt\d)$/.test(out) ? `${out}-note` : out;
};
const path = (c: Category, topic: string) => join(config.memoryDir, c, `${slug(topic)}.md`);
const localDate = () => new Date().toLocaleDateString("en-CA");

export function save(category: Category, topic: string, text: string, mode: "append" | "replace" = "append") {
  const file = path(category, topic);
  mkdirSync(join(config.memoryDir, category), { recursive: true });
  const clean = redact(text.trim());
  const old = existsSync(file) ? readFileSync(file, "utf8") : "";
  if (old.includes(clean.text) && mode === "append") return { id: `${category}/${slug(topic)}`, removed: clean.removed, unchanged: true };
  const head = `# ${topic.trim()}\n`;
  const entry = `\n## ${localDate()}\n\n${clean.text}\n`;
  const next = mode === "replace" || !old ? head + entry : old.trimEnd() + "\n" + entry;
  writeFileSync(`${file}.tmp`, next);
  renameSync(`${file}.tmp`, file);
  return { id: `${category}/${slug(topic)}`, removed: clean.removed, unchanged: false };
}

export function list(category?: Category) {
  const out: { id: string; title: string; body: string }[] = [];
  for (const c of category ? [category] : CATEGORIES) {
    const dir = join(config.memoryDir, c);
    if (!existsSync(dir)) continue;
    for (const f of readdirSync(dir).filter((n) => n.endsWith(".md")).sort()) {
      const body = readFileSync(join(dir, f), "utf8");
      out.push({ id: `${c}/${f.slice(0, -3)}`, title: body.match(/^# (.+)/)?.[1] ?? f, body });
    }
  }
  return out;
}

export function read(id: string) {
  const [c, ...rest] = id.split("/");
  if (!CATEGORIES.includes(c as Category) || !rest.length) throw new Error(`"${id}" isn't a note id. Use the form research/robinhood.`);
  const file = path(c as Category, rest.join("-"));
  if (!existsSync(file)) throw new Error(`No note called ${id}.`);
  return readFileSync(file, "utf8");
}

export function search(query: string, limit = 5) {
  const words = [...new Set(query.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1))];
  const hits = list().map((n) => {
    const title = `${n.id} ${n.title}`.toLowerCase(), body = n.body.toLowerCase();
    let score = 0;
    for (const w of words) score += (title.includes(w) ? 5 : 0) + Math.min(body.split(w).length - 1, 4);
    const line = n.body.split("\n").find((l) => !l.startsWith("#") && words.some((w) => l.toLowerCase().includes(w))) ?? "";
    return { id: n.id, title: n.title, score, line: line.slice(0, 200) };
  });
  return hits.filter((h) => h.score > 0).sort((a, b) => b.score - a.score).slice(0, limit);
}

/** Notes attached to an Astra prompt. Personal ones never qualify. */
export function forAstra(ids: string[], maxChars = 4000) {
  let out = "";
  for (const id of ids) {
    if (id.split("/")[0] === "personal") throw new Error(`${id} is personal, so it can't be sent to Astra. Pass totals in the context instead.`);
    out += `\n<note id="${id}">\n${read(id)}\n</note>\n`;
  }
  return out.length > maxChars ? out.slice(0, maxChars) + "\n[notes cut here]" : out;
}

const run = promisify(execFile);
async function git(...args: string[]) {
  try {
    const r = await run("git", args, { cwd: config.memoryDir, windowsHide: true, timeout: 60_000, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
    return r.stdout.trim();
  } catch (e: any) {
    if (e.code === "ENOENT") throw new Error("Git isn't installed or isn't on PATH.");
    throw new Error(`git ${args[0]} failed: ${(e.stderr || e.message).trim().split("\n").slice(-2).join(" ")}`);
  }
}

async function isPublicRepo(remote: string) {
  const m = remote.match(/github\.com[:/]([^/]+)\/(.+?)(\.git)?\/?$/);
  if (!m) return false;
  // Asked without credentials, GitHub answers 200 only for public repos.
  const r = await fetch(`https://api.github.com/repos/${m[1]}/${m[2]}`, { headers: { "user-agent": "eeze-crosscheck" } });
  if (r.status === 200) return true;
  if (r.status === 404) return false;
  throw new Error(`Couldn't confirm the repo is private (GitHub said ${r.status}). Nothing was uploaded. Try again later.`);
}

export async function sync(remote?: string) {
  mkdirSync(config.memoryDir, { recursive: true });
  if (remote && !/^(https:\/\/|git@|\/|[A-Za-z]:[\\/])\S+$/.test(remote)) throw new Error("The remote must be an https:// or git@ address.");
  if (!existsSync(join(config.memoryDir, ".git"))) await git("init", "-q", "-b", "main");
  // Personal notes stay on this computer; union merge keeps both sides when two machines add to one note.
  writeFileSync(join(config.memoryDir, ".gitignore"), "personal/\n*.tmp\n");
  writeFileSync(join(config.memoryDir, ".gitattributes"), "*.md text eol=lf merge=union\n");
  if (!(await git("config", "--default", "", "--get", "user.email"))) {
    await git("config", "user.email", "crosscheck@localhost");
    await git("config", "user.name", "EEZE Crosscheck");
  }
  const remotes = (await git("remote")).split("\n");
  if (remote) await git("remote", remotes.includes("origin") ? "set-url" : "add", "origin", remote);
  await git("add", "-A");
  if (await git("status", "--porcelain")) await git("commit", "-q", "-m", `Update notes ${localDate()}`);
  if (!remote && !remotes.includes("origin")) return "Saved a local version. To back up and sync between computers, give me the address of a private GitHub repo.";
  const url = await git("remote", "get-url", "origin");
  if (await isPublicRepo(url)) throw new Error("That GitHub repo is public, so nothing was uploaded. Make it private first.");
  await git("fetch", "-q", "origin");
  if (await git("branch", "-r", "--list", "origin/main")) {
    try {
      await git("merge", "-q", "--allow-unrelated-histories", "-m", "Merge notes", "origin/main");
    } catch (e) {
      await git("merge", "--abort").catch(() => {});
      throw e;
    }
  }
  await git("push", "-q", "-u", "origin", "HEAD:main");
  return "Synced with GitHub. Personal notes stayed on this computer.";
}
