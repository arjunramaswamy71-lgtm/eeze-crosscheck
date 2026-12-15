// Drives the built server through a real MCP client and the real Codex CLI, with a fake model behind it.
// Needs CROSSCHECK_E2E_CODEX (path to codex) and `npm run build`. Skipped otherwise.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const codex = process.env.CROSSCHECK_E2E_CODEX;
const opts = { skip: !codex && "set CROSSCHECK_E2E_CODEX to run" };
const root = mkdtempSync(join(tmpdir(), "cc-e-"));
const requests: any[] = [];
let mode = "normal", delay = 0;
let web: http.Server, client: Client;

const one = (issues: object[]) => JSON.stringify({ verdict: issues.length ? "agree_with_changes" : "agree", confidence: 80, summary: "Checked.", issues, numbers: [{ label: "EV", claimed: "10", recomputed: "12", ok: false }], missing: [] });

before(async () => {
  if (!codex) return;
  mkdirSync(join(root, "codex"));
  web = http.createServer((q, r) => {
    let b = "";
    q.on("data", (d) => (b += d)).on("end", async () => {
      if (q.method !== "POST") return void r.writeHead(404).end();
      const body = JSON.parse(b); requests.push(body);
      if (delay) await new Promise((x) => setTimeout(x, delay));
      if (mode === "old-codex" && /6\.[23]/.test(body.model)) return void r.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: { message: `The '${body.model}' model requires a newer version of Codex. Please upgrade to the latest app or CLI and try again.`, type: "invalid_request_error" } }));
      if (mode === "no-astra-6.3" && body.model === "gpt-6.3-astra") return void r.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: { message: "The 'gpt-6.3-astra' model is not supported when using Codex with a ChatGPT account.", type: "invalid_request_error" } }));
      const format = JSON.stringify(body.text?.format ?? "");
      const working = format.includes("assumptions");
      const asked = JSON.stringify(body.input.filter((x: any) => x.role === "user"));
      const acted = body.input.some((x: any) => /tool_call_output|function_call_output/.test(x.type));
      if (working && asked.includes("EDIT-THE-FILE") && !acted) {
        // Behave like a real worker: change a file through Codex's own sandboxed shell.
        const cmd = "echo 'print(2)' > a.py; cat a.py";
        const item = (body.tools ?? []).some((t: any) => t.name === "exec_command")
          ? { type: "function_call", name: "exec_command", call_id: "c1", id: "f1", arguments: JSON.stringify({ cmd }) }
          : { type: "custom_tool_call", name: "exec", namespace: "functions", call_id: "c1", id: "f1", status: "completed", input: `const r = await tools.exec_command({ cmd: ${JSON.stringify(cmd)} }); text(JSON.stringify(r));` };
        r.writeHead(200, { "content-type": "text/event-stream" });
        for (const o of [{ type: "response.created", response: { id: "r" } }, { type: "response.output_item.done", item }, { type: "response.completed", response: { id: "r", usage: { input_tokens: 10, input_tokens_details: { cached_tokens: 0 }, output_tokens: 1, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 11 } } }]) r.write(`event: ${o.type}\ndata: ${JSON.stringify(o)}\n\n`);
        return void r.end();
      }
      const second = JSON.stringify(body.text?.format ?? "").includes("still_open");
      const text = working ? JSON.stringify({ status: "done", result: "Here it is.", checks: [{ item: "It prints 2", met: !asked.includes("UNMET"), evidence: "ran it" }], assumptions: [], questions: [] }) : second ? JSON.stringify({ verdict: "agree", confidence: 90, summary: "Fair.", conceded: ["A1"], still_open: [] })
        : one(mode === "clean" ? [] : [{ id: "A1", severity: "high", problem: "Tax is missing.", fix: "Apply 21%." }]);
      r.writeHead(200, { "content-type": "text/event-stream" });
      const s = (o: any) => r.write(`event: ${o.type}\ndata: ${JSON.stringify(o)}\n\n`);
      s({ type: "response.created", response: { id: "r" } });
      s({ type: "response.output_item.done", item: { type: "message", role: "assistant", id: "m", content: [{ type: "output_text", text }] } });
      s({ type: "response.completed", response: { id: "r", usage: { input_tokens: 1000, input_tokens_details: { cached_tokens: 100 }, output_tokens: 50, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 1050 } } });
      r.end();
    });
  });
  await new Promise<void>((x) => web.listen(0, "127.0.0.1", x));
  const port = (web.address() as any).port;
  client = new Client({ name: "test", version: "1" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: ["dist/server.mjs"], env: {
    PATH: process.env.PATH!, HOME: root, CODEX_HOME: join(root, "codex"), NO_PROXY: "127.0.0.1", no_proxy: "127.0.0.1", OPENAI_API_KEY: "sk-should-never-be-used",
    CROSSCHECK_HOME: join(root, "home"), CROSSCHECK_CODEX_PATH: codex, CROSSCHECK_WAIT_MS: "12000", CROSSCHECK_DAILY_UNITS: "28",
    CROSSCHECK_TEST_PROVIDER: `{name="t",base_url="http://127.0.0.1:${port}/v1",wire_api="responses"}`,
  } }));
});
after(async () => { await client?.close(); web?.close(); });

const call = async (name: string, args: object = {}) => {
  const r: any = await client.callTool({ name, arguments: args as any });
  return { error: Boolean(r.isError), text: r.content[0].text as string };
};
const claim = { title: "Robinhood value", subject: "valuation", claim: "EV is 10. My card is 4111111111111111." };

test("every tool is listed with a schema", opts, async () => {
  const { tools } = await client.listTools();
  assert.equal(tools.length, 16);
  console.log(`tool definitions: about ${Math.round(JSON.stringify(tools).length / 4)} tokens`);
});
test("a full debate: review, rebut, stop at two rounds, close, remember", opts, async () => {
  const a = await call("astra_review", claim);
  assert.match(a.text, /agree_with_changes[\s\S]*A1, high[\s\S]*WRONG EV/); assert.match(a.text, /Removed before sending: card number/);
  const sent = JSON.stringify(requests.at(-1));
  assert.ok(!sent.includes("4111111111111111")); assert.equal(requests.at(-1).model, "gpt-6.3-astra"); assert.equal(requests.at(-1).reasoning.effort, "medium");
  assert.ok(!sent.includes("You are Codex")); console.log(`overhead per review: about ${Math.round(sent.length / 4)} tokens`);
  const id = a.text.match(/Debate (\w+)/)![1];
  const b = await call("astra_rebut", { debate_id: id, reply: "A1: tax is in the second line." });
  assert.match(b.text, /round 2: agree[\s\S]*Conceded: A1/);
  assert.ok(JSON.stringify(requests.at(-1)).includes("Tax is missing"), "round 2 must remember round 1");
  assert.match((await call("astra_rebut", { debate_id: id, reply: "more" })).text, /stop after 2/);
  assert.match((await call("debate_close", { debate_id: id, decision: "EV is 12.", what_changed: "Added tax." })).text, /decisions\/robinhood-value/);
  assert.match((await call("memory_search", { query: "robinhood" })).text, /decisions\/robinhood-value/);
  const s = JSON.parse((await call("crosscheck_status")).text);
  assert.equal(s.usageToday.units, 4); assert.equal(s.usageToday.input, 2000);
});
test("the same question again costs nothing", opts, async () => {
  const n = requests.length;
  assert.match((await call("astra_review", claim)).text, /cache/); assert.equal(requests.length, n);
});
test("a clean review says to stop early", opts, async () => {
  mode = "clean";
  assert.match((await call("astra_review", { ...claim, claim: "2+2=4", subject: "math", depth: "quick" })).text, /skip round 2/);
  assert.equal(requests.at(-1).model, "gpt-6.2-sol"); mode = "normal";
});
test("falls back when the newest Astra isn't on the account yet", opts, async () => {
  mode = "no-astra-6.3";
  const r = await call("astra_review", { ...claim, claim: "fallback please" });
  assert.match(r.text, /gpt-6\.2-astra/); mode = "normal";
});
test("an older Codex still gets the best model it knows", opts, async () => {
  mode = "old-codex";
  const r = await call("astra_review", { ...claim, claim: "old build" });
  assert.match(r.text, /gpt-6-astra/); mode = "normal";
});
test("slow answers hand back a job and finish later", opts, async () => {
  delay = 16000;
  const a = await call("astra_review", { ...claim, claim: "slow one" });
  const id = a.text.match(/job_id "(\w+)"/)![1];
  assert.match((await call("job_result", { job_id: id })).text, /round 1/); delay = 0;
  assert.match((await call("job_result", { job_id: id })).text, /round 1/);
});
test("code reviews get a read-only shell, text reviews get none", opts, async () => {
  const offered = () => /exec_command\(args|"name":"(exec_command|shell|shell_command)"/.test(JSON.stringify([requests.at(-1).tools, requests.at(-1).input[0]]));
  assert.ok(!offered());
  const repo = join(root, "repo"); mkdirSync(repo); writeFileSync(join(repo, "a.py"), "print(1)\n");
  const r = await call("astra_review", { ...claim, subject: "code", claim: "a.py is fine", repo_path: repo });
  assert.ok(!r.error, r.text);
  assert.ok(offered());
  assert.ok(JSON.stringify(requests.at(-1)).includes("read-only"));
});
test("a project job is done on a copy and comes back as a patch", opts, async () => {
  const project = join(root, "project"); mkdirSync(join(project, "node_modules"), { recursive: true });
  for (const [f, t] of [["a.py", "print(1)\n"], [".env", "KEY=1"], ["node_modules/x.js", "x"]]) writeFileSync(join(project, f), t);
  const a = await call("astra_work", { title: "Print two", brief: "EDIT-THE-FILE so it prints 2", done_when: ["It prints 2", "Nothing else changes"], project_path: project });
  assert.ok(!a.error, a.text);
  assert.match(a.text, /-print\(1\)[\s\S]*\+print\(2\)/, a.text);
  assert.match(a.text, /1 of your 2 checks weren't reported/); assert.match(a.text, /unreviewed/);
  assert.equal(readFileSync(join(project, "a.py"), "utf8"), "print(1)\n", "the real project must not change");
  const id = a.text.match(/Work (\w+)/)![1], copy = join(root, "home", "work", id);
  assert.ok(!existsSync(join(copy, ".env")) && !existsSync(join(copy, "node_modules")));
  assert.match(JSON.stringify(requests.at(-1)), /You are the worker/);
  const b = await call("astra_revise", { work_id: id, feedback: "Add a comment." });
  assert.match(b.text, /1 left/); assert.match(JSON.stringify(requests.at(-1)), /EDIT-THE-FILE[\s\S]*Add a comment/);
  await call("astra_revise", { work_id: id, feedback: "Again." });
  assert.match((await call("astra_revise", { work_id: id, feedback: "Third time." })).text, /2 times at most/);
});
test("a writing job gets no shell, and failed checks stand out", opts, async () => {
  const r = await call("astra_work", { title: "Draft", brief: "UNMET on purpose", done_when: ["It prints 2"], size: "small" });
  assert.match(r.text, /NOT MET/); assert.match(r.text, /gpt-6\.2-sol/);
  assert.ok(!/exec_command\(args|"name":"exec_command"/.test(JSON.stringify([requests.at(-1).tools, requests.at(-1).input[0]])));
  assert.match((await call("astra_work", { title: "x", brief: "y", done_when: ["z"], context: "12/01 a 4.50\n12/02 b 1.20\n12/03 c 9.99\n12/04 d 3.00" })).text, /totals per category/);
});
test("transactions, personal notes and over-budget calls are refused", opts, async () => {
  const n = requests.length;
  assert.match((await call("astra_review", { ...claim, context: "12/01 a 4.50\n12/02 b 1.20\n12/03 c 9.99\n12/04 d 3.00" })).text, /totals per category/);
  await call("memory_save", { category: "personal", topic: "Money", text: "private" });
  assert.match((await call("astra_review", { ...claim, claim: "x", note_ids: ["personal/money"] })).text, /personal/);
  assert.match((await call("astra_review", { ...claim, claim: "big", depth: "deep" })).text, /round 1/);
  assert.match((await call("astra_review", { ...claim, claim: "big2", depth: "deep" })).text, /cap reached/);
  assert.equal(requests.length, n + 1);
});
test("finance tools answer through the protocol", opts, async () => {
  const r = JSON.parse((await call("value_dcf", { revenue: 1000, growth: [0.2, 0.1], operating_margin: [0.2], sales_to_capital: 2, wacc: 0.1, terminal_growth: 0.03, net_cash: 0, diluted_shares: 100, price: 20 })).text);
  assert.ok(r.perShare > 0 && r.monteCarlo.runs === 10000);
  assert.match((await call("company_financials", { ticker: "HOOD" })).text, /Add your email/);
});
