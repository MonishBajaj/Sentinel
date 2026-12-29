# Sentinel

Sentinel will test a web app continuously, trace each failure to its root cause, and propose a fix for a human to approve. Its core rule: **never show a fix without a test that failed before it and passes after it.**

> **Status: week 4 of 10.** The benchmark, sandbox, crawler and dashboard work. The crawler finds 4 of the 10 planted bugs with no false alarms. Diagnosis and fixes aren't built yet.

## What's here

| Path               | Contents                                                             |
| ------------------ | -------------------------------------------------------------------- |
| `apps/shop`        | A small Next.js shop with 10 planted bugs                            |
| `benchmarks/shop`  | The answer key: triggers, expected behaviour, specs, reference fixes |
| `packages/sandbox` | Installs, builds and tests an app in a locked-down container         |
| `apps/dashboard`   | Next.js dashboard to start runs and watch them live                  |
| `apps/worker`      | Takes queued runs and does them                                      |
| `packages/db`      | Postgres schema, migrations and the job queue                        |
| `packages/crawler` | Explores an app in a real browser and reports what is broken         |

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

The dashboard has no login, so it only listens on your own computer. Don't expose it to a network.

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
- [ ] Week 5: AI explorer
- [ ] Week 6: diagnosis and reproduction tests
- [ ] Week 7: fix and verify loop
- [ ] Week 8: GitHub App and pull requests
- [ ] Week 9: 30 bugs and measured results
- [ ] Week 10: public demo
