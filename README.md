# EEZE Crosscheck

*An EEZE Research project.*

Crosscheck puts two AIs on one team with a clear boss. Claude is the manager: it plans the job, splits it up, and decides. Astra, ChatGPT's top model, is the worker: it does the pieces it's handed and tries to break the answer before you rely on it.

It's an MCP server that runs on your computer and plugs into the Claude app. Astra is reached through the Codex CLI.

- **Work:** Claude writes a brief with checks the result must pass. Astra does the job, Claude reviews it, and weak work goes back, twice at most.
- **Debate:** when the stakes are high, Astra attacks Claude's answer. They argue for two rounds at most, Claude makes the final call, and the decision is saved.

It uses the Claude and ChatGPT plans you already pay for. There are no API keys.

```mermaid
flowchart LR
  You --> Claude[Claude app]
  Claude <--> Server[Crosscheck]
  Server --> Finance[Finance engine, local]
  Server --> Notes[(Shared notes)]
  Server --> SEC[SEC filings]
  Server -->|brief or claim| Guard[Privacy guard and daily cap] --> Codex[Codex CLI] --> Astra
  Astra -->|result with evidence| Server
```

## What it does

| Tool | Use |
|---|---|
| `astra_work`, `astra_revise` | Hand over a job, check it, send it back with corrections |
| `astra_review`, `astra_rebut`, `debate_close` | Challenge an answer, argue back once, record the final call |
| `value_dcf` | DCF with a sensitivity grid, market-implied growth and a 10,000-run Monte Carlo |
| `value_comps` | Value from peer multiples |
| `company_financials` | Five years plus the trailing 12 months from SEC filings |
| `portfolio_check`, `budget_check` | Concentration, sectors, beta, rebalancing, savings goals |
| `astra_image` | Images from the ChatGPT plan |
| `memory_search`, `memory_save`, `memory_sync` | Shared notes as plain Markdown, backed up to a private repo |
| `job_result`, `crosscheck_status` | Wait for slow answers, check the setup |

## Install

You need the Claude desktop app and Codex, signed in with ChatGPT. Crosscheck uses the newest Codex it can start, including the one inside the ChatGPT desktop app on Windows. If you don't have one:

```
npm install -g @openai/codex
codex login
```

1. Download `eeze-crosscheck.mcpb` and open it. Claude shows an install screen.
2. Add your email if you want SEC filings, then turn the extension on.
3. Ask Claude: **"Check my Crosscheck setup."**

For Claude Code, run this in the project folder:

```
npm install
npm run build
npm run setup:code
```

To build an extension that carries its own Codex, unpack an official platform package and pass its folder:

```
npm pack @openai/codex@0.177.4-win32-x64
tar xzf openai-codex-0.177.4-win32-x64.tgz
npm run pack -- package
```

## Design choices

**Plan limits are the scarce resource.** Maths runs locally. Repeated questions come from a cache. Quick checks use a smaller model, a clean review skips round two, and a daily cap stops runaway use. Codex normally sends its own long instructions and tool list with each question, and Crosscheck removes most of that.

**It can't bill you through an API key.** Keys are removed from the environment before Codex starts, and it refuses to run unless Codex is signed in with a ChatGPT plan. If you've bought ChatGPT credits, Codex may still use those.

**Slow answers don't get lost.** A hard review can take longer than the app allows for one tool call, so long work becomes a job that Claude collects later.

**The manager can't be fooled by a tidy report.** Every job carries its own checks, and the worker has to give evidence for each one. Missing checks are flagged. Claude is told the work is unreviewed until it has looked for itself.

**The worker can't break your project.** It gets a copy without secrets or bulky folders, and Claude gets back a patch to review.

**The reviewer stays independent.** Astra has to work out its own answer before comparing. It's told to return nothing when nothing is wrong, because a critic that always finds something is useless.

## Privacy

- Card numbers, SSNs, account numbers, emails and keys are removed before anything goes to Astra. This is pattern matching, so treat it as a backup.
- Text that looks like a list of bank transactions is refused.
- Notes in `personal` never go to Astra or GitHub.
- Text reviews and text jobs give Codex no shell. Code reviews give it a read-only one. Jobs with files can only write in their own folder. These limits stop changes, but they don't stop Codex reading files elsewhere on the computer.
- Sync refuses public GitHub repos.

## Limits

- It can't record chats on its own. Claude saves what matters when it decides to or when you ask.
- It needs the desktop app, so it doesn't work on a phone.
- There are no live share prices.
- A DCF is a poor fit for banks and brokers. Use peer multiples there.
- Two models agreeing doesn't make something true. This isn't financial advice.

## Tests

`npm test` covers the finance maths, privacy rules, note syncing and previews. The end-to-end tests run the built server through a real MCP client and the real Codex CLI with a fake model behind it:

```
npm run build
CROSSCHECK_E2E_CODEX=/path/to/codex npm test
```
