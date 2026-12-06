Draft by delivery from PRODUCT.md; product to confirm.

# Actor contexts: RunSplit V1

Drawn from the Users section of `integrity/product/PRODUCT.md` (hypotheses, not buyer quotes). RunSplit has two
contexts in which a person meets it (Variant D, Aria on #4344, comment 28123). Each page serves one context only.

## 1. Front visitor (persuade)

- **Where:** the front page (`/`).
- **Who:** an agent engineer or an engineering lead who has not used RunSplit yet and is deciding whether to try it.
  - Agent engineer (the V1 user): builds or maintains the team's coding or workflow agent and feels a regression
    first.
  - Engineering lead (the Pro buyer, later): wants "did this change break our agent?" answered before a merge.
- **What they need from the page:** to understand in one screen what RunSplit does for them, then one main action
  to start (create a suite) or a way to look first (the demo suite). The Pro waitlist is for the lead.
- **What the page does not do:** operate anything beyond starting a suite and joining the waitlist.

## 2. Inside operator (operate)

- **Where:** the suite page (`/suites/:slug`) and the run page (`/suites/:slug/runs/:runId`), plus the command line
  and the CI bundle.
- **Who:**
  - Agent engineer: adds runs, promotes the golden run, reads which step changed after a model, prompt or tool
    update.
  - Engineering lead: sets the suite's side-effect rules and reads one run page to decide whether to merge, without
    reading every tool call.
  - CI or platform engineer: downloads the CI bundle and wires the check into the pipeline; needs a script that
    runs offline and exits 0 or 1.
- **What they need from the pages:** the next action, the two runs and the findings. No pitch text.
