<div align="center">

<a href="https://sudhanshu1402.github.io/#demo/keel"><picture><source media="(max-width: 600px)" srcset="assets/hero-phone.svg"><img src="assets/hero.svg" width="100%" alt="keel · Can an order survive a crash? Try the interactive demo."></picture></a>

[![CI](https://github.com/sudhanshu1402/keel/actions/workflows/ci.yml/badge.svg)](https://github.com/sudhanshu1402/keel/actions/workflows/ci.yml) [![npm](https://img.shields.io/npm/v/%40sudhanshu1402%2Fkeel.svg)](https://www.npmjs.com/package/@sudhanshu1402/keel) [![npm downloads](https://img.shields.io/npm/dm/%40sudhanshu1402%2Fkeel.svg)](https://www.npmjs.com/package/@sudhanshu1402/keel) [![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE) [![Node](https://img.shields.io/badge/node-%3E%3D20-brightgreen.svg)](https://nodejs.org)

</div>

Resume a Node.js workflow after a crash. Keel saves completed steps and reuses their results on replay. Unfinished steps can run again, so send the same idempotency key on each attempt.

![keel charges a card, crashes, then resumes and ships without charging again](demo/demo.gif)

Your code charges a card, reserves stock, then ships. The process dies after the charge. Restart it naively and the customer pays twice. Same trap with an AI agent: crash mid-run, restart, pay for every token again.

![Run 1 runs charge and reserve, saves both, then the process dies before ship. Run 2 serves charge and reserve from disk and runs ship once, so the card is charged exactly once](https://raw.githubusercontent.com/sudhanshu1402/keel/main/assets/replay.svg)

[Run Keel in the browser](https://sudhanshu1402.github.io/studio/#play) · [Reproduce 1,000 worker crashes](docs/CRASH-LAB.md)

## Run your first workflow

Use Node 20 or later. Save the example as `report.mjs` in an empty directory.

```sh
npm install @sudhanshu1402/keel
```

```js
import assert from 'node:assert/strict';
import { Keel, defineWorkflow } from '@sudhanshu1402/keel';

let renders = 0;
const report = defineWorkflow('report', async ctx => {
  const csv = await ctx.step('render', () => {
    renders++;
    return 'item,quantity\npencil,3';
  });
  const approved = await ctx.waitForSignal('approved');
  return approved ? csv : 'discarded';
});

const engine = new Keel();
const waiting = await engine.run(report, {});
assert.equal(waiting.status, 'paused');
const finished = await engine.sendSignal(waiting.runId, 'approved', true);
assert.equal(finished.status, 'completed');
assert.equal(finished.output, 'item,quantity\npencil,3');
assert.equal(renders, 1);
console.log('Paused -> approved -> completed. Render calls:', renders);
```

Run `node report.mjs`. The export pauses for approval, then returns the file. The render count stays at one. Change `true` to `false` and the expected output to `'discarded'` to try rejection.

## Choose a store

- **MemoryStore** is the default for tests and short examples. State disappears when the process exits.
- **FileStore** keeps a JSON file for one process at a time. [Run the restart example](examples/order-workflow.ts).
- **SqliteStore** supports local worker processes sharing one database. [Worker guide](docs/GUIDE.md).
- **PostgresStore** is a [v2 source preview](docs/POSTGRES.md), separate from npm 1.0.2. Bring your own pool.

## Surviving a restart

Use a persistent store and register the same workflow in the new process. Save the run ID before a worker starts by calling `enqueue`. After a crash, a replacement worker can claim an expired lease. [Follow a full export](docs/CRASH-LAB.md) or [measure the wait](bench/lease.mjs).

## Dashboard

```bash
npx keel dashboard --store keel-data/orders.json
# keel dashboard on http://127.0.0.1:4500
```

A zero-dependency `node:http` server over the same store your app writes: run list, step timelines, token counts, errors, Resume and Send-signal. Started from the CLI it holds no engine, so a working Resume needs `startDashboard({ store, keel })` inside your app. Cancel is `keel cancel <runId>`.

## Delivery guarantee

**At-least-once**. A `completed` step never re-runs; a step whose side effect landed before the result was persisted does, so keep side effects idempotent. Every step gets a stable `idempotencyKey` (default `"<runId>:<stepName>"`) as `helpers.idempotencyKey`. Use `ctx.now()`, `ctx.random()`, `ctx.uuid()` so they replay the same value. Detail in [LIMITATIONS.md](docs/LIMITATIONS.md).

| | keel | Vercel Workflow | Temporal |
|---|---|---|---|
| Build step | none | SWC + bundler | none |
| Plain Node | yes | no, needs their bundler | yes |
| Dashboard | built in, zero config | via build toolchain | run a server |
| Runtime deps | zero | bundler + runtime | server + client |
| Store | memory / JSON / SQLite | Postgres / managed | DB cluster |

Side by side in [COMPARISON.md](docs/COMPARISON.md).

## Docs

| | |
|---|---|
| [GUIDE.md](docs/GUIDE.md) | signals, durable sleep, LLM steps, agents, SQLite and multi-worker, testing, hardening |
| [API.md](docs/API.md) | full API and CLI reference |
| [BENCHMARKS.md](docs/BENCHMARKS.md) | throughput and recovery numbers, including the 434 ms SQLite replay |
| [COMPARISON.md](docs/COMPARISON.md) | side by side with Vercel Workflow, Temporal, Inngest |
| [LIMITATIONS.md](docs/LIMITATIONS.md) | what keel deliberately does not do |
| [KNOWN_ISSUES.md](docs/KNOWN_ISSUES.md) | open correctness issues, read before production use |

## Status

v1.0, CI on Node 20 and 22. The `SqliteStore` suite is Node 22 only, because `node:sqlite` needs 22.5+ with `--experimental-sqlite`; the engine, `MemoryStore` and `FileStore` run on 20. keel targets a long-lived Node process; edge and serverless runtimes are out of scope by design.

Regenerate the diagrams with `npm run assets`.

---

<sub>Part of [sudhanshu1402](https://github.com/sudhanshu1402)'s work: **keel** · [nocap](https://github.com/sudhanshu1402/nocap) · [receipts](https://github.com/sudhanshu1402/receipts) · [enterprise-auth-stack](https://github.com/sudhanshu1402/enterprise-auth-stack) · [distributed-queue-engine](https://github.com/sudhanshu1402/distributed-queue-engine) · [multi-region-mongo-patterns](https://github.com/sudhanshu1402/multi-region-mongo-patterns) · [otel-sdk-node](https://github.com/sudhanshu1402/otel-sdk-node) · [llm-assessment-pipeline](https://github.com/sudhanshu1402/llm-assessment-pipeline). Write-ups on the [System Design Portal](https://sudhanshu1402.github.io/system-design-portal/).</sub>

## License

MIT
