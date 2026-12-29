# Sentinel

Sentinel will test a web app continuously, trace each failure to its root cause, and propose a fix for a human to approve. Its core rule: **never show a fix without a test that failed before it and passes after it.**

> **Status: week 2 of 10.** The benchmark and the sandbox runner work. The agent itself isn't built yet.

## What's here

| Path               | Contents                                                             |
| ------------------ | -------------------------------------------------------------------- |
| `apps/shop`        | A small Next.js shop with 10 planted bugs                            |
| `benchmarks/shop`  | The answer key: triggers, expected behaviour, specs, reference fixes |
| `packages/sandbox` | Installs, builds and tests an app in a locked-down container         |

The shop's own unit tests pass despite the bugs, as they often do in real projects.

## Run it

You need Node 22.18 or later and pnpm 10.

```bash
pnpm install
pnpm dev
```

The shop runs at http://localhost:3000.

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
- [ ] Week 3: crawler and detectors
- [ ] Week 4: dashboard and job queue
- [ ] Week 5: AI explorer
- [ ] Week 6: diagnosis and reproduction tests
- [ ] Week 7: fix and verify loop
- [ ] Week 8: GitHub App and pull requests
- [ ] Week 9: 30 bugs and measured results
- [ ] Week 10: public demo
