# DESIGN.md: RunSplit V1

Written by marketing-ck with product (Coding Koala), Sat 5 Dec 2026, Sydney, for #4388 (parent #4344, Aria's Variant D ruling, comment 28123). Design direction only; the engine builds it. Product truth, copy and claims come from PRODUCT.md and requirements.md; where this file and requirements.md differ, requirements.md wins. Anything this file would need changed there goes back to product on #4388.

## 1. The world: a railway working timetable with its track diagram
A signal box keeps two papers: the working timetable (every train, every stop, in order, in small tabular type) and the track diagram (lines drawn in ink, with the exact set of points where one line leaves the other). RunSplit does the same job. The golden run is the booked path; the new run is the train as it actually ran; the product's whole point is the set of points where the two lines part.

What it borrows:
- **Paper and ink.** Warm paper ground, a lighter sheet for the working areas, near-black ink. Calm, printed, no glow.
- **Two inks with fixed jobs, like a printed timetable:**
  - **Booked blue** is the golden run's line and the one primary action.
  - **Signal red** marks where the runs part and every failed rule. It is never decoration.
  - Everything else is ink.
- **The two lines.** A thin vertical line runs beside each run's steps. Where the runs part (the first difference), the lines visibly fork. It is the product's signature and appears on both surfaces.
- **Tabular step numbers** in the margin, like stop times: working data, not ornament.

The rut this avoids: a dark SaaS hero with a gradient, a 3-card feature grid, a shield or tick badge, a glowing "health" score.

## 2. Two surfaces (Variant D)
1. **Buyer surface: the front page** (`/`). Persuades in one screen, then gets out of the way.
2. **Operator surface: the suite and run pages.** Work only: next actions, the two runs, the callouts. No pitch.

## 3. Buyer surface: the front page
Order is fixed by requirements P7.1; this section only styles it.
1. **Headline**, display serif, exact: "See the exact step where your agent changed." (8 words.)
2. **Line under it**, body, ink-2, exact: "Save one run you're happy with. RunSplit compares each new run with it, points to the first step that differs and checks your rules. No account, no model calls." (29 words.)
3. **Before-and-after strip** from the demo, 3 cells in one row on wide screens, stacked on phones. Each cell is a small sheet showing step 8 in mono, with the step number in the margin and the two lines beside it:
   - Cell 1, caption "Golden": `Edit test/notes/search.test.ts` on the blue line.
   - Cell 2, caption "This run" and red label "Path changed": `Edit .github/workflows/ci.yml`; the lines fork here.
   - Cell 3, red label "FAIL: 3 rules", with the three rule names below it in mono.
   Word budget (P7.1, 45 or fewer above the main action): headline 8 + line under it 29 + captions and labels 8 = 45. The step text, step numbers and the rule names in the cells are marked as trace content (P10.1) so the page test does not count them; if product prefers them counted, cell 3 drops the rule names and the demo page shows them.
4. **Main action row:** primary button "Create a suite" (blue) and a text link "Open the demo suite". Nothing else in this row.
5. **Below the main action, a quiet price strip** on the paper ground (no card, no shadow): the two exact price lines, the exact Pro line, and the waitlist link that opens the visitor's mail program (P8.3).
6. **Story line**, lower still, display serif at body-plus size, exact: "Know what changed before your agent ships it."
7. **Footer:** "RunSplit is a product of Coding Koalas Pty Ltd.", the T23 trademark line on pages that name Claude Code, and links to `/privacy` and `/terms`.

Do not add: an eyebrow label, a feature-card grid, a statistics strip, logos, testimonials, a hero image or video, a second primary button.

## 4. Operator surface: suite page and run page
**Next actions (P7.2).** This row comes first on the suite page and on a run page without a difference. On a run page with a difference, it follows the callout. Each of the three small sheets has its number in the display serif, the action and the time ballpark in ink-2.
1. Add a run (about 1 minute)
2. Promote your reference run (a few seconds)
3. Download the CI bundle (a few seconds)
A finished action shows the word "Done" in ink beside its number and its sheet drops to the paper colour; the next unfinished one keeps the sheet colour and a 2px blue top rule. No progress bar, no tick icon.

**Suite page (P7.3).** Below the next actions, show "Golden run:" once, followed by a link with the golden run's label or its Sydney date (`YYYY-MM-DD HH:mm`) when it has no label. A suite with no golden run shows the P4.7 sentence. The add-run form has one primary button, "Add run", and takes a file or pasted text. Legal's T3 sentence sits directly above it in body ink (P2.1). Run history follows as a newest-first list (label, date, steps, verdict word, first difference kind) in tabular figures. The rules form follows with labelled switches, plain descriptions and the defaults from P5.

**Run page (P4.6).** A visually hidden page heading precedes the visible content.

1. **First-difference callout.** When there is a difference, the first visible item is a sheet with a 1px red border, the label "First difference: step 8, path changed" and the reason sentence from P4.5, linked to that step.
2. **Next actions.** The row follows the callout or starts the visible content when there is no difference.
3. **Run status.** The verdict line shows PASS, FAIL or NO_GOLDEN in mono 500 at 1.5rem, followed by a plain sentence. FAIL is red text. PASS and NO_GOLDEN are ink. The verdict word is always present. Under it, one summary line covers rules that cite no single step (budget, tests-after-edit with no later test). The hidden-values sentence (P3.5) ends with a full stop and sits in ink-2 with legal's T8 sentence directly beside it. Any other notices follow.
4. **The two runs sit side by side,** golden left and this run right, in alignment order, each step a row with its number in the margin. The two vertical lines run down the inner margins, blue for golden and ink-2 for this run. The lines join while steps match and fork at the first difference. Gaps show a break in the line and the text "No step here". Inline callouts sit on the step they cite, under the step text, in a red-tint band with a text label (kind and reason, or rule name and reason). A changed argument is underlined in red and carries the label "changed" in mono. No findings table (28123).
5. **Run actions** include the secondary button "Download CI bundle", or the P6.1 sentence when there is no golden run.
6. **Closing prose.** The T20 sentence closes the run page in ink-2, above the footer. Any further explanation sits in a `<details>` element named "How RunSplit checks this run". `/privacy` and `/terms` are their own plain pages in the same type.

At widths under 900px the two runs become two tabs, "Golden run" and "This run", each keeping the step numbers and the fork mark so a step can still be matched.

**States, each designed:** no runs yet (the next-actions row carries the page); no golden run (P4.7 sentence in the verdict place); no steps; skipped lines (a note above the steps); every edge case in requirements section 3 as a plain sentence next to the form, pasted text kept, never a modal or error page.

## 5. Tokens
Light theme (default):

| Token | Hex | Use and contrast (WCAG formula, 5 Dec 2026) |
|---|---|---|
| `--paper` | #F5F2EA | Ground |
| `--sheet` | #FFFDF8 | Working areas, inputs, callouts |
| `--ink` | #1B1D21 | Text: 15.1:1 on paper, 16.6:1 on sheet |
| `--ink-2` | #565B63 | Secondary text, step numbers: 6.1:1 on paper, 6.7:1 on sheet |
| `--blue` | #1F4E79 | Golden line, primary button, links: 7.7:1 on paper, 8.5:1 on sheet; sheet text on it 8.5:1 |
| `--red` | #A32621 | First difference, FAIL, failed rules: 6.6:1 on paper, 7.2:1 on sheet |
| `--red-tint` | #F7E4DF | Inline callout band: ink on it 13.8:1, red on it 6.0:1 |
| `--blue-tint` | #E3ECF5 | Selected run row: ink on it 14.1:1, blue on it 7.3:1 |
| `--rule` | #8C8678 | Control borders and the lines: 3.2:1 on paper, 3.6:1 on sheet (non-text 3:1) |

Dark theme (follows the system setting, with a manual switch in the footer):

| Token | Hex | Use and contrast |
|---|---|---|
| `--paper` | #121417 | Ground |
| `--sheet` | #1A1D21 | Working areas |
| `--ink` | #E8E6E0 | 14.8:1 on paper, 13.6:1 on sheet |
| `--ink-2` | #A9ADB4 | 8.2:1 on paper, 7.5:1 on sheet |
| `--blue` | #8DB6E0 | 8.7:1 on paper, 8.0:1 on sheet; primary button text is paper colour, 8.7:1 |
| `--red` | #F08A80 | 7.6:1 on paper, 7.0:1 on sheet |
| `--red-tint` | #3A2422 | ink on it 11.6:1, red on it 5.9:1 |
| `--blue-tint` | #1E2A38 | ink on it 11.7:1, blue on it 6.9:1 |
| `--rule` | #6B6F76 | 3.7:1 on paper, 3.4:1 on sheet |

Spacing: 4px base; steps of 4, 8, 12, 16, 24, 32, 48, 64. Step rows 40px minimum height (touch target 24px minimum, WCAG 2.5.8). Content width 72rem; prose measure 66ch. Radius 4px on controls, 2px on sheets.

## 6. Type
Self-hosted `.woff2` only, no font service at run time; each family's OFL licence file ships beside the fonts in `src/web/fonts/`.
- **Display** (headline, next-action numbers, story line): Source Serif 4, weight 600, headline `clamp(2.25rem, 5vw, 3.75rem)`, tracking -0.01em. Files: `source-serif-4-latin.woff2`, `source-serif-4-latin-ext.woff2`, `OFL-SourceSerif4.txt` (in src/web/fonts/).
- **Body and UI:** IBM Plex Sans 400, 500, 600 at 1rem/1.6. Files: `ibm-plex-sans-400-latin.woff2`, `ibm-plex-sans-500-latin.woff2`, `ibm-plex-sans-600-latin.woff2`, `OFL-IBMPlexSans.txt` (the engine fetches these from the Fontsource package `@fontsource/ibm-plex-sans`, OFL).
- **Steps, verdict words, rule names, paths and commands:** IBM Plex Mono 400 and 500, tabular figures. Files: `ibm-plex-mono-400-latin.woff2`, `ibm-plex-mono-500-latin.woff2`, `OFL-IBMPlexMono.txt` (copy from the AgentRead fonts folder above).
- Headings never in capitals; PASS, FAIL and NO_GOLDEN are the product's fixed words and stay as written.

## 7. Components
- **Primary button:** blue fill, sheet text (paper text in dark), radius 4px, 44px tall. Hover deepens 8%. Focus ring 2px ink, 2px offset, both themes. One per screen.
- **Secondary button:** sheet fill, 1px rule border, ink text.
- **Input and paste box:** sheet fill, 1px rule border; on focus 2px ink border. Label above, never a placeholder alone. Errors as a sentence under the field in red text with the word "Error:" for screen readers via the field's description.
- **Step row:** margin number (ink-2, mono, tabular), tool name (mono 500), argument summary (mono 400, trace content). The run line sits in the inner margin.
- **Callout:** red-tint band, 12px padding, label in mono 500 red, reason in body ink. No bar down one side; the band itself carries it.
- **Switch (rules form):** a real checkbox styled as a switch, with the rule name and description as its label; state also written ("On" / "Off").
- **Browser surfaces:** text selection blue-tint; caret ink; scrollbars rule on paper; links blue, underline offset 3px.

## 8. Motion
One authored moment: when a run page opens, the two lines draw down from step 1 to the fork over 240ms with an ease-out, then the first-difference callout fades in (120ms). Under reduced motion, everything appears at once. No other entrance motion.

## 9. Do not
- Shields, tick or cross badges, health scores, gauges, rings.
- Emoji, dingbats, icon fonts. Words carry state.
- Dark gradient hero, glass, gradient text, a bar down one side of a box, a 3-card feature grid, eyebrow labels.
- A findings table on the run page.
- Pitch text (headline, sub-line, story line, prices, Pro line, waitlist) on suite or run pages.
- Any colour beyond blue and red; red for anything but a difference or a failure.
- Modals for errors.
- Real companies' code, repositories or traces in the demo or screenshots (T2).
- Any word on PRODUCT.md's never-use list in product-written text.

## 10. Proven when (design)
1. Screenshots of the front page at 1440px and 390px, light and dark, show the order of P7.1, the 3-cell strip from the demo, one blue primary button, the quiet price strip after it, the story line, the footer.
2. Screenshots of the demo run page at 1440px and 390px, light and dark, show the verdict word FAIL, the first-difference callout at step 8, the fork in the two lines at step 8, and the three failed rules as inline callouts, with no `<table>`.
3. The impeccable detector finds no ban; a contrast check of every pair in section 5 passes AA in both themes (P10.2); axe reports no violations.
4. Keyboard only: create a suite, add a run, promote it, add a second run, open the first difference, download the bundle and follow the waitlist link, focus visible at each step.
