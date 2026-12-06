# RunSplit legal pages
Source: legal #4490 (hq products/tracegate/2026-12-06-runsplit-pages.md), as quoted in Story #4491.

## /privacy

# Privacy

Last updated: {date}

RunSplit is made by Coding Koalas Pty Ltd (ABN 67 668 775 433, Sydney, Australia). This copy of RunSplit runs on your machine.

**What stays on your machine.** Traces, suites, rules, reports, CI bundles and usage counts are saved in your own database. RunSplit sends none of it to us or anyone else, and it doesn't call an AI model. We can't see, change or delete anything in your copy.

**Keys and personal details.** Before saving a trace, RunSplit hides keys, passwords, email addresses and phone numbers it recognises. It can miss some. Check a trace before you add it, and don't add traces you aren't allowed to share.

**Usage counts.** Your copy counts, for your own use: the time, input format, number of steps, verdict, the names of failed rules, whether a bundle was downloaded, and the suite's internal number. A failed upload records the time and the reason. The counts hold no trace text, paths, commands, suite names or secrets, and are deleted after 12 months.

**If you email us.** If you email hello@codingkoala.io, for example to join the Pro Cloud CI Sync waitlist, we keep your email address and message. We use them to reply, and to tell you when Pro Cloud CI Sync opens if you asked to join. Our inbox is run by Google LLC in the United States, so your email may be stored outside Australia. We don't sell or share your details for anyone else's marketing. Email us any time to see, correct or delete what we hold, or to leave the waitlist. We reply within 30 days.

**Complaints.** Email hello@codingkoala.io first. If you're not happy with our answer, contact the Office of the Australian Information Commissioner (oaic.gov.au).

**Changes.** If we change this page, we update the date at the top.

## /terms

# Terms of use

Last updated: {date}

RunSplit is made by Coding Koalas Pty Ltd (ABN 67 668 775 433, Sydney, Australia). Your use of RunSplit is covered by the licence in the LICENSE file that came with it, and by these terms.

**The licence.** RunSplit's source code is available under the Functional Source License, Version 1.1, with MIT as the future licence (FSL-1.1-MIT). In short:
- you may use, copy, change and share RunSplit for any purpose except a competing use, which means offering it, or something substantially like it, to others as a commercial product or service;
- each version also becomes available under the MIT licence two years after we release it.

The LICENSE file holds the full terms, and it wins if this summary differs.

**What it does.** RunSplit compares recorded agent traces with fixed rules. It doesn't run your agent, can't see what the trace doesn't record, and can miss problems. A PASS covers this suite's golden run and rules only.

**The CI script.** check-trace.mjs is under the MIT licence, so you can run and change it in your own pipelines. Exit 0 means this run matched the golden run's steps and passed this suite's side-effect rules. It doesn't mean the agent's work is correct or safe. RunSplit checks recorded traces after a run; it doesn't stop an agent while it runs.

**Your traces.** You need the right to use any trace you add. RunSplit keeps what you add, in your own database, until you delete it.

**Our responsibility.** RunSplit is provided as is, to the extent the law allows. To that extent, we are not responsible for loss that comes from using RunSplit, a report, a bundle or the script. Nothing here limits your rights under the Australian Consumer Law.

**Law.** These terms are governed by the law of New South Wales, Australia.

Questions: hello@codingkoala.io.
