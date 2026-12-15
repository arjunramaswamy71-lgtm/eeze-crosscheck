import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { config } from "./config.ts";

export type Content = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };
export type Reply = { content: Content[]; isError?: boolean };

const running = new Map<string, Promise<Reply>>();
const file = (id: string) => join(config.stateDir, `job-${id}.json`);

const wait = async (id: string, job: Promise<Reply>): Promise<Reply> => {
  let timer: NodeJS.Timeout;
  const late = new Promise<Reply>((r) => {
    timer = setTimeout(() => r({ content: [{ type: "text", text: `Still working. Call job_result with job_id "${id}" to keep waiting. Don't start it again.` }] }), config.waitMs);
  });
  const result = await Promise.race([job, late]);
  clearTimeout(timer!);
  return result;
};

/** Runs slow work without tripping the client's tool timeout. Finished results survive a restart. */
export function startJob(work: () => Promise<Reply>): Promise<Reply> {
  const id = randomUUID().slice(0, 8);
  const job = work()
    .catch((e: Error): Reply => ({ isError: true, content: [{ type: "text", text: e.message }] }))
    .then((r) => { writeFileSync(file(id), JSON.stringify(r)); running.delete(id); return r; });
  running.set(id, job);
  return wait(id, job);
}

export async function jobResult(id: string): Promise<Reply> {
  if (!/^[0-9a-f]{8}$/.test(id)) throw new Error("That isn't a valid job id.");
  const job = running.get(id);
  if (job) return wait(id, job);
  if (existsSync(file(id))) return JSON.parse(readFileSync(file(id), "utf8"));
  throw new Error("No job with that id. The app may have restarted while it was running, so start it again.");
}
