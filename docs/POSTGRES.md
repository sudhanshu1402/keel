# PostgreSQL worker preview

This is a source preview for Keel v2. The published 1.0.2 package does not include the PostgreSQL entry point. No runtime driver is bundled. Use a pool from your application and pass the same store to the engine and worker.

## Start with the local example

Build this checkout with Node 22 and npm. The test and benchmark require PostgreSQL command-line tools on PATH and a non-root user on macOS or Linux. Each command creates its own temporary cluster under /tmp, listens on a private Unix socket, and stops that cluster afterward. It leaves the synthetic data directory for inspection.

```sh
npm ci
npm run test:postgres
node bench/postgres.mjs
```

The [integration test](../integration/postgres.test.mjs) exercises two connection pools, a lease handoff, stale writes, signals and concurrent workers. The [process benchmark](../bench/postgres.mjs) kills a child after it saves a render. Two replacement workers poll every 10 ms. The output includes the remaining lease and the time from noticing the exit to finishing each run. It verifies the saved PID belongs to the killed process.

## Connect an application

From a built source checkout, this is the shape of a single pass. Supply a dedicated PostgreSQL pool. The setup call creates three tables and two indexes in the pool's current schema. Run it once during setup with a schema owner. Workers only need access to the existing tables.

```js
import { Keel, Worker, defineWorkflow } from '@sudhanshu1402/keel';
import { PostgresStore } from '@sudhanshu1402/keel/postgres';

export async function processOneBatch(pool) {
  const store = new PostgresStore(pool);
  const engine = new Keel({ store });
  const workflow = defineWorkflow('report', async (ctx, rows) =>
    ctx.step('render', () => rows.join('\n'))
  );
  engine.register(workflow);
  const id = await engine.enqueue(workflow, ['sku', 'A', 'B']);
  const worker = new Worker(engine, store, { concurrency: 2 });
  await worker.tick();
  return store.getRun(id);
}
```

## What the lease protects

A conditional update grants the lease. Each worker pass has its own owner token. A heartbeat can extend its own lease but cannot take another owner's lease. A stale release cannot clear the new owner's lease. The step write locks the run row and checks ownership in the same statement as the upsert. A run update from the previous worker fails after takeover. The store uses a version column for compare-and-set updates.

Use one workflow registry per queue. Each process must register all definitions before polling. Keep clocks synchronized. Choose a lease long enough for normal pauses and set renewal below the expiry. A shorter lease reduces the wait after a crash but increases the chance that a slow worker loses ownership. Compare the [in-memory lease experiment](../bench/lease.mjs).

## Limits

- Only worker execution through the same store instance has an ownership context. Do not race direct resumes, manual writes or signals with running workers.
- A worker that loses its lease can still send an external request. The receiver must enforce the step's idempotency key.
- JSONB preserves values, not object key order. PostgreSQL text cannot store NUL characters. Keep large files outside the workflow and store references.
- Each poll reads candidate IDs. This preview does not benchmark large queues, cross-region clocks or database failover.
