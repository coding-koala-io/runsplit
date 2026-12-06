# TraceGate

TraceGate (Coding Koalas) keeps named suites of agent runs with one golden run each. Every new run, from the
web form, the API or the command line, is compared with the golden run: TraceGate shows the first step where the
two runs differ and why, the two runs side by side, the result of the suite's side-effect rules, PASS or FAIL,
and a CI bundle that runs the same check offline. No account, no model calls. Story: HQ #4344.

Version 1 runs as a local service only: http://127.0.0.1:5250/ (local name tracegate.local). No public hosting,
accounts, email sending or payment provider in version 1.

## Where things are

- Product records: `integrity/product/` (`PRODUCT.md`, `requirements.md` with the P promises and their
  "Proven when" checks, `actor-contexts.md`). Where `PRODUCT.md` and `requirements.md` differ, `requirements.md`
  wins.
- Design: `DESIGN.md` at the root (tokens, type, components, the two surfaces). Where it differs from
  `requirements.md`, `requirements.md` wins.
- Module records: `docs/integrity/modules/<id>/manifest.yaml` and optional `knowledge.md` in the same folder
  (none yet).
- The app: `src/`, with `src/modules/<id>/` matching each module's owned paths. Colours live only in
  `src/web/tokens.css`. Fonts and their OFL licence files are in `src/web/fonts/`.
- Tests: `tests/**/*.test.ts`, run with Bun.
- Engine commands: `integrity/commands.json`, `integrity/prepare/`, `integrity/checks/`, `integrity/tests.ts`
  and shared helpers in `integrity/lib/`. The Integrity OS engine runs them; agents do not run servers or
  full suites themselves.

## Rules

### Requirement rules

- FORM-1: Submit buttons are always clickable; pressing one with missing or wrong input shows a line at the top and a message beside each wrong field, keeps what was typed, and the server checks the same fields; a button is greyed only when the action is impossible, and then says why (foundation rule 1, G-USABLE, G-NEXT-STEP).
- LAYOUT-1: Every page has exactly one header and one footer, each item in them shows once, and the logo or product name links to the front page (foundation rule 2, G-USABLE).
- LAYOUT-2: No page is wider than the screen, and the header never scrolls sideways; when its items do not fit it uses a menu button (foundation rule 3, G-REACHABLE).
- CONTACT-1: Every email address shown is a click-to-write link built from one stored value (CONTACT_EMAIL), and so is any phone number or street address added later (foundation rule 4, G-REACHABLE).
- PAGE-1: Every page and screen has one clear purpose and one main action (foundation rule 5, G-USABLE).
- COMPONENT-1: One component per kind of thing across all pages (foundation rule 6, G-USABLE).
- UI-1: Ship zero emoji or decorative dingbats in product UI, copy, labels or empty states; words carry state, and icons come only from the design system's vector icon set (Variant D craft floor; Aria, #4344 comment 28123; checked by `integrity/checks/25-craft-floor.ts`).
- ADHD-1: Keep explanatory prose above the primary interactive control on any screen or dialog to at most 45 words (Variant D craft floor; requirements P7.1).
- MSG-1: Every user-facing message comes from one message list, in plain, warm words saying what happened and what happens next (foundation rule 9, G-NEXT-STEP).
- TRUE-1: No invented numbers, prices, time limits, credits or claims: only the exact wording in `integrity/product/`; placeholder values never reach the product (foundation rule 10, G-TRUE).
- TRUE-2: A saved change shows on the next page load everywhere it appears (foundation rule 11, G-TRUE).
- SAFE-1: Forms ask only for the personal details the job needs (the waitlist asks for an email only); passwords, sign-in links, session and cookie values are never logged (foundation rule 12, G-SAFE).
- LAYOUT-3: Pages line up with the header's edges, and running text keeps a comfortable reading width (foundation rule 15, G-USABLE).
- PROMISE-1: Every change that adds or changes what visitors or operators can do names the promise it serves and updates that promise and its "Proven when" line in `integrity/product/` in the same change; a change with no promise behind it proposes a new promise for the founder (foundation rule 16, all goals).
- PRIVACY-1: Because the waitlist collects an email, the product has a privacy page saying what is kept, why and for how long (foundation rule 17, G-SAFE).
- SEO-1: Each page has its own title and description, and each font file loads once (preload and stylesheet name the same file); robots.txt, a sitemap and the Lighthouse SEO gate wait until a public address exists (foundation rule 18 and rule 14, local-only V1 per HQ #4210, G-REACHABLE).

### Technical rules

- BUN-1: The app, its lock file and the engine commands run on Bun 1.4.2, the engine host pin (requirements section 0); `package.json` pins `bun@1.4.2` and the commands refuse any other version.
- DB-1: PostgreSQL is reached only through Bun.sql; every transaction is short and stays inside one request, because a Bun 1.4.2 idle timeout can close a connection a transaction is holding (requirements section 0, #3167).
- TEST-DB-1: Tests read only `TRACEGATE_TEST_DATABASE_URL`, never `DATABASE_URL`, and refuse to run when that database's name does not end in `_test`; test files that need it are listed in DATABASE_TEST_FILES in `integrity/tests.ts` (requirements section 0).
- PKG-1: fflate is the only runtime package; the CI bundle's `check-trace.mjs` uses no packages at all and runs offline (PRODUCT.md capabilities, requirements P6).
- FONT-1: Fonts are self-hosted `.woff2` files from `src/web/fonts/` with their OFL licence files beside them; no font, script or style service is loaded at run time (DESIGN.md section 6).
- CRAFT-1: `integrity/checks/25-craft-floor.ts` fails on any emoji or dingbat character in text files under `src/`, on a colour written as a value (# hex, rgb(), rgba(), hsl(), hsla()) under `src/` outside `src/web/tokens.css`, and on a missing `DESIGN.md` or `integrity/product/actor-contexts.md`.
- BUILD-1: The type check (`integrity/checks/40-build.ts`) passes on the locked packages.
- QUICK-1: A quick test file runs in at most 5 seconds (median) and well under 1 GB of memory; a heavier test file is listed in FULL_ONLY_TEST_FILES in `integrity/tests.ts` and runs only in the full tests.
