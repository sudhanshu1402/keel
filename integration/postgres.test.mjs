import assert from 'node:assert/strict';
import test from 'node:test';
import { Keel, Worker, defineWorkflow } from '../dist/index.js';
import { connect, isolated } from './fixture.mjs';

test('PostgresStore with separate connection pools', { timeout: 45000 }, () =>
  isolated(async ({ store, host }) => {
    const peer = connect(host);
    const other = peer.store;
    try {
      await other.initialize();
      const id = "report's :: α";
      const run = { id, workflowName: 'report', input: { items: [null, 0, false] },
        status: 'queued', createdAt: 0, updatedAt: 0 };
      await store.createRun(run);
      await assert.rejects(other.createRun(run), { code: '23505' });
      assert.deepEqual((await other.getRun(id)).input, run.input);
      assert.equal(await other.getRun('missing'), undefined);
      await assert.rejects(store.saveSignal({ runId: id, name: 'bad', value: 1n, createdAt: 0 }));
      await assert.rejects(store.updateRun(id, { output: NaN }));
      await assert.rejects(store.claimRun(id, 'bad', 0, 50));
      const wins = await Promise.all([store.claimRun(id, 'a', 100, 0), other.claimRun(id, 'b', 100, 0)]);
      assert.equal(wins.filter(Boolean).length, 1);
      const winner = wins[0] ? 'a' : 'b';
      const loser = wins[0] ? 'b' : 'a';
      assert.equal(await store.renewClaim(id, winner, 100, 50), true);
      assert.equal(await other.claimRun(id, loser, 100, 149), false);
      assert.equal(await other.claimRun(id, loser, 100, 150), true);
      await store.releaseClaim(id, winner);
      assert.equal((await store.getRun(id)).leaseOwner, loser);
      const step = { runId: id, name: 'prepare', status: 'pending', attempts: 1, startedAt: 2, wakeAt: 80 };
      await other.updateRun(id, { status: 'running' });
      await store.withLease(id, winner, async () => {
        await assert.rejects(store.updateRun(id, { status: 'failed' }), /lost lease/);
        await assert.rejects(store.saveStep(step), /lost lease/);
      });
      await other.withLease(id, loser, () => other.saveStep(step));
      assert.deepEqual(await store.getReadySteps(79), []);
      assert.deepEqual(await store.getReadySteps(80), [{ runId: id, name: 'prepare', wakeAt: 80 }]);
      await store.saveStep({ ...step, status: 'completed', result: null });
      assert.deepEqual(await other.getReadySteps(81), []);
      await other.updateRun(id, { status: 'completed', output: false });
      await other.releaseClaim(id, loser);
      assert.equal(await store.renewClaim(id, loser, 100, 200), false);
      const version = (await store.getRun(id)).version;
      const changes = await Promise.all([store, other].map(s => s.updateRunCAS(id, { output: 0 }, version)));
      assert.equal(changes.filter(Boolean).length, 1);
      assert.equal((await store.getRun(id)).output, 0);
      const engine = new Keel({ store });
      const approve = defineWorkflow('approval', async ctx => ctx.waitForSignal('ok'));
      const paused = await engine.run(approve, {});
      assert.equal(paused.status, 'paused');
      assert.equal((await engine.sendSignal(paused.runId, 'ok', false)).output, false);
      const hits = [];
      const workflow = defineWorkflow('copy', async (ctx, input) => ctx.step('read', () => {
        hits.push(input);
        return input;
      }));
      const workers = [store, other].map(s => {
        const k = new Keel({ store: s });
        k.register(workflow);
        return new Worker(k, s, { concurrency: 3 });
      });
      const ids = await Promise.all(Array.from({ length: 24 }, (_, i) => engine.enqueue(workflow, i)));
      await Promise.all(workers.map(w => w.tick()));
      assert.equal(hits.length, 24);
      assert.equal(new Set(hits).size, 24);
      assert.deepEqual(await Promise.all(ids.map(async k => (await store.getRun(k)).output)),
        Array.from({ length: 24 }, (_, i) => i));
      assert.deepEqual(await store.runnableIds(Date.now()), []);
    } finally {
      await peer.pool.end();
    }
  }));
