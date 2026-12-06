# RunSplit

Regression checks for agent runs by Coding Koalas: compares a new run with your golden run, shows the first step
where they differ and checks your side-effect rules. No account, no model calls. Version 1 runs locally at
http://127.0.0.1:5250/.

Read `CLAUDE.md` for how the repository is organised and its rules. The Integrity OS engine builds and checks it.

## Install

Install Bun 1.4.2 and PostgreSQL. RunSplit is built and tested with PostgreSQL 17.

Create an empty PostgreSQL database for RunSplit with a login that can create tables in it.

Clone this repository and open its folder. Install the dependencies with this command.

```sh
bun install
```

Set `DATABASE_URL` to your database's connection string in your shell or on the only line of a `.env` file in
the repository folder. Do not copy `.env.example` as it is, because its empty settings stop the app from starting.

Start RunSplit with this command.

```sh
bun run start
```

Open http://127.0.0.1:5250/. On the first page request, RunSplit creates its tables and the demo suite.
Choose "Open the demo suite" on the front page.

If the app stops with "Set DATABASE_URL before starting RunSplit.", `DATABASE_URL` is not set. To use another
port, set `PORT`.

RunSplit runs from this repository; the npm and PyPI packages named runsplit are name placeholders and do not install the app.

Licence: RunSplit is source available under the Functional Source License, Version 1.1, with MIT as the future licence (FSL-1.1-MIT); see LICENSE. check-trace.mjs is under the MIT licence. fflate's MIT licence text is in THIRD-PARTY-NOTICES.md.
