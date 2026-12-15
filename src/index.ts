import { existsSync, statSync } from "node:fs";
import { isAbsolute } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { findCodex, loginState } from "./codex.ts";
import { config, ensureDirs } from "./config.ts";
import { close, rebut, review, SUBJECTS } from "./debate.ts";
import { dcf, impliedGrowthShift, monteCarlo, sensitivity, validate, warnings } from "./finance/dcf.ts";
import { financials } from "./finance/sec.ts";
import { budget, comps, portfolio } from "./finance/simple.ts";
import { makeImage } from "./image.ts";
import { jobResult, startJob, type Reply } from "./jobs.ts";
import { assign, revise } from "./work.ts";
import { today } from "./ledger.ts";
import * as memory from "./memory.ts";

ensureDirs();

const server = new McpServer({ name: "eeze-crosscheck", version: "1.1.1" }, {
  instructions: `Claude is the manager: it owns the goal, the plan, the judgement and the final answer. Astra (ChatGPT's model) is the worker and the second opinion. Crosscheck also has a local finance engine and shared notes.
- Start of real work on a project, company or finance question: memory_search first.
- Manage: for a job with several parts, make the plan yourself, then sort the parts. Keep strategy, judgement calls, anything needing this chat, and small tasks. Hand clear, checkable, time-consuming parts to astra_work: building a module, crunching a dataset, writing tests, first drafts of long material. Briefing costs usage too, so don't delegate what you could do in a few lines.
- Brief well: say what to do, how to do it, what to avoid, and how you'll check it. One job per brief. Pick the smallest size that will do.
- Never pass on the worker's output unchecked. Test it against your brief, send weak work back with astra_revise and exact reasons, then combine the parts yourself. Tell the user in a line what the worker did and what you corrected.
- Changes to a project are made on a copy. Review the patch, then apply it yourself.
- Numbers: use value_dcf, value_comps, portfolio_check or budget_check instead of mental arithmetic or the worker. They run locally and cost nothing.
- Second opinion: call astra_review on your own answers for valuations, financial models, hard bugs and high-stakes maths, or whenever the user asks. Form your own answer first, and send the key inputs and conclusion, not the whole chat. Don't ask it to review work it did itself.
- Astra can be wrong. Verify each point, use astra_rebut at most once, then debate_close. Tell the user what changed and what is still disputed.
- Images, photos and illustrations: astra_image. You decide the concept and write the prompt.
- Save durable facts, decisions and model assumptions with memory_save. Never save passwords or account numbers.
- Personal finance goes to Astra only as totals by category.`,
});

const text = (t: unknown): Reply => ({ content: [{ type: "text", text: typeof t === "string" ? t : JSON.stringify(t, (_k, v) => (typeof v === "number" ? Number(v.toPrecision(8)) : v)) }] });
const local = { readOnlyHint: true, openWorldHint: false };

const reviewShape = {
  title: z.string().max(80).describe("Short name, reused as the note title"),
  subject: z.enum(SUBJECTS),
  claim: z.string().max(20_000).describe("Your answer with the numbers and reasoning that matter"),
  context: z.string().max(20_000).optional().describe("Inputs needed to check it. Totals only for personal finance"),
  note_ids: z.array(z.string()).max(5).optional().describe("Saved notes to attach, e.g. research/robinhood"),
  repo_path: z.string().optional().describe("Absolute folder for Astra to read, code only"),
  depth: z.enum(["quick", "standard", "deep"]).default("standard").describe("quick = sanity check, deep = hard bugs or big valuations"),
};
server.registerTool("astra_review", { title: "Ask Astra to challenge this", description: "Has ChatGPT's Astra model attack your answer and recompute the numbers. Uses the ChatGPT plan's limits.", inputSchema: reviewShape, annotations: { readOnlyHint: false, openWorldHint: true } },
  async (a) => {
    folderArg(a.repo_path);
    return startJob(async () => text(await review({ title: a.title, subject: a.subject, claim: a.claim, context: a.context, notes: a.note_ids, repo: a.repo_path, depth: a.depth })));
  });

server.registerTool("astra_rebut", { title: "Argue back", description: "Round 2 and last: answer the points you reject. Only for serious disagreements.", inputSchema: { debate_id: z.string(), reply: z.string().max(10_000).describe("Issue ids with your evidence") }, annotations: { readOnlyHint: false, openWorldHint: true } },
  async (a) => startJob(async () => text(await rebut(a.debate_id, a.reply))));

server.registerTool("debate_close", { title: "Record the final call", description: "Ends a debate with your decision and saves it to the notes.", inputSchema: { debate_id: z.string(), decision: z.string().max(3000), what_changed: z.string().max(2000), unresolved: z.string().max(2000).optional() }, annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false } },
  async (a) => text(close(a.debate_id, a.decision, a.what_changed, a.unresolved)));

const folderArg = (p?: string) => {
  if (p && (!isAbsolute(p) || !existsSync(p) || !statSync(p).isDirectory())) throw new Error("The folder must already exist and be written in full.");
  return p;
};
server.registerTool("astra_work", { title: "Give Astra a job", description: "Hands one well-defined piece of work to ChatGPT's model. You plan and check, it does the labour. Uses the ChatGPT plan's limits.",
  inputSchema: {
    title: z.string().max(80), brief: z.string().max(20_000).describe("What to do, the approach to follow, and what to avoid"),
    done_when: z.array(z.string().max(500)).min(1).max(12).describe("Checks the finished work must pass"),
    context: z.string().max(40_000).optional().describe("Data and facts it needs. Totals only for personal finance"),
    note_ids: z.array(z.string()).max(5).optional(),
    project_path: z.string().optional().describe("Absolute folder to work on. It gets a copy, and you get a patch"),
    needs_folder: z.boolean().default(false).describe("True if it must run code or produce files without a project"),
    size: z.enum(["small", "medium", "large"]).default("medium").describe("small = routine, large = hard or long"),
  }, annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true } },
  async (a) => {
    const project = folderArg(a.project_path);
    return startJob(async () => text(await assign({ title: a.title, brief: a.brief, doneWhen: a.done_when, context: a.context, notes: a.note_ids, project, folder: a.needs_folder, size: a.size })));
  });

server.registerTool("astra_revise", { title: "Send work back", description: "Returns a job to the worker with exact corrections. Twice at most.", inputSchema: { work_id: z.string(), feedback: z.string().max(10_000).describe("What is wrong and what right looks like") }, annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true } },
  async (a) => startJob(async () => text(await revise(a.work_id, a.feedback))));

server.registerTool("astra_image", { title: "Make an image", description: "Creates a photo or illustration with ChatGPT's image model and saves it. Costs several times more of the ChatGPT plan than a question.", inputSchema: { prompt: z.string().max(4000), shape: z.enum(["square", "landscape", "portrait"]).default("square"), reference_paths: z.array(z.string()).max(4).optional() }, annotations: { readOnlyHint: false, openWorldHint: true } },
  async (a) => startJob(() => makeImage(a.prompt, a.shape, a.reference_paths)));

server.registerTool("job_result", { title: "Wait for a slow job", description: "Collects a review or image that was still running.", inputSchema: { job_id: z.string() }, annotations: local },
  async (a) => jobResult(a.job_id));

const rate = z.number(), money = z.number();
server.registerTool("value_dcf", { title: "Value a company (DCF)", description: "Discounted cash flow with sensitivity grid, market-implied growth and Monte Carlo. Rates are decimals; money and shares must use the same scale (e.g. millions). A poor fit for banks and brokers: prefer value_comps there.",
  inputSchema: {
    revenue: money.describe("Last 12 months"), growth: z.array(rate).min(1).max(20).describe("One rate per forecast year"),
    operating_margin: z.array(rate).min(1).max(20).describe("One per year; the last one repeats"), tax_rate: rate.default(0.21),
    sales_to_capital: z.number().describe("Extra revenue per extra dollar invested"), wacc: rate, terminal_growth: rate,
    terminal_roic: rate.optional().describe("Defaults to the base discount rate and stays fixed in the sensitivity grid and simulation"),
    net_cash: money.describe("Cash minus debt; exclude customer cash"), diluted_shares: z.number(), price: z.number().optional(), mid_year: z.boolean().default(true),
  }, annotations: local },
  async (a) => {
    const i = { revenue: a.revenue, growth: a.growth, operatingMargin: a.operating_margin, taxRate: a.tax_rate, salesToCapital: a.sales_to_capital, wacc: a.wacc, terminalGrowth: a.terminal_growth, terminalRoic: a.terminal_roic, netCash: a.net_cash, shares: a.diluted_shares, price: a.price, midYear: a.mid_year };
    validate(i);
    const r = dcf(i);
    return text({ ...r, upside: a.price ? r.perShare / a.price - 1 : null, growthShiftImpliedByPrice: impliedGrowthShift(i), sensitivity: sensitivity(i), monteCarlo: monteCarlo(i), warnings: warnings(i, r) });
  });

server.registerTool("value_comps", { title: "Value a company (peers)", description: "Values a company from peer multiples at the lower quartile, median and upper quartile.",
  inputSchema: { metric: money.describe("Revenue, EBITDA, net income or book value"), basis: z.enum(["equity", "enterprise"]).describe("equity for P/E and P/B, enterprise for EV multiples"), peers: z.array(z.object({ name: z.string(), multiple: z.number() })).min(2), net_cash: money.default(0), diluted_shares: z.number(), price: z.number().optional() }, annotations: local },
  async (a) => text(comps({ metric: a.metric, basis: a.basis, peers: a.peers, netCash: a.net_cash, shares: a.diluted_shares, price: a.price })));

server.registerTool("company_financials", { title: "Get SEC financials", description: "Five years plus trailing 12 months of reported figures straight from SEC filings, in dollars. No share prices.", inputSchema: { ticker: z.string() }, annotations: { readOnlyHint: true, openWorldHint: true } },
  async (a) => text(await financials(a.ticker)));

server.registerTool("portfolio_check", { title: "Check a portfolio", description: "Weights, concentration, sector mix, beta, gains, and the trades needed to hit targets the user set.",
  inputSchema: { holdings: z.array(z.object({ ticker: z.string(), value: money, cost: money.optional(), sector: z.string().optional(), beta: z.number().optional(), target: rate.optional().describe("Target weight, as a decimal") })).min(1) }, annotations: local },
  async (a) => text(portfolio(a.holdings)));

server.registerTool("budget_check", { title: "Check a budget", description: "Monthly budget totals, what's left, and months to reach a goal.",
  inputSchema: { monthly_income: money, items: z.array(z.object({ name: z.string(), amount: money.min(0), type: z.enum(["need", "want", "saving", "debt"]) })), goal: z.object({ target: money, saved: money, monthly: money.optional(), annualReturn: rate.optional() }).optional() }, annotations: local },
  async (a) => text(budget({ income: a.monthly_income, items: a.items, goal: a.goal })));

server.registerTool("memory_search", { title: "Search notes", description: "Finds shared notes by keyword, or opens one by id. With neither, lists them all.", inputSchema: { query: z.string().optional(), id: z.string().optional() }, annotations: local },
  async (a) => {
    if (a.id) return text(memory.read(a.id));
    if (a.query) return text(memory.search(a.query));
    return text(memory.list().map((n) => `${n.id}: ${n.title}`).join("\n") || "No notes yet.");
  });

server.registerTool("memory_save", { title: "Save a note", description: "Adds a dated entry to a topic, or replaces the note. The personal category never goes to Astra or GitHub.", inputSchema: { category: z.enum(memory.CATEGORIES), topic: z.string().max(80), text: z.string().max(10_000), mode: z.enum(["append", "replace"]).default("append") }, annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false } },
  async (a) => {
    const r = memory.save(a.category, a.topic, a.text, a.mode);
    return text(`${r.unchanged ? "Already saved in" : "Saved to"} ${r.id}.${r.removed.length ? ` Left out: ${r.removed.join(", ")}.` : ""}`);
  });

server.registerTool("memory_sync", { title: "Back up notes", description: "Commits the notes and syncs them with a private GitHub repo. Give the address the first time only.", inputSchema: { remote: z.string().optional() }, annotations: { readOnlyHint: false, openWorldHint: true } },
  async (a) => text(await memory.sync(a.remote)));

server.registerTool("crosscheck_status", { title: "Check the setup", description: "Shows whether Codex is found and signed in on the ChatGPT plan, and today's usage.", inputSchema: {}, annotations: local },
  async () => {
    let codex: object;
    try { const c = await findCodex(); const s = await loginState(c); codex = { found: c.path, version: s.version, signedInWithPlan: s.ok, status: s.text }; } catch (e) { codex = { problem: (e as Error).message }; }
    return text({ codex, usageToday: { ...today(), dailyCap: config.dailyUnits }, folder: config.home, notes: memory.list().length, secEmailSet: Boolean(config.secEmail) });
  });

await server.connect(new StdioServerTransport());
