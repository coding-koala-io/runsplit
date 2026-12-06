# Product

RunSplit V1. Written by product (Coding Koala), Sat 5 Dec 2026, Sydney, for Aria's launch brief #4344. Sources: the strategist's positioning brief (hq strategy/2026-12-05-tracegate-v1-positioning-4345.md), legal's guardrails (hq legal/2026-12-05-tracegate-v1-guardrails-4346.md, rules T1 to T31), the accountant's price wording (#4347), it-ops' setup (#4348), and Aria's rulings on #4344 (PostgreSQL, comment 28029; Variant D dual-actor UI, comment 28123). The testable promises are in requirements.md; that file wins over this one where they differ. Both files move into the repository (integrity/product/) when the build starts.

## Platform
web (local service) plus a command-line check and a CI script

## Stack
- Bun at the version the current engine release pins for its host: 1.4.2 (Engine 15.2.2, commit 5eb76f3c, package.json `bun@1.4.2`). The brief's 1.4.4 is replaced by this (chief of staff, #4344).
- PostgreSQL 17 on this machine through Bun.sql (Aria, #4344). The app reads `DATABASE_URL`; on this machine the start task fills it from `TRACEGATE_DATABASE_URL`. Tests use only `TRACEGATE_TEST_DATABASE_URL` (database `tracegate_test`). Login `tracegate_app`, no admin rights (it-ops, #4348).
- Local address http://127.0.0.1:5250/ and http://tracegate.local/ (it-ops, #4348).
- No public hosting, accounts, email sending or payment provider in V1. Everything else about the stack is delivery's and the engine's call.

## Users
Hypotheses, not buyer quotes. No buyer interviews exist yet.
1. **Agent engineer (the V1 user).** Builds or maintains the team's coding or workflow agent. Owns the traces and feels a regression first. Wants to know which step changed after a model, prompt or tool update.
2. **Engineering lead (the Pro buyer, later).** Wants "did this change break our agent?" answered before a merge, without reading 40 tool calls by hand. Sets the side-effect rules.
3. **CI or platform engineer.** Wires the check into the pipeline; needs a script that runs offline and exits 0 or 1.

## Product Purpose
A person keeps named suites of agent runs. One run per suite is the golden run. Each new run (from the web form, the API or the command line) is compared with the golden run. RunSplit shows:
1. the first step where the two runs differ, and why (a different tool, changed arguments or paths, a missing test step);
2. the two runs side by side, step by step;
3. the result of the suite's side-effect rules (tests after the last edit, allowed write paths, forbidden commands, budgets, failed final steps);
4. PASS or FAIL, and a download with the golden trace, the rules, a report and a script that runs the same check in CI.
Secrets, emails and phone numbers are hidden before anything is stored. No model is called.

Success in V1 is counted on our own machine (strategist section 6): suites created by someone other than the seed and runs per suite (the main measure), FAIL runs split by divergence and rule, bundle downloads per suite, ingest formats used and failed ingests, and Pro waitlist joins per 10 suites. No targets until 50 suites exist.

## Positioning
Lead with "the exact step where your agent changed", plus "no account, no SDK, no model calls". Sell the rules and the timeline, not the diff: free tools (TracePact, EvalView, tracediff) already diff runs (strategist, [seen] 5 Dec 2026). The gap to prove in the build is the three together: local with no account; plain rules a lead sets in a form; a browser timeline that marks where the runs split. Any comparison with other tools keeps "of the tools we checked" and a dated source (legal T22). Never "only", "first" (as a market claim), "best" or "better than". Strongest practical point: V1 reads Claude Code's own session files, which the agent already writes, so no SDK is needed.

## Pro Cloud CI Sync (the one line the page needs, strategist's blocking item)
"Pro Cloud CI Sync (planned): keeps your team's golden runs and rules in one shared place, so CI in every repository checks against the same baseline, with run history across repositories." This says what Pro adds over the free local app and the free CI script; it makes no claim about other tools. The waitlist goes on the page only with this line, and legal reads it before first publish.

## Operating Context
- The agent engineer is at a desk after a change to a model, prompt or tool, with a trace file from a good run and one from a new run.
- The lead reads one screen and decides whether to merge. The report must make sense to someone who did not make the run.
- In V1, only Coding Koalas' own test traces and the seeded demo are loaded (legal T1, T2). Never client or employer traces.
- Launch channels (later): Product Hunt, Show HN, the Claude Code, Cursor and MCP communities. There is no route for an outside developer to get RunSplit yet; that is decision D1 at the founder gate.

## Capabilities and Constraints
In V1 (each one is a promise in requirements.md):
- Suites: create, rename the description, delete. Runs: add, promote to golden, delete. Deletes remove every row at once (T10).
- Five input formats, each proven by a fixture: RunSplit JSONL, Claude Code session JSONL, OpenTelemetry-style span JSON, MCP tool-call JSON, and a plain JSON array of steps.
- Fixed comparison and five rule kinds; no model calls.
- A CI bundle (.zip) with a script that reads only, needs no packages and runs offline.
- Pro waitlist mailto link to `CONTACT_EMAIL`. The visitor's mail program opens. RunSplit stores no email and takes no payment.
- Usage counts with no trace content (T13).

Not in V1: accounts, sign-in, API keys, sharing links, public pages, badges, public hosting, live blocking of an agent while it runs, fetching traces from any address, running anything a trace names, payments, email sending, the Pro sync itself.

## Brand Commitments
- Name: RunSplit. Footer, exact: "RunSplit is a product of Coding Koalas Pty Ltd." (accountant, #4347).
- Prices, exact (#4347): "Free: runs on your machine, no account." and "Pro Cloud CI Sync: A$49 a month, including GST. Waitlist only: no payment is taken now." Never an ex-GST figure, "plus GST" or "from A$49".
- Front page lines (Variant D: headline of 12 words or fewer, 45 prose words or fewer above the main action):
  - Headline: "See the exact step where your agent changed."
  - Under it: "Save one run you're happy with. RunSplit compares each new run with it, points to the first step that differs and checks your rules. No account, no model calls."
  - Lower on the page (story): "Know what changed before your agent ships it."
  - "Runs on your machine" ships only after the storage test passes (P9 in requirements.md); "works with Claude Code" only for formats with a passing fixture (T23).
- Words we may use (legal T19): "compares a new run with your golden run", "shows the first step where they differ", "checks a recorded trace against your side-effect rules", "fails the CI check when a rule fails", "flags", "finds the first difference", "regression check", "your rules", "no account", "no model calls", "free".
- Words we never use (legal T18, strategist section 5): "secure", "safe", "safety", "guaranteed", "guarantees", "certified", "verified", "approved", "trusted", "prevents", "stops", "blocks", "protects", "catches every regression", "complete", "100%", "all", "assurance", any compliance standard, "only", "first" as a market claim, "best", "better than".
- PASS and FAIL mean the rules only: no "healthy", "good" or "clean", no green shield or tick badge (T21). No emoji or dingbats anywhere (Aria, comment 28123).
- Other companies' names as plain text only, no logos; Retrace always named with its address (T22); the trademark footer (T23) on any page that names them.

## Evidence on Hand
None of our own: no customers, testimonials, usage numbers or logos. Do not invent any. Competitor facts only as in the strategist's table, with its date (5 Dec 2026). The demo suite and every screenshot use our own invented traces (T2).

## Product Principles
1. The first difference is the product. Everything on the run screen points at that step.
2. Never block the user. A bad file, an unknown format, a huge trace or a missing golden run each end in a plain sentence, a next step and whatever check can still run.
3. Claim only what is true today: these formats, these rules, this trace.
4. Hide before keeping. Secrets are replaced before the first write, anywhere.
5. Same trace in, same verdict out: the app, the command line and the CI script agree.

## Accessibility & Inclusion
WCAG 2.2 AA: text contrast 4.5:1 (large text 3:1) in light and dark themes, full keyboard use, visible focus, screen-reader names for every control, step and finding, and colour is never the only sign of PASS, FAIL or a difference. Respects reduced motion.
