import { Keel, Worker, defineWorkflow } from '../dist/index.js';
import { connect, isolated } from '../integration/fixture.mjs';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';

const leaseMs = 300;
const workflow = defineWorkflow('report', async ctx => {
  const file = await ctx.step('render', () => process.pid);
  if (process.argv[2] === '--stop-after-render') process.kill(process.pid, 'SIGKILL');
  return ctx.step('finish', () => file);
});
function worker(store) {
  const engine = new Keel({ store });
  engine.register(workflow);
  return new Worker(engine, store, { leaseMs });
}

if (process.argv[2] === '--stop-after-render') {
  const { pool, store } = connect(process.argv[3]);
  try { await worker(store).tick(); } finally { await pool.end(); }
} else {
  await isolated(async ({ store, host }) => {
    const peer = connect(host);
    try {
      const submit = new Keel({ store });
      const workers = [worker(store), worker(peer.store)];
      console.log('trial,leaseMs,remainingLeaseMs,elapsedMs,reusedRender');
      for (let i = 1; i <= 20; i++) {
        const id = await submit.enqueue(workflow, {});
        const child = spawn(process.execPath, [process.argv[1], '--stop-after-render', host],
          { stdio: ['ignore', 'ignore', 'inherit'], timeout: 10000 });
        assert.deepEqual(await once(child, 'exit'), [null, 'SIGKILL']);
        const start = performance.now();
        const remaining = Math.max(0, (await store.getRun(id)).leaseExpiresAt - Date.now());
        let executed = 0;
        while (performance.now() - start < 5000) {
          const counts = await Promise.all(workers.map(w => w.tick()));
          executed += counts[0] + counts[1];
          if (executed) break;
          await new Promise(resolve => setTimeout(resolve, 10));
        }
        const elapsed = Math.round(performance.now() - start);
        const result = await store.getRun(id);
        assert.equal(executed, 1);
        assert.equal(result.status, 'completed');
        assert.equal(result.output, child.pid);
        console.log([i, leaseMs, remaining, elapsed, true].join(','));
      }
    } finally { await peer.pool.end(); }
  });
}
