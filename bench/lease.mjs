import { performance } from 'node:perf_hooks';
import { setTimeout as wait } from 'node:timers/promises';
import { strict as assert } from 'node:assert';
import { Keel, MemoryStore, Worker, defineWorkflow } from '../dist/index.js';

console.log('trial,leaseMs,pollMs,elapsedMs,executions,reusedRender');
for (const ms of [50, 200]) {
  for (let trial = 1; trial <= 25; trial++) {
    const store = new MemoryStore();
    const workflow = defineWorkflow('report', async ctx => {
      const report = await ctx.step('render', () => 'second copy');
      return ctx.step('finish', () => report);
    });
    const submit = new Keel({ store });
    const id = await submit.enqueue(workflow, {});
    await store.updateRun(id, { status: 'running' });
    await store.saveStep({ runId: id, name: 'render', status: 'completed',
      index: 0, attempts: 1, result: 'original', startedAt: Date.now(), finishedAt: Date.now() });
    const workers = Array.from({ length: 2 }, () => {
      const engine = new Keel({ store });
      engine.register(workflow);
      return new Worker(engine, store, { leaseMs: ms });
    });
    const start = performance.now();
    await store.claimRun(id, 'stopped', ms, Date.now());
    let executed = 0;
    while (!executed && performance.now() - start < 2000) {
      await wait(10);
      const counts = await Promise.all(workers.map(w => w.tick()));
      executed = counts[0] + counts[1];
    }
    const elapsed = (performance.now() - start).toFixed(1);
    assert.equal(executed, 1);
    assert.equal((await store.getRun(id)).output, 'original');
    console.log([trial, ms, 10, elapsed, executed, true].join(','));
  }
}
