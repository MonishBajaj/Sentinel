# Sentinel

Sentinel tests a web app, traces each failure to its root cause, and proposes a fix for a human to approve. Its core rule: **never show a fix without a test that failed before it and passes after it.**

> **Status: week 8 of 10.** The benchmark, sandbox, crawler, dashboard, AI explorer, diagnosis, fixes and pull requests work. The crawler finds 4 of the 10 planted bugs with no false alarms. The AI explorer goes after the other 6. The explorer, the diagnosis and the fixes haven't been scored with a real model yet.

## What's here

| Path                 | Contents                                                             |
| -------------------- | -------------------------------------------------------------------- |
| `apps/shop`          | A small Next.js shop with 10 planted bugs                            |
| `benchmarks/shop`    | The answer key: triggers, expected behaviour, specs, reference fixes |
| `packages/sandbox`   | Installs, builds and tests an app in a locked-down container         |
| `apps/dashboard`     | Next.js dashboard to start runs and watch them live                  |
| `apps/worker`        | Takes queued runs and does them                                      |
| `packages/db`        | Postgres schema, migrations and the job queue                        |
| `packages/crawler`   | Explores an app in a real browser and reports what is broken         |
| `packages/diagnosis` | Finds the cause in the source and writes a failing test              |
| `packages/fixer`     | Lets Claude propose a fix, and proves it on a copy of the app        |
| `packages/github`    | Turns an approved fix into a pull request                            |
| `packages/agent`     | The AI loop, budget and tool checks that they all share              |
| `packages/explorer`  | Lets Claude look for wrong behaviour that raises no error            |
| `apps/cli`           | The `pnpm crawl` command                                             |

The shop's own unit tests pass despite the bugs, as they often do in real projects.

## Run it

You need Node 22.18 or later, pnpm 10, and Docker running.

```bash
pnpm install
pnpm --filter @sentinel/crawler exec playwright install chromium
pnpm sentinel
```

Open http://localhost:4000 and start a run of the sample shop. `pnpm sentinel` starts Postgres, the dashboard and one worker. Stop the last two with Ctrl+C, and Postgres with `docker compose stop`.

To use the shop yourself, run `pnpm dev` and open http://localhost:3000.

## How a run works

```
dashboard --insert--> runs table <--claim-- worker --> sandbox + browser
    ^                                          |
    +-- Server-Sent Events <-- Postgres <------+ progress, findings, screenshots
```

- **The `runs` table is the queue.** Workers claim rows with `for update skip locked`, so two workers never take the same run. A separate queue could disagree with the table about a run's state.
- **One active run per project**, enforced by a unique index, so a double click can't start two.
- **Workers send a heartbeat.** If a worker crashes, its run is marked failed within about 30 seconds once another worker is running.
- **Live updates use Server-Sent Events**, because data only flows one way. The server checks the database twice a second and sends a snapshot when something changed.

The dashboard has no login, so it only listens on your own computer and only answers to local host names. Don't expose it to a network.

## Check the benchmark

```bash
pnpm --filter @sentinel/benchmark-shop exec playwright install chromium
pnpm bench:verify
```

This builds the shop twice, once as committed and once with every reference patch applied. It then checks that:

1. each bug's spec fails in the committed shop, on that bug's own assertion
2. the same spec passes in the patched shop
3. healthy flows pass in both

## Run an app in the sandbox

This needs Docker to be running.

```bash
pnpm sandbox apps/shop
```

Add `--out result.json` to save the full result. The first run also builds the sandbox image.

| Protection | How                                                                            |
| ---------- | ------------------------------------------------------------------------------ |
| Network    | On only while packages download, with install scripts off. Then disconnected   |
| Secrets    | No host environment variables. `.env` and `.npmrc` files are never copied in   |
| Files      | The app is copied, not mounted. The system is read-only                        |
| Privileges | Non-root user, no Linux capabilities, no privilege escalation                  |
| Resources  | 2 GB memory, 2 CPUs, 512 processes and 3 minutes per step by default           |
| Benchmark  | Only the app and root config files are copied, so the answer key stays outside |

`pnpm test:sandbox` checks these with deliberately hostile code.

Current limits: pnpm repos only, no `workspace:` dependencies, no private registries, no disk quota, and packages can be downloaded from any host. Containers share the host's kernel, so this isn't strong enough to run strangers' code as a public service.

## Crawl an app

Run `pnpm --filter @sentinel/crawler exec playwright install chromium` once first. Then either crawl an app inside the sandbox:

```bash
pnpm crawl apps/shop
```

or one that is already running on your computer:

```bash
pnpm crawl --url http://localhost:3000
```

The crawler opens every page it can reach, presses every button, tries every option and submits every form with empty, valid and awkward input. It reports uncaught exceptions, 5xx responses, console errors, missing files and broken links. Each finding comes with the shortest steps it found and a screenshot, and is replayed three times from a clean browser. Findings that don't repeat every time are marked flaky.

Results go to `sentinel-report/`. Because the crawler really does click and submit everything, it only accepts apps on your own computer.

With `pnpm crawl <app>`, the app runs in the offline sandbox but its pages open in a browser on your computer. That browser can only reach the app. On Linux, Chromium's own sandbox is off, so only crawl code you trust there.

`pnpm bench:crawl` scores the crawler on the planted bugs, and on the fixed shop to catch false alarms.

## Explore with AI

Six of the planted bugs raise no error: the shop just does the wrong thing. To find those, Claude uses the app through a real browser, works out what it should do, and tests whether it does.

It's off by default, because it costs money and sends the text of the app's pages to the Claude API. To turn it on, sign in and set a budget in US dollars per run:

```bash
ant auth login   # or set ANTHROPIC_API_KEY, ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart
pnpm crawl apps/shop --ai-budget 2
```

For the dashboard, start it with `SENTINEL_AI_BUDGET=2 pnpm sentinel`. Every run then uses the explorer. Set `SENTINEL_AI_MODEL` to use a different model.

A model can be wrong, so its word alone is never enough:

- **Every report must come with evidence**: exact text that is on the page, or missing from it, after a list of steps.
- **Code checks the evidence, not the model.** The steps are replayed in three new browsers. If the evidence never shows up again, the report is rejected.
- **Quotes are checked.** If a report says the site promises something, that text must really have been on the site.
- **A person decides.** Replays prove what the page shows, not that it's wrong. So each report also says what was expected and why.

The model can only open pages of the app, click, type and report. It has no access to files, code or other sites, so text on a page that tries to give it orders can't do much.

Before each request, Sentinel works out the most it could cost and stops if that would pass the budget. This uses list prices and estimated token counts, so also set a spend limit in the Claude Console.

### Score it

```bash
pnpm bench:explore --budget 2
```

This explores the shop with and without its bugs, so it can cost up to twice the budget. Each finding is then replayed in copies of the shop that have one bug fixed. It counts as found if one of those fixes makes it go away, and as a false alarm if it's still there with every bug fixed.

`pnpm bench:explore --check` runs the same thing with a script in place of the model. It's free and runs in CI. It proves that the tools can show all 6 bugs and that the scoring works, but the script knows the answers, so it isn't a score.

## Diagnose problems

With an AI budget, `pnpm crawl <app>` and dashboard runs of a folder go on to explain each confirmed problem. Claude reads the app's source code and hands in two things: the lines that cause the problem, and a test that fails because of it. The command line saves the tests as `sentinel-report/F-1.spec.ts` and so on. Exploring gets up to 40% of the budget, diagnosis up to half of what's left, and fixing the rest.

As with exploring, code checks what the model says:

- **The test has to fail** on one of its checks in three out of three runs. A test that passes, fails only sometimes, or can't get through its steps is turned down.
- **The model never writes test code.** It fills in what should be on the page, and Sentinel writes the Playwright test from that and the steps it already replayed. So page text or a confused model can't run code on your computer.
- **Causes are quoted, not described.** The quoted lines must be in the file exactly once, and Sentinel works out the line numbers.
- **It only sees the app's folder.** `.env` files, `.npmrc`, links and everything outside the folder are left out. The code it reads is sent to the Claude API, so keep secrets out of source files.

A failing test shows that the problem is real, not that the cause is right. For that, a fix has to make the test pass.

### Score it

```bash
pnpm bench:diagnose --budget 0.5
```

The budget is per bug, so this can cost up to 10 times as much. For each of the 10 bugs it checks that the first file named is the one the reference fix changes, and that the test passes once only that bug is fixed. `--check` does the same with a script in place of the model, free of charge and in CI. As before, that isn't a score.

## Fix problems

After a diagnosis, Claude reads the code again and proposes a fix. Sentinel tries it on a copy of the app and only shows it if it passes every check. The dashboard shows the change with its evidence, and the command line saves it as `sentinel-report/F-1.patch`. Your own files are never changed.

Every attempt is built in a new sandbox and has to get through these checks:

1. **The app builds and starts.**
2. **The failing test passes** in three out of three runs. Just before, it has to fail in three out of three runs on an unchanged copy that was started in the same way. So a test can't pass only because the copy is new.
3. **The app's own tests still pass.** Tests that already failed may still fail.
4. **A full crawl finds nothing new,** and doesn't find the same error in another way.

If an attempt fails, Claude gets the reason and can try again, up to four times. After that you see the reason, and never the fix that failed.

Claude can only edit source files that exist. Tests, settings, dependencies and files that start with a dot are off limits, because a fix that changes what it's judged by proves nothing.

What the checks can't see:

- **Whether it's the change you want.** A fix can pass and still be clumsy, or solve only the tested case. Review it like any other change.
- **Wrong behaviour without an error, somewhere else.** The crawl only notices errors, so this depends on the app's own tests.
- **Fixes together.** Each fix is checked alone, against the original code.
- **An old problem that a fix uncovers** counts as new, so a good fix can be turned down.

### Score it

```bash
pnpm bench:fix --budget 0.5
```

This needs Docker and takes 10 minutes or more. The budget is per bug, so it can cost up to 10 times as much. Add `--bugs SHOP-003,SHOP-005` for a smaller trial. The diagnoses come from a script and are right, so this only measures fixing.

Each fix that passes is judged again with the answer key, which the model never sees: the bug's own spec has to pass, and so do the control specs. The result counts good fixes, and bad fixes that got through. `--check` follows a script, free of charge and in CI, and isn't a score.

## Approve a fix

A fix in the dashboard has a button that opens a pull request for it. That click is the only way to a pull request: the worker and the AI have no access to GitHub. Sentinel never merges anything and never changes a branch that already exists.

### Connect GitHub once

Open **GitHub** in the dashboard and follow the two steps:

1. **Create GitHub App** takes you to GitHub, where you confirm an app of your own. There are no keys to copy.
2. **Install it** on the repository that Sentinel runs in. Choose "Only select repositories".

The app can change code and open pull requests, and nothing else. In particular it can't change workflows or settings. Its key is saved in `~/.config/sentinel/github-app.json`, readable only by you and outside of every repository, so it can't be committed or end up in a sandbox. For each pull request, Sentinel uses it to get a token for that one repository, which expires after an hour and is never stored.

To disconnect, delete the app in your GitHub settings under Developer settings, and delete that file.

### What a pull request holds

- **Exactly the tested change.** Git hashes show whether the changed files on the default branch are still the ones that were tested. If not, Sentinel refuses and asks for a new run. Other files may differ, so let your CI run on the pull request too.
- **The evidence:** the steps, the cause, the results of the checks and the test. The test is in the description and not in the change, because your project may not use Playwright.
- **You as the author of the commit,** with the name and email from your git settings, because you approved it. The dashboard shows both before you approve. The app opens the pull request, and the description says that AI wrote the change. If you squash when merging, GitHub may credit the app instead.

Text from the AI and from tested pages is made harmless first, so it can't mention people, close issues or add links and images.

Sentinel runs on your computer, where GitHub can't reach it, so it doesn't react to pushes or comments.

## Planted bugs

| ID       | Bug                                                | Signal             |
| -------- | -------------------------------------------------- | ------------------ |
| SHOP-001 | Gift card page crashes                             | HTTP 5xx           |
| SHOP-002 | Searching for a bracket crashes the catalog        | Uncaught exception |
| SHOP-003 | Last page of products is unreachable               | Broken flow        |
| SHOP-004 | Price sort is in the wrong order                   | Broken flow        |
| SHOP-005 | Shipping is charged on a $50 order                 | Broken flow        |
| SHOP-006 | A coupon can make the total negative               | Broken flow        |
| SHOP-007 | Subscribing without an email causes a server error | HTTP 5xx           |
| SHOP-008 | Removing a cart item removes a different one       | Broken flow        |
| SHOP-009 | Double-clicking Place order creates two orders     | Broken flow        |
| SHOP-010 | Travel Mug image is missing                        | Console error      |

Full details are in [`benchmarks/shop/bugs.json`](benchmarks/shop/bugs.json). Sentinel must only ever be given `apps/shop`, never the answer key.

## Roadmap

- [x] Week 1: sample shop, answer key, CI
- [x] Week 2: sandbox runner
- [x] Week 3: crawler and detectors
- [x] Week 4: dashboard and job queue
- [x] Week 5: AI explorer
- [x] Week 6: diagnosis and reproduction tests
- [x] Week 7: fix and verify loop
- [x] Week 8: GitHub App and pull requests
- [ ] Week 9: 30 bugs and measured results
- [ ] Week 10: public demo
